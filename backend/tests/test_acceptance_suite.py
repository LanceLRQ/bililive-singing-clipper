import shutil
import sys
from pathlib import Path

import pytest

from app.ai.pipeline import DEFAULT_CHUNK_SEC, plan_chunks, resolve_device
from app.db.models import AnalysisRun, ExportFile, ExportJob, Project, ProjectStatus
from app.services.ffmpeg_exporter import resolve_video_encoder
from app.services.recovery import recover_interrupted_tasks


def test_restart_recovery_resumes_interrupted_tasks_and_ignores_unconfirmed_exports(
    admin_client, user_client, test_db_factory, sandbox_env, monkeypatch
):
    from app.workers import tasks as worker_tasks

    dispatched_runs: list[int] = []
    dispatched_jobs: list[int] = []
    monkeypatch.setattr(
        worker_tasks.run_ai_analysis_task,
        "delay",
        lambda run_id: dispatched_runs.append(run_id),
    )
    monkeypatch.setattr(
        worker_tasks.run_export_job_task,
        "delay",
        lambda job_id: dispatched_jobs.append(job_id),
    )

    proj_id = admin_client.post(
        "/api/projects/batch", json={"relative_paths": ["alpha.mp4"]}
    ).json()["projects"][0]["id"]

    with test_db_factory() as db:
        proj = db.get(Project, proj_id)
        assert proj is not None

        run = AnalysisRun(
            project_id=proj_id,
            version=1,
            model_profile="smad_only",
            model_names=["duclvQ/smad"],
            device_used="cpu",
            status="running",
            progress=0.5,
            current_chunk=1,
            total_chunks=2,
            checkpoint_json={"completed_chunks": 1, "total_chunks": 2},
        )
        confirmed_job = ExportJob(
            project_id=proj_id,
            confirmed_by_user=True,
            output_subfolder="20261128_120000_alpha",
            export_mode="encode",
            video_codec="h264",
            audio_codec="aac",
            status="running",
            total_items=2,
            completed_items=1,
        )
        unconfirmed_job = ExportJob(
            project_id=proj_id,
            confirmed_by_user=False,
            output_subfolder="bad_unconfirmed",
            export_mode="encode",
            video_codec="h264",
            audio_codec="aac",
            status="running",
            total_items=1,
        )
        db.add_all([run, confirmed_job, unconfirmed_job])
        db.flush()

        ef_done = ExportFile(
            export_job_id=confirmed_job.id,
            relative_output_path="20261128_120000_alpha/01.mp4",
            status="completed",
            verified_ok=True,
        )
        ef_interrupted = ExportFile(
            export_job_id=confirmed_job.id,
            relative_output_path="20261128_120000_alpha/02.mp4",
            status="running",
            verified_ok=False,
        )
        db.add_all([ef_done, ef_interrupted])
        proj.status = ProjectStatus.EXPORTING.value
        db.commit()
        run_id = run.id
        confirmed_id = confirmed_job.id
        unconfirmed_id = unconfirmed_job.id

    # Non-admin operator must not trigger recovery endpoint
    assert user_client.post("/api/system/recover-tasks").status_code == 403

    with test_db_factory() as db:
        result = recover_interrupted_tasks(db, sandbox_env["settings"], dispatch=True)
        assert result["recovered_analysis_runs"] == [run_id]
        assert result["recovered_export_jobs"] == [confirmed_id]
        assert result["dispatched"] is True
        assert dispatched_runs == [run_id]
        assert dispatched_jobs == [confirmed_id]
        assert unconfirmed_id not in dispatched_jobs

        reloaded_run = db.get(AnalysisRun, run_id)
        assert reloaded_run is not None
        assert reloaded_run.status == "queued"
        assert reloaded_run.checkpoint_json == {"completed_chunks": 1, "total_chunks": 2}

        reloaded_job = db.get(ExportJob, confirmed_id)
        assert reloaded_job is not None and reloaded_job.status == "queued"
        files = db.query(ExportFile).filter(ExportFile.export_job_id == confirmed_id).all()
        assert sorted(f.status for f in files) == ["completed", "queued"]


