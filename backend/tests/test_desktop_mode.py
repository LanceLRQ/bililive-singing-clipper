import ntpath
import os
import posixpath
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
import redis
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.ai import pipeline
from app.ai.types import ModelUnavailableError, WindowPrediction
from app.config import Settings, get_settings
from app.db.models import AnalysisRun, ExportFile, ExportJob, SystemSetting, TaskLog, User, UserRole
from app.db.session import create_db_engine, get_db
from app.main import create_app
from app.security import path_guard
from app.security.path_guard import (
    PathSecurityError,
    assert_not_overwriting_source,
    resolve_subpath,
    validate_recording_dir,
)
from app.services import ffmpeg_exporter, media_probe
from app.services.recovery import recover_interrupted_tasks
from app.services.settings_service import APP_SETTINGS_KEY


def test_settings_defaults_and_optional_redis():
    cfg = Settings(_env_file=None, redis_url="  redis://localhost:6379/0  ")
    assert cfg.desktop_mode is False and cfg.task_executor == "celery"
    assert cfg.allow_any_local_dirs is False and cfg.desktop_auth_token == ""
    assert cfg.effective_redis_url == "redis://localhost:6379/0"
    assert cfg.model_copy(update={"redis_url": " "}).effective_redis_url is None
    assert cfg.model_copy(update={"task_executor": "local"}).effective_redis_url is None


def test_sqlite_pragmas_on_every_connection(tmp_path):
    for database, journal in [(str(tmp_path / "db"), "wal"), (":memory:", "memory")]:
        engine = create_db_engine(f"sqlite:///{database}")
        try:
            for _ in range(2):
                with engine.connect() as conn:
                    for name, value in [
                        ("journal_mode", journal),
                        ("busy_timeout", 30000),
                        ("foreign_keys", 1),
                        ("synchronous", 1),
                    ]:
                        assert conn.exec_driver_sql(f"PRAGMA {name}").scalar_one() == value
                engine.dispose()
        finally:
            engine.dispose()


@pytest.mark.parametrize("desktop", [True, False])
def test_token_isolation_and_media_ranges(client, admin_client, sandbox_env, desktop):
    cfg = sandbox_env["settings"]
    token = secrets.token_urlsafe()
    client.app.dependency_overrides[get_settings] = lambda: cfg.model_copy(
        update={"desktop_mode": desktop, "desktop_auth_token": token}
    )
    project = admin_client.post("/api/projects/batch", json={"relative_paths": ["alpha.mp4"]})
    stream = f"/api/projects/{project.json()['projects'][0]['id']}/stream"
    bearer = {"Authorization": f"Bearer {token}"}
    assert client.get("/api/auth/me", headers=bearer).status_code == (200 if desktop else 401)
    assert (
        client.get("/api/auth/me", headers={"Authorization": "Bearer invalid"}).status_code == 401
    )
    assert client.get("/api/auth/me", params={"access_token": token}).status_code == 401
    res = client.get(stream, params={"access_token": token}, headers={"Range": "bytes=2-6"})
    if desktop:
        assert res.status_code == 206 and res.content == b"ck-me"
        assert res.headers["content-range"].startswith("bytes 2-6/")
    else:
        assert res.status_code == 401
    assert client.get(stream, params={"access_token": "invalid"}).status_code == 401
    assert (
        client.get(
            stream, params={"access_token": token}, headers={"Authorization": "Bearer invalid"}
        ).status_code
        == 401
    )


def test_desktop_token_bootstraps_only_an_active_admin(client, test_db_factory, sandbox_env):
    cfg = sandbox_env["settings"].model_copy(
        update={
            "desktop_mode": True,
            "desktop_auth_token": secrets.token_urlsafe(),
        }
    )
    client.app.dependency_overrides[get_settings] = lambda: cfg
    with test_db_factory() as db:
        existing = db.scalar(select(User).where(User.role == UserRole.ADMIN.value))
        existing.is_active = False
        db.commit()
        disabled_id = existing.id
    headers = {"Authorization": f"Bearer {cfg.desktop_auth_token}"}
    authenticated = client.get("/api/auth/me", headers=headers)
    assert authenticated.status_code == 200
    assert authenticated.json()["role"] == UserRole.ADMIN.value
    assert authenticated.json()["id"] != disabled_id
    with test_db_factory() as db:
        assert db.get(User, disabled_id).is_active is False
    assert client.get("/api/auth/me", headers=headers).json() == authenticated.json()


def test_desktop_cors_and_admin_shutdown(
    sandbox_env, test_db_factory, client, user_client, admin_client
):
    assert client.post("/api/system/shutdown").status_code == 403
    assert user_client.post("/api/system/shutdown").status_code == 403
    assert admin_client.post("/api/system/shutdown").status_code == 403
    cfg = sandbox_env["settings"].model_copy(
        update={
            "desktop_mode": True,
            "desktop_auth_token": secrets.token_urlsafe(),
            "task_executor": "local",
        }
    )
    application = create_app(cfg)
    stopped = threading.Event()
    application.state.shutdown_callback = stopped.set

    def database():
        with test_db_factory() as db:
            yield db

    application.dependency_overrides[get_db] = database
    headers = {"Authorization": f"Bearer {cfg.desktop_auth_token}", "Origin": "tauri://localhost"}
    with TestClient(application) as desktop:
        for origin, allowed in [
            ("tauri://localhost", True),
            ("http://127.0.0.1:42591", True),
            ("https://localhost.example.org", False),
        ]:
            res = desktop.options(
                "/api/system/status",
                headers={
                    "Origin": origin,
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "Authorization",
                },
            )
            assert (res.headers.get("access-control-allow-origin") == origin) is allowed
        assert desktop.post("/api/system/shutdown").status_code == 401
        assert desktop.get("/api/system/active-tasks").status_code == 401
        assert desktop.get("/api/system/active-tasks", headers=headers).json() == {
            "analysis_active": 0,
            "export_active": 0,
            "waveform_active": 0,
            "has_active_tasks": False,
        }
        response = desktop.post("/api/system/shutdown", headers=headers)
        assert response.json() == {"shutting_down": True}
        assert stopped.wait(1)


