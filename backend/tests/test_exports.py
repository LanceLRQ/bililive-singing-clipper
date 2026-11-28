import shutil
import subprocess
from pathlib import Path

from app.schemas import CreateExportRequest
from app.services.export_service import (
    cancel_export_job,
    create_export_job,
    retry_export_job,
)


def _gen_media(path: Path, *, fmt: str, duration_sec: int = 4) -> bool:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return False
    args = [
        ffmpeg_bin,
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"color=c=darkslateblue:s=320x240:d={duration_sec}",
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency=440:duration={duration_sec}",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-shortest",
    ]
    if fmt == "flv":
        args.extend(["-f", "flv"])
    args.append(str(path))
    proc = subprocess.run(args, capture_output=True, check=False)
    return proc.returncode == 0


def test_unconfirmed_export_is_strictly_blocked(admin_client, sandbox_env):
    rec_dir: Path = sandbox_env["rec_dir"]
    exp_dir: Path = sandbox_env["exp_dir"]
    sample = rec_dir / "block_check.mp4"
    if not _gen_media(sample, fmt="mp4", duration_sec=3):
        return

    proj_id = admin_client.post(
        "/api/projects/batch", json={"relative_paths": ["block_check.mp4"]}
    ).json()["projects"][0]["id"]

    admin_client.put(
        f"/api/projects/{proj_id}/segments",
        json={
            "segments": [
                {
                    "title": "未确认片段",
                    "start_ms": 0,
                    "end_ms": 2000,
                    "is_confirmed": True,
                }
            ]
        },
    )

    before_entries = set(p.name for p in exp_dir.iterdir())
    res = admin_client.post(
        f"/api/projects/{proj_id}/exports",
        json={"confirmed_by_user": False, "export_mode": "encode"},
    )
    assert res.status_code == 400
    after_entries = set(p.name for p in exp_dir.iterdir())
    assert before_entries == after_entries


def test_confirmed_end_to_end_exports_for_mp4_flv_mkv_and_audio(
    admin_client, test_db_factory, sandbox_env, monkeypatch
):
    from app.workers import tasks as worker_tasks

    monkeypatch.setattr(
        worker_tasks.run_export_job_task,
        "delay",
        lambda *_args, **_kwargs: type("DummyAsync", (), {"id": "mock-celery-id"})(),
    )
    rec_dir: Path = sandbox_env["rec_dir"]
    exp_dir: Path = sandbox_env["exp_dir"]
    settings = sandbox_env["settings"]

    for ext, fmt in (("mp4", "mp4"), ("flv", "flv"), ("mkv", "matroska")):
        fname = f"clip_src.{ext}"
        fpath = rec_dir / fname
        if not _gen_media(fpath, fmt=fmt, duration_sec=4):
            continue

        orig_bytes = fpath.read_bytes()
        proj_id = admin_client.post(
            "/api/projects/batch", json={"relative_paths": [fname]}
        ).json()["projects"][0]["id"]

        seg_res = admin_client.put(
            f"/api/projects/{proj_id}/segments",
            json={
                "segments": [
                    {
                        "title": "歌片段A",
                        "start_ms": 500,
                        "end_ms": 2500,
                        "is_confirmed": True,
                    }
                ]
            },
        )
        assert seg_res.status_code == 200

        # Preview first
        preview = admin_client.post(
            f"/api/projects/{proj_id}/exports/preview",
            json={"export_mode": "encode", "output_subfolder": f"batch_{ext}"},
        )
        assert preview.status_code == 200
        assert preview.json()["output_subfolder"] == f"batch_{ext}"
        assert len(preview.json()["items"]) == 1

        # Execute confirmed encode export inline
        with test_db_factory() as db:
            job = create_export_job(
                db,
                settings,
                proj_id,
                user_id=1,
                payload=CreateExportRequest(
                    confirmed_by_user=True,
                    export_mode="encode",
                    output_subfolder=f"batch_{ext}",
                ),
                run_inline=True,
            )
            assert job.status == "completed"
            assert job.completed_items == 1
            assert job.failed_items == 0
            assert len(job.files) == 1
            assert job.files[0].verified_ok is True
            out_file = exp_dir / job.files[0].relative_output_path
            assert out_file.is_file() and out_file.stat().st_size > 0

            # Test rename conflict policy when exporting to the same subfolder again
            job2 = create_export_job(
                db,
                settings,
                proj_id,
                user_id=1,
                payload=CreateExportRequest(
                    confirmed_by_user=True,
                    export_mode="audio_only",
                    audio_codec="aac",
                    conflict_policy="rename",
                    output_subfolder=f"batch_{ext}",
                ),
                run_inline=True,
            )
            assert job2.status == "completed"
            assert job2.files[0].relative_output_path.endswith(".m4a")

        # Original recording must remain untouched
        assert fpath.read_bytes() == orig_bytes

        # Cancel & retry lifecycle on a pre-created queued job
        with test_db_factory() as db:
            job_cancel = create_export_job(
                db,
                settings,
                proj_id,
                user_id=1,
                payload=CreateExportRequest(
                    confirmed_by_user=True,
                    export_mode="copy",
                    output_subfolder=f"cancel_{ext}",
                ),
                run_inline=False,
            )
            cancelled = cancel_export_job(db, job_cancel.id)
            assert cancelled.status == "cancelled"

            retried = retry_export_job(db, settings, job_cancel.id, run_inline=True)
            assert retried.status == "completed"
