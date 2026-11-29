import secrets
from pathlib import Path

from sqlalchemy import func, select

from app.config import get_settings
from app.db.models import ExportJob, Project, SourceFile


def test_file_preview_is_read_only_and_rejects_unsafe_or_unsupported_paths(
    admin_client, test_db_factory, sandbox_env
):
    rec_dir: Path = sandbox_env["rec_dir"]
    rel_bilibili = "9234980-说说Crystal/录制-9234980-20260129-185504-365-下午好，小聊time～.flv"
    target = rec_dir / rel_bilibili
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"FLV-preview-bytes")

    resp = admin_client.get("/api/files/preview", params={"path": rel_bilibili})
    assert resp.status_code == 200
    body = resp.json()
    assert body["relative_path"] == rel_bilibili
    assert body["file_name"] == target.name
    assert body["extension"] == "flv"
    assert body["file_size"] == len(b"FLV-preview-bytes")
    assert body["project_id"] is None
    assert body["project_status"] is None
    assert body["parsed"]["matched"] is True
    assert body["parsed"]["streamer_name"] == "说说Crystal"
    assert body["parsed"]["stream_title"] == "下午好，小聊time～"
    assert str(rec_dir) not in resp.text

    # 预览绝不能在数据库中创建档案或源文件记录
    with test_db_factory() as db:
        assert db.scalar(select(func.count(Project.id))) == 0
        assert db.scalar(select(func.count(SourceFile.id))) == 0

    for bad_path, expected_codes in [
        ("../outside/secret_host_file.txt", (400, 403, 404)),
        ("/etc/passwd", (400, 403, 404)),
        ("notes.txt", (400,)),
    ]:
        bad_resp = admin_client.get("/api/files/preview", params={"path": bad_path})
        assert bad_resp.status_code in expected_codes


def test_preview_stream_supports_range_auth_and_rejects_escape(
    client, admin_client, sandbox_env
):
    cfg = sandbox_env["settings"]
    rec_dir: Path = sandbox_env["rec_dir"]

    # 未登录禁止访问
    assert client.get("/api/files/stream", params={"path": "alpha.mp4"}).status_code == 401

    raw_bytes = (rec_dir / "alpha.mp4").read_bytes()
    total_len = len(raw_bytes)

    # Cookie 鉴权下的 HEAD + 206 Range + 416
    head = admin_client.head("/api/files/stream", params={"path": "alpha.mp4"})
    assert head.status_code == 200
    assert head.headers.get("accept-ranges") == "bytes"
    assert head.headers.get("content-length") == str(total_len)

    partial = admin_client.get(
        "/api/files/stream",
        params={"path": "alpha.mp4"},
        headers={"Range": "bytes=2-6"},
    )
    assert partial.status_code == 206
    assert partial.content == raw_bytes[2:7]
    assert partial.headers.get("content-range") == f"bytes 2-6/{total_len}"
    assert str(rec_dir) not in str(dict(partial.headers))

    bad_range = admin_client.get(
        "/api/files/stream",
        params={"path": "alpha.mp4"},
        headers={"Range": f"bytes={total_len + 10}-"},
    )
    assert bad_range.status_code == 416

    # 非桌面模式拒绝 access_token
    token = secrets.token_urlsafe()
    client.app.dependency_overrides[get_settings] = lambda: cfg.model_copy(
        update={"desktop_mode": False, "desktop_auth_token": token}
    )
    assert (
        client.get(
            "/api/files/stream",
            params={"path": "alpha.mp4", "access_token": token},
        ).status_code
        == 401
    )

    # 桌面模式允许 access_token Range
    client.app.dependency_overrides[get_settings] = lambda: cfg.model_copy(
        update={"desktop_mode": True, "desktop_auth_token": token}
    )
    desktop_res = client.get(
        "/api/files/stream",
        params={"path": "alpha.mp4", "access_token": token},
        headers={"Range": "bytes=0-3"},
    )
    assert desktop_res.status_code == 206
    assert desktop_res.content == raw_bytes[:4]

    # 拒绝路径穿越与非视频格式
    for bad_path, expected_codes in [
        ("../outside/secret_host_file.txt", (400, 403, 404)),
        ("/etc/passwd", (400, 403, 404)),
        ("notes.txt", (400,)),
    ]:
        bad_stream = admin_client.get("/api/files/stream", params={"path": bad_path})
        assert bad_stream.status_code in expected_codes


def test_preview_and_stream_reject_symlink_escape(admin_client, escape_links):
    file_link, _ = escape_links
    for route in ("preview", "stream"):
        response = admin_client.get(f"/api/files/{route}", params={"path": file_link})
        assert response.status_code == 403


def test_analyze_file_and_batch_archive_lazily_without_auto_export(
    admin_client, test_db_factory, monkeypatch
):
    from app.workers import tasks as worker_tasks

    dispatched_runs: list[int] = []
    monkeypatch.setattr(
        worker_tasks.run_ai_analysis_task,
        "delay",
        lambda run_id: type("Res", (), {"id": f"task-{run_id}"})()
        if dispatched_runs.append(run_id) is None
        else None,
    )

    # 分析前数据库无项目
    assert admin_client.get("/api/projects").json()["total"] == 0

    res = admin_client.post(
        "/api/files/analyze",
        json={"relative_path": "alpha.mp4"},
    )
    assert res.status_code == 200
    data = res.json()
    proj_id = data["project_id"]
    assert proj_id > 0
    assert data["run"]["status"] == "queued"
    assert len(dispatched_runs) == 1

    # 建档后预览接口立即反映 project_id 和状态，且绝不自动生成导出任务
    preview = admin_client.get("/api/files/preview", params={"path": "alpha.mp4"}).json()
    assert preview["project_id"] == proj_id
    assert preview["project_status"] == "queued_analysis"

    # 批量按路径入队分析（含新建与已有项目）
    batch_res = admin_client.post(
        "/api/files/analyze-batch",
        json={"relative_paths": ["alpha.mp4", "bravo.flv"]},
    )
    assert batch_res.status_code == 200
    batch_data = batch_res.json()
    assert len(batch_data) == 2
    assert {item["project_id"] for item in batch_data} >= {proj_id}

    with test_db_factory() as db:
        assert db.scalar(select(func.count(Project.id))) == 2
        assert db.scalar(select(func.count(ExportJob.id))) == 0