@pytest.mark.parametrize("stop_via", ["stdin_eof", "shutdown_api", "parent_gone"])
def test_sidecar_migrates_and_exits_cleanly(tmp_path, stop_via):
    backend = Path(__file__).resolve().parents[1]
    data = tmp_path / ("app data %" if os.name == "nt" else "app ? data %")
    env = os.environ.copy()
    for key in Settings.model_fields:
        env.pop(key.upper(), None)
    # 模拟独立发行包中完全没有 Redis 和 Celery 客户端。
    (tmp_path / "sitecustomize.py").write_text(
        "import sys\nsys.modules['redis'] = sys.modules['celery'] = None\n", encoding="utf-8"
    )
    env.update(
        PYTHONPATH=os.pathsep.join([str(tmp_path), str(backend)]),
        DESKTOP_AUTH_TOKEN=secrets.token_urlsafe(),
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    parent_pid = os.getpid()
    watchdog_args = []
    if stop_via == "parent_gone":
        child = subprocess.Popen([sys.executable, "-c", "pass"])
        child.wait(timeout=5)
        parent_pid = child.pid
        watchdog_args = ["--no-stdin-watchdog"]
    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "app.desktop_entry",
            "--port",
            str(port),
            "--data-dir",
            str(data),
            "--parent-pid",
            str(parent_pid),
            *watchdog_args,
        ],
        cwd=tmp_path,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    try:
        with httpx.Client(base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=1) as api:
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    pytest.fail(proc.stdout.read().decode(errors="replace"))
                try:
                    if api.get("/api/health").status_code == 200:
                        break
                except httpx.TransportError:
                    pass
                time.sleep(0.05)
            else:
                pytest.fail("Sidecar 启动超时")
            headers = {"Authorization": f"Bearer {env['DESKTOP_AUTH_TOKEN']}"}
            settings = api.get("/api/settings", headers=headers).json()
            assert settings["desktop_mode"] and settings["allow_any_local_dirs"]
            assert settings["recording_dir"] == settings["export_dir"] == ""
            if stop_via == "shutdown_api":
                assert api.post("/api/system/shutdown", headers=headers).json() == {
                    "shutting_down": True
                }
        with sqlite3.connect(data / "app.db") as db:
            assert db.execute("select version_num from alembic_version").fetchone()[0]
            assert db.execute("select count(*) from users").fetchone()[0] == 1
        if stop_via == "stdin_eof":
            proc.stdin.close()
        assert proc.wait(timeout=5) == 0
        assert env["DESKTOP_AUTH_TOKEN"].encode() not in proc.stdout.read()
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=5)
        proc.stdin.close()
        proc.stdout.close()


@pytest.fixture
def free_paths(admin_client, test_db_factory, sandbox_env):
    settings = sandbox_env["settings"].model_copy(
        update={
            "desktop_mode": False,
            "allow_any_local_dirs": True,
            "allowed_recording_roots": "",
            "allowed_export_roots": "",
        }
    )
    admin_client.app.dependency_overrides[get_settings] = lambda: settings
    with test_db_factory() as db:
        row = db.get(SystemSetting, APP_SETTINGS_KEY)
        row.value = {**row.value, "recording_dir": "", "export_dir": ""}
        db.commit()
    return admin_client


def test_free_paths_select_independently_and_check_overlap(free_paths, tmp_path):
    rec = tmp_path / "library"
    exp = tmp_path / "output"
    child = rec / "nested"
    child.mkdir(parents=True)
    exp.mkdir()
    for url, message in [
        ("/api/files/recordings", "尚未配置录制目录"),
        ("/api/files/exports", "尚未配置切片目录"),
    ]:
        missing = free_paths.get(url)
        assert missing.status_code == 400
        assert message in missing.json()["detail"]
    updated = free_paths.put("/api/settings", json={"export_dir": str(exp)})
    assert updated.status_code == 200
    assert updated.json()["allow_any_local_dirs"] is True
    assert updated.json()["desktop_mode"] is False
    assert updated.json()["recording_dir"] == ""
    updated = free_paths.put(
        "/api/settings", json={"recording_dir": str(rec), "ai_device_preference": "mps"}
    )
    assert updated.status_code == 200
    assert updated.json()["ai_device_preference"] == "mps"
    for invalid in (rec, rec.parent, child):
        assert free_paths.put("/api/settings", json={"export_dir": str(invalid)}).status_code == 400
    assert free_paths.put("/api/settings", json={"recording_dir": str(exp)}).status_code == 400
    assert free_paths.get("/api/settings").json()["export_dir"] == str(exp.resolve())