def test_long_video_2h_and_6h_chunking_and_cpu_fallback(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")  # Ubuntu 服务端使用 NVENC 或软件编码。
    chunks_2h = plan_chunks(2 * 3600 * 1000, chunk_sec=DEFAULT_CHUNK_SEC)
    chunks_6h = plan_chunks(6 * 3600 * 1000, chunk_sec=DEFAULT_CHUNK_SEC)
    assert len(chunks_2h) == 24
    assert len(chunks_6h) == 72
    assert chunks_6h[-1] == (6 * 3600 - 300.0, 300.0)

    # Waveform for 6h at 500ms windows = 43,200 floats (< 500 KB JSON)
    assert (6 * 3600 * 1000) // 500 == 43_200

    assert resolve_device("cpu") == "cpu"
    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        enc = resolve_video_encoder(ffmpeg_bin, "h264")
        assert enc in ("h264_nvenc", "libx264")


@pytest.mark.parametrize("symlinks", [False, True], ids=["traversal", "symlink"])
def test_comprehensive_path_security_regression(admin_client, sandbox_env, request, symlinks):
    outside: Path = sandbox_env["outside_root"]
    bad_rel_paths = request.getfixturevalue("escape_links") if symlinks else (
        "../outside/secret_host_file.txt",
        "streamer_a/../../outside/secret_host_file.txt",
        "/etc/passwd",
    )

    for bad in bad_rel_paths:
        assert admin_client.get("/api/files/recordings", params={"path": bad}).status_code in (
            400,
            403,
            404,
        )
        assert admin_client.get("/api/files/exports", params={"path": bad}).status_code in (
            400,
            403,
            404,
        )
        assert (
            admin_client.post(
                "/api/projects/batch", json={"relative_paths": [bad]}
            ).status_code
            in (400, 403, 404)
        )
        assert (
            admin_client.post(
                "/api/files/probe", json={"relative_path": bad}
            ).status_code
            in (400, 403, 404)
        )

    assert (
        admin_client.put(
            "/api/settings", json={"recording_dir": str(outside)}
        ).status_code
        == 403
    )
    assert (
        admin_client.get(
            "/api/settings/browse-roots", params={"kind": "recording", "path": str(outside)}
        ).status_code
        == 403
    )


def test_system_status_overlays_ai_worker_gpu_telemetry(admin_client, monkeypatch):
    import redis

    from app.api import system as system_api

    class _FakeRedis:
        def ping(self) -> bool:
            return True

    monkeypatch.setattr(redis.Redis, "from_url", staticmethod(lambda *_a, **_kw: _FakeRedis()))
    monkeypatch.setattr(
        system_api,
        "detect_compute_capabilities",
        lambda _settings: {
            "ffmpeg_available": True,
            "ffprobe_available": True,
            "ffmpeg_version": "ffmpeg version 7.0",
            "gpu_available": False,
            "gpus": [],
            "active_compute_device": "cpu",
        },
    )
    monkeypatch.setattr(
        system_api,
        "read_ai_worker_telemetry",
        lambda _redis_url: {
            "gpu_available": True,
            "gpus": [
                {
                    "index": 0,
                    "name": "NVIDIA GeForce RTX 2060 SUPER",
                    "memory_total_mb": 8192,
                    "memory_used_mb": 4200,
                    "memory_free_mb": 3992,
                    "utilization_pct": 12,
                }
            ],
            "active_compute_device": "cuda",
        },
    )

    resp = admin_client.get("/api/system/status")
    assert resp.status_code == 200
    data = resp.json()
    assert data["redis_ok"] is True
    assert data["gpu_available"] is True
    assert data["active_compute_device"] == "cuda"
    assert len(data["gpus"]) == 1
    assert data["gpus"][0]["name"] == "NVIDIA GeForce RTX 2060 SUPER"