def test_free_paths_browse_selected_directory(free_paths, sandbox_env):
    rec = sandbox_env["rec_dir"]
    assert free_paths.put("/api/settings", json={"recording_dir": str(rec)}).status_code == 200
    listing = free_paths.get("/api/files/recordings")
    assert listing.status_code == 200
    names = {item["name"] for item in listing.json()["items"]}
    assert "alpha.mp4" in names
    assert free_paths.get(
        "/api/files/recordings", params={"path": "../outside"}
    ).status_code == 403
    created = free_paths.post("/api/projects/batch", json={"relative_paths": ["alpha.mp4"]})
    assert created.status_code == 200
    project_id = created.json()["projects"][0]["id"]
    assert (
        free_paths.put(
            "/api/settings", json={"export_dir": str(sandbox_env["exp_dir"])}
        ).status_code
        == 200
    )
    preview = free_paths.post(
        f"/api/projects/{project_id}/exports/preview",
        json={"output_subfolder": "../outside"},
    )
    assert preview.status_code == 403


def test_free_paths_browse_blocks_symlink_escape(free_paths, sandbox_env, escape_links):
    assert free_paths.put(
        "/api/settings", json={"recording_dir": str(sandbox_env["rec_dir"])}
    ).status_code == 200
    listing = free_paths.get("/api/files/recordings")
    assert listing.status_code == 200
    names = {item["name"] for item in listing.json()["items"]}
    assert names.isdisjoint(escape_links)
    assert free_paths.get(
        "/api/files/recordings", params={"path": escape_links[1]}
    ).status_code == 403


def test_free_paths_directory_picker(free_paths, sandbox_env, monkeypatch):
    home = sandbox_env["rec_dir"]
    monkeypatch.setattr(Path, "home", lambda: home)
    route = "/api/settings/browse-roots"
    chosen = free_paths.get(route, params={"kind": "recording"})
    assert chosen.status_code == 200
    assert chosen.json()["current_path"] == str(home.resolve())
    assert chosen.json()["parent_path"] == str(home.parent.resolve())
    moved = free_paths.get(route, params={"kind": "export", "path": str(home.parent)})
    assert moved.status_code == 200
    assert str(home.resolve()) in {item["path"] for item in moved.json()["directories"]}
    for invalid in (".", str(home / ".."), "bad\0dir"):
        response = free_paths.post(
            "/api/settings/validate-dir", json={"kind": "recording", "path": invalid}
        )
        assert response.status_code == 200
        assert response.json()["valid"] is False
        assert (
            free_paths.get(route, params={"kind": "recording", "path": invalid}).status_code >= 400
        )


def test_free_paths_validate_absolute_existing_directory(tmp_path):
    for invalid in ("", " ", ".", f"{tmp_path}/..", str(tmp_path / "missing"), "bad\0path"):
        with pytest.raises(PathSecurityError):
            validate_recording_dir(invalid, [], allow_any_root=True)


def test_output_guard_rejects_dangling_symlink(tmp_path, make_symlink):
    root = tmp_path / "out"
    root.mkdir()
    make_symlink(root / "pending", tmp_path / "future", directory=True)
    with pytest.raises(PathSecurityError):
        resolve_subpath(root, "pending", [root], must_exist=False)


def test_output_guard_rejects_hardlink_to_source(tmp_path):
    root = tmp_path / "out"
    root.mkdir()
    source = tmp_path / "recording.mp4"
    source.touch()
    alias = root / "clip.mp4"
    os.link(source, alias)
    with pytest.raises(PathSecurityError):
        assert_not_overwriting_source(alias, source)


def test_relative_subpath_respects_native_drive_semantics(monkeypatch):
    monkeypatch.setattr(path_guard, "os", SimpleNamespace(path=ntpath))
    for raw in ("C:/clip.mp4", r"D:\clip.mp4", "folder/C:clip.mp4"):
        with pytest.raises(PathSecurityError):
            path_guard.normalize_relative_subpath(raw)
    monkeypatch.setattr(path_guard, "os", SimpleNamespace(path=posixpath))
    assert path_guard.normalize_relative_subpath("C:clip.mp4").as_posix() == "C:clip.mp4"


@pytest.mark.parametrize("task_status", ["queued", "running"])
@pytest.mark.parametrize("kind", ["analysis", "export"])
def test_desktop_active_tasks_keep_selected_dirs(
    kind, task_status, admin_client, sandbox_env, test_db_factory, tmp_path
):
    cfg = sandbox_env["settings"].model_copy(update={"desktop_mode": True})
    admin_client.app.dependency_overrides[get_settings] = lambda: cfg
    project = admin_client.post("/api/projects/batch", json={"relative_paths": ["alpha.mp4"]})
    project_id = project.json()["projects"][0]["id"]
    with test_db_factory() as db:
        if kind == "export":
            task = ExportJob(project_id=project_id, status=task_status, confirmed_by_user=True)
        else:
            task = AnalysisRun(
                project_id=project_id, status=task_status, version=1, model_profile="smad_only"
            )
        db.add(task)
        db.commit()
        task_id = task.id

    unchanged = admin_client.put(
        "/api/settings",
        json={
            "recording_dir": str(sandbox_env["rec_dir"]),
            "export_dir": str(sandbox_env["exp_dir"]),
            "ai_device_preference": "mps",
        },
    )
    assert unchanged.status_code == 200
    assert unchanged.json()["ai_device_preference"] == "mps"
    new_rec = tmp_path / "new-recordings"
    new_rec.mkdir()
    (new_rec / "alpha.mp4").write_bytes(b"different recording")
    new_exp = tmp_path / "new-output"
    new_exp.mkdir()
    before = admin_client.put("/api/settings", json={"recording_dir": str(new_rec)})
    assert before.status_code == 409
    assert "目录" in before.json()["detail"]
    change_exp = admin_client.put("/api/settings", json={"export_dir": str(new_exp)})
    assert change_exp.status_code == (409 if kind == "export" else 200)
    persisted = admin_client.get("/api/settings").json()
    assert persisted["recording_dir"] == str(sandbox_env["rec_dir"].resolve())
    assert persisted["export_dir"] == str(
        (sandbox_env["exp_dir"] if kind == "export" else new_exp).resolve()
    )
    with test_db_factory() as db:
        db.get(type(task), task_id).status = "completed"
        db.commit()
    assert (
        admin_client.put(
            "/api/settings",
            json={
                "recording_dir": str(new_rec),
                "export_dir": str(new_exp),
            },
        ).status_code
        == 200
    )


@pytest.mark.parametrize(
    "codec,prefix,cpu", [("auto", "h264", "libx264"), ("h265", "hevc", "libx265")]
)
def test_videotoolbox_parameters_and_cpu_retry(monkeypatch, tmp_path, codec, prefix, cpu):
    monkeypatch.setattr(sys, "platform", "darwin")
    tried = []

    def encoder_available(_bin, name):
        tried.append(name)
        return name.endswith("_videotoolbox")

    monkeypatch.setattr(ffmpeg_exporter, "_encoder_really_available", encoder_available)
    monkeypatch.setattr(media_probe, "resolve_ffmpeg_bin", lambda: "ffmpeg")
    src, out = tmp_path / "src.mp4", tmp_path / "out.mp4"
    params = {"start_ms": 0, "end_ms": 2000, "video_codec": codec}
    args = ffmpeg_exporter.build_ffmpeg_clip_args("ffmpeg", src, out, **params)
    encoder = f"{prefix}_videotoolbox"
    assert tried == [f"{prefix}_nvenc", encoder]
    assert args[args.index("-c:v") + 1] == encoder
    assert args[args.index("-q:v") + 1] == "59"
    assert {"cuda", "-hwaccel", "-rc", "-spatial-aq"}.isdisjoint(args)

    attempts = []

    def run_once(**kwargs):
        label = kwargs["encoder_label"]
        attempts.append((kwargs["allow_gpu"], kwargs["use_cuda_hwaccel"], label))
        if label == encoder:
            raise RuntimeError("encoder unavailable")
        return ffmpeg_exporter.ClipExecResult(10, 2000, True, label)

    monkeypatch.setattr(ffmpeg_exporter, "_run_ffmpeg_clip_once", run_once)
    assert ffmpeg_exporter.execute_ffmpeg_clip(src, out, **params).encoder_used == cpu
    assert attempts == [(True, False, encoder), (False, False, cpu)]


@pytest.mark.parametrize(
    "cuda,mps,auto", [(False, False, "cpu"), (False, True, "mps"), (True, True, "cuda")]
)
def test_torch_device_selection(monkeypatch, cuda, mps, auto):
    torch = SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: cuda))
    torch.backends = SimpleNamespace(mps=SimpleNamespace(is_available=lambda: mps))
    monkeypatch.setitem(sys.modules, "torch", torch)
    assert pipeline.resolve_device("auto") == auto
    assert pipeline.resolve_device("mps") == ("mps" if mps else "cpu")
    assert pipeline.resolve_device("cuda") == ("cuda" if cuda else "cpu")
    assert pipeline.resolve_device("cpu") == "cpu"


def test_mps_failure_retries_entire_chunk_once_without_duplicate_predictions(monkeypatch, tmp_path):
    monkeypatch.setattr(pipeline, "resolve_device", lambda _: "mps")
    smad_calls, ast_calls, checkpoints = [], [], []

    def predict_smad(_samples, offset_ms, *, sample_rate, device):
        smad_calls.append((offset_ms, device))
        return [WindowPrediction(offset_ms, offset_ms + 1000, "smad", {"none": 1.0})]

    def predict_ast(_samples, offset_ms, *, sample_rate, device):
        ast_calls.append((offset_ms, device))
        if device == "mps":
            raise RuntimeError("MPS kernel unavailable")
        return []

    result = pipeline.run_chunked_analysis(
        tmp_path / "clip.mp4",
        duration_ms=2000,
        chunk_sec=1,
        model_profile="smad_plus_ast_full",
        pcm_extractor=lambda *a, **kw: bytes(4),
        smad_adapter=SimpleNamespace(name="smad", predict_pcm=predict_smad),
        ast_adapter=SimpleNamespace(name="ast", predict_pcm=predict_ast),
        on_chunk_progress=lambda i, n, cp: checkpoints.append(cp),
    )
    assert result.device_used == "cpu"
    assert smad_calls == ast_calls == [(0, "mps"), (0, "cpu"), (1000, "cpu")]
    assert [len(cp["smad_windows"]) for cp in checkpoints] == [1, 2]


@pytest.mark.parametrize("error", [ModelUnavailableError, pipeline.AnalysisCancelledError])
def test_mps_fallback_preserves_model_and_cancellation_errors(monkeypatch, tmp_path, error):
    monkeypatch.setattr(pipeline, "resolve_device", lambda _: "mps")
    calls = []

    def fail(*a, device, **kw):
        calls.append(device)
        raise error("stop")

    with pytest.raises(error):
        pipeline.run_chunked_analysis(
            tmp_path / "clip.mp4",
            duration_ms=1000,
            model_profile="smad_only",
            pcm_extractor=lambda *a, **kw: bytes(4),
            smad_adapter=SimpleNamespace(name="smad", predict_pcm=fail),
        )
    assert calls == ["mps"]


def test_media_binary_lookup_and_optional_devices(monkeypatch, tmp_path):
    custom = tmp_path / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    custom.touch()
    custom.chmod(0o755)
    monkeypatch.setenv("FFMPEG_PATH", str(custom))
    monkeypatch.setattr(media_probe.shutil, "which", lambda _: "from-path")
    assert media_probe.resolve_ffmpeg_bin() == str(custom)
    assert ffmpeg_exporter._resolve_ffmpeg_binary() == str(custom)
    monkeypatch.setenv("FFPROBE_PATH", str(tmp_path / "missing"))
    assert media_probe.resolve_ffprobe_bin() == "from-path"
    monkeypatch.setattr(media_probe, "resolve_ffmpeg_bin", lambda cfg: None)
    monkeypatch.setattr(media_probe, "resolve_ffprobe_bin", lambda cfg: None)
    monkeypatch.setattr(media_probe.shutil, "which", lambda _: None)
    monkeypatch.setitem(sys.modules, "torch", None)
    caps = media_probe.detect_compute_capabilities()
    assert not caps["ai_runtime_available"] and caps["active_compute_device"] == "cpu"
    monkeypatch.setitem(
        sys.modules,
        "torch",
        SimpleNamespace(backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: True))),
    )
    caps = media_probe.detect_compute_capabilities()
    assert caps["ai_runtime_available"] and caps["mps_available"]
    assert caps["active_compute_device"] == "mps"


def test_no_redis_telemetry_short_circuits(monkeypatch):
    def unexpected(*args, **kwargs):
        pytest.fail("local telemetry contacted an external service")

    import redis

    monkeypatch.setattr(redis.Redis, "from_url", unexpected)
    monkeypatch.setattr(media_probe, "detect_compute_capabilities", unexpected)
    assert media_probe.publish_ai_worker_telemetry(None) is None
    assert media_probe.read_ai_worker_telemetry(None) is None


def test_registry_terminates_and_reaps_registered_children():
    from app.services import subprocess_registry as registry

    # POSIX 子进程忽略 SIGTERM，覆盖超时后的 kill + wait 分支。
    child = (
        "import signal,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); "
        "print('ready',flush=True); time.sleep(30)"
    )
    proc = subprocess.Popen([sys.executable, "-c", child], stdout=subprocess.PIPE)
    try:
        assert proc.stdout.readline().strip() == b"ready"
        registry.register_subprocess(proc)
        assert registry.terminate_all_subprocesses(timeout=0.05) == 1
        assert proc.returncode is not None
        registry.unregister_subprocess(proc)
        assert registry.terminate_all_subprocesses() == 0
    finally:
        proc.kill()
        proc.wait()
        proc.stdout.close()


@pytest.mark.parametrize(
    "platform,expected", [("posix", {}), ("nt", {"creationflags": 0x08000000})]
)
def test_hidden_subprocess_flags(monkeypatch, platform, expected):
    from app.services import subprocess_registry as registry

    monkeypatch.setattr(registry, "os", SimpleNamespace(name=platform))
    assert registry.subprocess_hidden_kwargs() == expected


@pytest.mark.parametrize("desktop_mode", [False, True])
def test_media_probe_decodes_utf8_without_using_the_system_code_page(sandbox_env, desktop_mode):
    from app.services.subprocess_registry import run_media_probe

    sandbox_env["settings"].desktop_mode = desktop_mode
    payload = '{"format":{"filename":"录播 - 中文 空格.mp4"}}'
    command = f"import sys; sys.stdout.buffer.write({payload.encode('utf-8')!r})"
    result = run_media_probe([sys.executable, "-c", command], timeout=5)
    assert result.returncode == 0
    assert result.stdout == payload


def test_cancellation_reaps_encoder_even_without_progress_output(monkeypatch, tmp_path):
    import time

    marker = tmp_path / "started"
    out = tmp_path / "out.mp4"
    program = (
        "import pathlib,sys,time;"
        "pathlib.Path(sys.argv[1]).touch();"
        "pathlib.Path(sys.argv[2]).touch();"
        "time.sleep(8)"
    )
    cmd = [sys.executable, "-c", program, str(marker), str(out)]
    monkeypatch.setattr(ffmpeg_exporter, "_resolve_ffmpeg_binary", lambda: sys.executable)
    monkeypatch.setattr(ffmpeg_exporter, "build_ffmpeg_clip_args", lambda *a, **kw: cmd)
    start = time.monotonic()
    with pytest.raises(ffmpeg_exporter.ClipCancelledError):
        ffmpeg_exporter.execute_ffmpeg_clip(
            tmp_path / "input",
            out,
            export_mode="copy",
            start_ms=0,
            end_ms=1500,
            is_cancelled=marker.exists,
        )
    assert time.monotonic() - start < 5
    assert marker.exists() and not out.exists()


def test_deadline_can_reap_child_while_graceful_shutdown_is_waiting(monkeypatch):
    import threading

    from app.services import subprocess_registry as registry

    term_sent = threading.Event()
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    # A child still alive after the first termination request, on any host.
    monkeypatch.setattr(proc, "terminate", term_sent.set)
    registry.register_subprocess(proc)
    shutdown = threading.Thread(target=registry.terminate_all_subprocesses, args=(5,))
    shutdown.start()
    try:
        assert term_sent.wait(2)
        assert registry.terminate_all_subprocesses(timeout=0) == 1
        shutdown.join(2)
        assert not shutdown.is_alive()
        assert proc.returncode is not None
    finally:
        proc.kill()
        proc.wait()
        shutdown.join()


@pytest.mark.parametrize("adapter_name", ["smad", "ast"])
def test_mps_model_uses_float32_after_switching_device(monkeypatch, tmp_path, adapter_name):
    from unittest.mock import Mock

    from app.ai.adapters.ast_audioset import AstAudioSetAdapter
    from app.ai.adapters.smad import SmadAdapter

    model = Mock()
    model.to.return_value = model
    model.eval.return_value = model
    factory = Mock()
    factory.from_pretrained.return_value = model
    transformers = SimpleNamespace(
        AutoFeatureExtractor=Mock(),
        AutoModelForAudioClassification=factory,
        ASTFeatureExtractor=Mock(),
        ASTForAudioClassification=factory,
    )
    torch = SimpleNamespace(float16="float16", float32="float32")
    monkeypatch.setitem(sys.modules, "transformers", transformers)
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setitem(sys.modules, "numpy", SimpleNamespace())
    adapter = (SmadAdapter if adapter_name == "smad" else AstAudioSetAdapter)(
        model_cache_dir=tmp_path
    )
    adapter._ensure_loaded("cuda")
    adapter._ensure_loaded("mps")
    model.to.assert_called_with(device="mps", dtype=torch.float32)
    if adapter_name == "ast":
        assert factory.from_pretrained.call_args.kwargs["torch_dtype"] == torch.float16


def test_local_media_tasks_without_redis(admin_client, sandbox_env, test_db_factory, monkeypatch):
    from app.services import export_service, local_runner, project_service

    settings = sandbox_env["settings"]
    settings.task_executor = "local"
    settings.desktop_mode = True
    settings.redis_url = "redis://127.0.0.1:1/0"
    monkeypatch.setattr(local_runner, "get_session_factory", lambda: test_db_factory)
    monkeypatch.setattr(local_runner, "get_settings", lambda: settings)
    redis_calls = []

    def reject_redis(*args, **kwargs):
        redis_calls.append(True)
        raise AssertionError("local executor attempted to connect to Redis")

    monkeypatch.setattr(redis.Redis, "from_url", reject_redis)
    status = admin_client.get("/api/system/status").json()
    assert (status["db_ok"], status["redis_ok"], status["task_executor"]) == (True, False, "local")

    ffmpeg = shutil.which("ffmpeg")
    source = sandbox_env["rec_dir"] / "alpha.mp4"
    if ffmpeg:
        subprocess.run(
            [
                ffmpeg,
                "-y",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=duration=4",
                "-c:a",
                "aac",
                str(source),
            ],
            check=True,
            timeout=10,
        )
    project_id = admin_client.post(
        "/api/projects/batch", json={"relative_paths": ["alpha.mp4"]}
    ).json()["projects"][0]["id"]
    path = f"/api/projects/{project_id}"
    assert admin_client.put(
        f"{path}/segments",
        json={"segments": [{"title": "片段", "start_ms": 0, "end_ms": 3000, "is_confirmed": True}]},
    ).is_success
    assert (
        admin_client.post(f"{path}/exports", json={"confirmed_by_user": False}).status_code == 400
    )
    assert admin_client.get("/api/exports/jobs").json()["items"] == []
    active_path = "/api/system/active-tasks"
    idle = {
        "analysis_active": 0,
        "export_active": 0,
        "waveform_active": 0,
        "has_active_tasks": False,
    }
    assert admin_client.get(active_path).json() == idle

    release = threading.Event()
    waveform_started = threading.Event()
    eta_available = threading.Event()
    generate = project_service.generate_project_waveform
    publish = export_service.set_file_progress

    def waveform(*args):
        waveform_started.set()
        assert release.wait(10)
        return generate(*args)

    def progress(*args, **kwargs):
        publish(*args, **kwargs)
        if kwargs["eta_seconds"] is not None:
            eta_available.set()
            assert release.wait(10)

    monkeypatch.setattr(project_service, "generate_project_waveform", waveform)
    monkeypatch.setattr(export_service, "set_file_progress", progress)
    runner = local_runner.get_local_runner()
    try:
        assert admin_client.post(f"{path}/waveform").json()["status"] == "queued"
        assert waveform_started.wait(5)
        assert admin_client.get(active_path).json() == dict(
            idle, waveform_active=1, has_active_tasks=True
        )
        if ffmpeg:
            job = admin_client.post(
                f"{path}/exports", json={"confirmed_by_user": True, "export_mode": "audio_only"}
            ).json()
            assert eta_available.wait(10)
            active = admin_client.get(active_path).json()
            assert (active["export_active"], active["waveform_active"]) == (1, 1)
            detail = admin_client.get(f"/api/exports/jobs/{job['id']}").json()
            assert detail["files"][0]["eta_seconds"] is not None
            assert detail["eta_seconds"] is not None
        release.set()
        deadline = time.monotonic() + 10
        while (
            admin_client.get(active_path).json()["has_active_tasks"] and time.monotonic() < deadline
        ):
            time.sleep(0.03)
        assert admin_client.get(active_path).json() == idle
        with test_db_factory() as db:
            logs = db.scalars(select(TaskLog).where(TaskLog.project_id == project_id)).all()
            assert any("本地异步队列" in log.message for log in logs)
            if ffmpeg:
                result = admin_client.get(f"/api/exports/jobs/{job['id']}").json()
                assert result["status"] == "completed" and result["files"][0]["verified_ok"]
                assert (
                    sandbox_env["exp_dir"] / result["files"][0]["relative_output_path"]
                ).is_file()
                assert admin_client.get(f"{path}/waveform").json()["sample_count"] > 0
            else:
                assert any(log.task_type == "waveform" and log.level == "error" for log in logs)
        assert not redis_calls
    finally:
        release.set()
        runner.shutdown_and_cancel()
        local_runner.reset_shutdown_event()


def test_desktop_recovery_preserves_checkpoints_until_explicit_dispatch(
    admin_client, sandbox_env, test_db_factory, monkeypatch
):
    from app.services import local_runner

    settings = sandbox_env["settings"]
    settings.desktop_mode = True
    settings.task_executor = "local"
    project_id = admin_client.post(
        "/api/projects/batch", json={"relative_paths": ["alpha.mp4"]}
    ).json()["projects"][0]["id"]
    runner = local_runner.get_local_runner()
    submitted = []
    monkeypatch.setattr(runner, "submit_analysis", lambda key: submitted.append(("ai", key)))
    monkeypatch.setattr(runner, "submit_export", lambda key: submitted.append(("export", key)))
    try:
        with test_db_factory() as db:
            run = AnalysisRun(
                project_id=project_id,
                model_profile="smad_only",
                version=1,
                status="running",
                checkpoint_json={"completed_chunks": 3},
            )
            job = ExportJob(project_id=project_id, confirmed_by_user=True, status="queued")
            unconfirmed = ExportJob(
                project_id=project_id, confirmed_by_user=False, status="running"
            )
            db.add_all([run, job, unconfirmed])
            db.flush()
            done = ExportFile(
                export_job_id=job.id, status="completed", relative_output_path="a.mp4"
            )
            pending = ExportFile(
                export_job_id=job.id, status="running", relative_output_path="b.mp4"
            )
            db.add_all([done, pending])
            db.commit()
            recover_interrupted_tasks(db, settings, dispatch=False)
            assert submitted == []
            assert run.status == job.status == unconfirmed.status == pending.status == "failed"
            assert run.checkpoint_json == {"completed_chunks": 3}
            assert done.status == "completed"
            assert admin_client.get("/api/system/active-tasks").json()["has_active_tasks"] is False
            recover_interrupted_tasks(db, settings, dispatch=True)
            assert submitted == [("ai", run.id), ("export", job.id)]
            assert (run.status, job.status, pending.status, done.status) == (
                "queued",
                "queued",
                "queued",
                "completed",
            )
    finally:
        runner.shutdown_and_cancel()
        local_runner.reset_shutdown_event()


def test_local_analysis_queue_shutdown_preserves_checkpoint_and_creates_no_export(
    admin_client, sandbox_env, test_db_factory, monkeypatch
):
    from app.ai.pipeline import AnalysisCancelledError
    from app.services import analysis_service, local_runner

    settings = sandbox_env["settings"]
    settings.task_executor = "local"
    settings.desktop_mode = True
    runner = local_runner.get_local_runner(settings=settings, session_factory=test_db_factory)
    started = threading.Event()
    ran = []

    def controlled_inference(source, *, is_cancelled, on_chunk_progress, **kwargs):
        ran.append(source.name)
        on_chunk_progress(1, 2, {"completed_chunks": 1})
        started.set()
        deadline = time.monotonic() + 5
        while not is_cancelled() and time.monotonic() < deadline:
            time.sleep(0.02)
        assert is_cancelled()
        raise AnalysisCancelledError("关闭测试")

    monkeypatch.setattr(analysis_service, "run_chunked_analysis", controlled_inference)
    projects = admin_client.post(
        "/api/projects/batch", json={"relative_paths": ["alpha.mp4", "bravo.flv"]}
    ).json()["projects"]
    try:
        run_ids = []
        for project in projects:
            result = admin_client.post(f"/api/projects/{project['id']}/analyze", json={})
            assert result.is_success
            run_ids.append(result.json()["run"]["id"])
        assert started.wait(5)
        assert admin_client.get("/api/system/active-tasks").json()["analysis_active"] == 2
        runner.shutdown_and_cancel()
        assert admin_client.get("/api/system/active-tasks").json()["has_active_tasks"] is False
        assert ran == ["alpha.mp4"]
        with test_db_factory() as db:
            active, queued = [db.get(AnalysisRun, key) for key in run_ids]
            assert active.status == queued.status == "cancelled"
            assert active.checkpoint_json == {"completed_chunks": 1}
            assert db.scalars(select(ExportJob)).all() == []
    finally:
        runner.shutdown_and_cancel()
        local_runner.reset_shutdown_event()


def test_worker_startup_recovers_only_analysis(
    admin_client, sandbox_env, test_db_factory, monkeypatch
):
    from app.db import session
    from app.workers import celery_app, tasks

    settings = sandbox_env["settings"]
    project = admin_client.post(
        "/api/projects/batch", json={"relative_paths": ["alpha.mp4"]}
    ).json()["projects"][0]["id"]
    monkeypatch.setattr(celery_app, "get_settings", lambda: settings)
    monkeypatch.setattr(session, "get_session_factory", lambda: test_db_factory)
    monkeypatch.setattr(redis.Redis, "from_url", lambda *a, **kw: redis.Redis())
    monkeypatch.setattr(redis.Redis, "set", lambda *a, **kw: True)
    analysis, exports = [], []
    monkeypatch.setattr(tasks.run_ai_analysis_task, "delay", analysis.append)
    monkeypatch.setattr(tasks.run_export_job_task, "delay", exports.append)
    with test_db_factory() as db:
        run = AnalysisRun(
            project_id=project, model_profile="smad_only", version=1, status="running"
        )
        job = ExportJob(project_id=project, confirmed_by_user=True, status="running")
        db.add_all([run, job])
        db.commit()
        celery_app._recover_on_worker_ready()
        db.refresh(job)
        assert job.status == "running"
        assert analysis == [run.id]
        assert exports == []


def test_sync_waveform_uses_counted_media_pool_and_shares_work(
    admin_client, sandbox_env, test_db_factory, monkeypatch
):
    from concurrent.futures import ThreadPoolExecutor

    from app.api import media
    from app.services import local_runner, project_service

    settings = sandbox_env["settings"]
    settings.task_executor = "local"
    runner = local_runner.get_local_runner(settings=settings, session_factory=test_db_factory)
    first_started, second_started, release = (threading.Event() for _ in range(3))
    sources = []

    def extract(path, *args, **kwargs):
        sources.append(path.name)
        if path.name == "broken.mp4":
            raise RuntimeError("无法解码音频")
        if len(sources) == 1:
            first_started.set()
        if len(sources) == 2:
            second_started.set()
        assert release.wait(8)
        return {"window_ms": 500, "sample_count": 2, "duration_ms": 1000, "peaks": [0.5, 1.0]}

    monkeypatch.setattr(project_service, "extract_waveform_envelope", extract)
    monkeypatch.setattr(media, "extract_waveform_envelope", extract)
    (sandbox_env["rec_dir"] / "broken.mp4").touch()
    names = ["alpha.mp4", "bravo.flv", "charlie.mkv", "broken.mp4"]
    projects = admin_client.post("/api/projects/batch", json={"relative_paths": names}).json()
    paths = [f"/api/projects/{p['id']}/waveform" for p in projects["projects"]]
    try:
        with ThreadPoolExecutor(max_workers=1) as client_pool:
            waiting = client_pool.submit(admin_client.post, f"{paths[0]}?sync=true")
            try:
                assert first_started.wait(5)
                active = admin_client.get("/api/system/active-tasks").json()
                assert active["waveform_active"] == 1 and active["has_active_tasks"]
                for path in paths[:3]:
                    assert admin_client.post(path).json()["status"] == "queued"
                assert second_started.wait(5)
                assert sorted(sources) == ["alpha.mp4", "bravo.flv"]
                assert admin_client.get("/api/system/active-tasks").json()["waveform_active"] == 3
            finally:
                release.set()
            response = waiting.result(timeout=5)
            assert response.is_success and response.json() == {
                "status": "ready",
                "sample_count": 2,
                "duration_ms": 1000,
                "window_ms": 500,
                "peaks": [0.5, 1.0],
            }
        failed = admin_client.post(f"{paths[3]}?sync=true")
        assert failed.status_code == 422 and "无法解码音频" in failed.json()["detail"]
        assert sorted(sources) == sorted(names)
        with test_db_factory() as db:
            failures = db.scalars(
                select(TaskLog).where(
                    TaskLog.task_type == "waveform",
                    TaskLog.level == "error",
                )
            ).all()
            assert len(failures) == 1 and failures[0].project_id == projects["projects"][3]["id"]
    finally:
        release.set()
        runner.shutdown_and_cancel()
        local_runner.reset_shutdown_event()


def test_desktop_resolve_path_security_and_parent_fallback(admin_client, sandbox_env):
    settings = sandbox_env["settings"]
    rec_dir: Path = sandbox_env["rec_dir"]
    exp_dir: Path = sandbox_env["exp_dir"]

    # Web mode must strictly reject host path resolution.
    settings.desktop_mode = False
    web_resp = admin_client.get(
        "/api/files/desktop-resolve", params={"kind": "recordings", "path": "alpha.mp4"}
    )
    assert web_resp.status_code == 403

    # Desktop mode resolves safe files/folders and falls back only on 404 when requested.
    settings.desktop_mode = True
    rec_file = admin_client.get(
        "/api/files/desktop-resolve", params={"kind": "recordings", "path": "alpha.mp4"}
    )
    assert rec_file.status_code == 200
    assert rec_file.json() == {
        "absolute_path": str((rec_dir / "alpha.mp4").resolve()),
        "is_dir": False,
    }

    exp_file = admin_client.get(
        "/api/files/desktop-resolve",
        params={"kind": "exports", "path": "20261128_120000/01_test.mp4"},
    )
    assert exp_file.status_code == 200
    assert exp_file.json() == {
        "absolute_path": str((exp_dir / "20261128_120000/01_test.mp4").resolve()),
        "is_dir": False,
    }

    missing_no_fb = admin_client.get(
        "/api/files/desktop-resolve",
        params={"kind": "exports", "path": "20261128_120000/missing.mp4"},
    )
    assert missing_no_fb.status_code == 404

    missing_fb = admin_client.get(
        "/api/files/desktop-resolve",
        params={
            "kind": "exports",
            "path": "20261128_120000/missing.mp4",
            "fallback_parent": "true",
        },
    )
    assert missing_fb.status_code == 200
    assert missing_fb.json() == {
        "absolute_path": str((exp_dir / "20261128_120000").resolve()),
        "is_dir": True,
    }

    deep_missing_fb = admin_client.get(
        "/api/files/desktop-resolve",
        params={
            "kind": "exports",
            "path": "missing_dir/nested/clip.mp4",
            "fallback_parent": "true",
        },
    )
    assert deep_missing_fb.status_code == 200
    assert deep_missing_fb.json() == {
        "absolute_path": str(exp_dir.resolve()),
        "is_dir": True,
    }

    for fallback in ("false", "true"):
        bad = admin_client.get(
            "/api/files/desktop-resolve",
            params={
                "kind": "recordings",
                "path": "../outside/secret_host_file.txt",
                "fallback_parent": fallback,
            },
        )
        assert bad.status_code == 403


def test_desktop_resolve_blocks_symlink_escape(admin_client, sandbox_env, escape_links):
    sandbox_env["settings"].desktop_mode = True
    for bad_path in escape_links:
        for fallback in ("false", "true"):
            bad = admin_client.get(
                "/api/files/desktop-resolve",
                params={
                    "kind": "recordings",
                    "path": bad_path,
                    "fallback_parent": fallback,
                },
            )
            assert bad.status_code == 403
