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


def test_parse_ffmpeg_progress_fields_and_eta():
    from app.services.ffmpeg_exporter import parse_ffmpeg_progress_fields

    # Prefers out_time_us and speed when present
    pct, eta, speed, processed_ms = parse_ffmpeg_progress_fields(
        {
            "out_time_us": "30000000",
            "out_time_ms": "30000000",
            "out_time": "00:00:30.000000",
            "speed": "2.0x",
            "progress": "continue",
        },
        target_duration_ms=120_000,
    )
    assert pct == 0.25
    assert processed_ms == 30_000
    assert speed == 2.0
    assert eta == 45

    # Falls back to out_time and elapsed_seconds when out_time_us and speed are N/A
    pct2, eta2, speed2, processed2 = parse_ffmpeg_progress_fields(
        {
            "out_time_us": "N/A",
            "out_time": "00:01:00.000000",
            "speed": "N/A",
            "progress": "continue",
        },
        target_duration_ms=120_000,
        elapsed_seconds=15.0,
    )
    assert pct2 == 0.5
    assert processed2 == 60_000
    assert speed2 == 4.0
    assert eta2 == 15

    # End marker reaches 100% and 0s remaining
    pct3, eta3, _, processed3 = parse_ffmpeg_progress_fields(
        {"progress": "end", "speed": "3.0x"},
        target_duration_ms=90_000,
    )
    assert pct3 == 1.0
    assert eta3 == 0
    assert processed3 == 90_000


def test_export_live_progress_and_eta_aggregation(sandbox_env, test_db_factory, admin_client):
    from datetime import UTC, datetime

    from app.db.models import EditSegment, ExportFile, ExportJob, Project, ProjectStatus, SourceFile
    from app.services.export_progress import clear_job_progress, set_file_progress
    from app.services.project_service import get_project_detail

    settings = sandbox_env["settings"]
    with test_db_factory() as db:
        sf = SourceFile(
            relative_path="alpha.mp4",
            file_name="alpha.mp4",
            extension="mp4",
            file_size=1024,
            mtime_ns=123,
            duration_ms=600_000,
        )
        db.add(sf)
        db.flush()

        project = Project(
            source_file_id=sf.id,
            title="Live Export Progress Test",
            status=ProjectStatus.EXPORTING.value,
        )
        db.add(project)
        db.flush()

        seg1 = EditSegment(
            project_id=project.id,
            sort_order=1,
            title="Song A",
            start_ms=0,
            end_ms=120_000,
            label="singing",
            is_confirmed=True,
        )
        seg2 = EditSegment(
            project_id=project.id,
            sort_order=2,
            title="Song B",
            start_ms=150_000,
            end_ms=270_000,
            label="singing",
            is_confirmed=True,
        )
        db.add_all([seg1, seg2])
        db.flush()

        job = ExportJob(
            project_id=project.id,
            confirmed_by_user=True,
            output_subfolder="20261128_test",
            export_mode="encode",
            video_codec="h264",
            audio_codec="aac",
            crf=20,
            conflict_policy="rename",
            status="running",
            total_items=2,
            completed_items=1,
            failed_items=0,
            started_at=datetime.now(UTC),
        )
        db.add(job)
        db.flush()

        ef1 = ExportFile(
            export_job_id=job.id,
            edit_segment_id=seg1.id,
            relative_output_path="20261128_test/01_SongA.mp4",
            file_size=5000,
            duration_ms=120_000,
            status="completed",
            verified_ok=True,
        )
        ef2 = ExportFile(
            export_job_id=job.id,
            edit_segment_id=seg2.id,
            relative_output_path="20261128_test/02_SongB.mp4",
            status="running",
            verified_ok=False,
        )
        db.add_all([ef1, ef2])
        db.commit()
        job_id = job.id
        ef2_id = ef2.id
        project_id = project.id

    set_file_progress(
        settings.redis_url,
        job_id,
        ef2_id,
        progress=0.5,
        eta_seconds=12,
        speed=5.0,
        processed_ms=60_000,
    )
    try:
        res = admin_client.get("/api/exports/jobs")
        assert res.status_code == 200
        jobs = res.json()["items"]
        target_job = next(j for j in jobs if j["id"] == job_id)
        assert target_job["progress"] == 0.75
        assert target_job["eta_seconds"] == 12
        assert target_job["files"][0]["progress"] == 1.0
        assert target_job["files"][0]["eta_seconds"] is None
        assert target_job["files"][1]["progress"] == 0.5
        assert target_job["files"][1]["eta_seconds"] == 12
        assert target_job["files"][1]["target_duration_ms"] == 120_000

        with test_db_factory() as db:
            detail = get_project_detail(db, project_id, redis_url=settings.redis_url)
            assert detail is not None
            assert detail.export_jobs[0].progress == 0.75
            assert detail.export_jobs[0].eta_seconds == 12
    finally:
        clear_job_progress(settings.redis_url, job_id)


def test_encoder_really_available_uses_256x256_and_caches(monkeypatch):
    import subprocess

    from app.services import ffmpeg_exporter

    monkeypatch.setattr(ffmpeg_exporter, "_ENCODER_CACHE", {})
    calls: list[list[str]] = []

    def _fake_run(args, **_kwargs):
        calls.append(list(args))
        return subprocess.CompletedProcess(args, 0)

    monkeypatch.setattr(ffmpeg_exporter.subprocess, "run", _fake_run)
    assert ffmpeg_exporter._encoder_really_available("ffmpeg", "h264_nvenc") is True
    assert ffmpeg_exporter._encoder_really_available("ffmpeg", "h264_nvenc") is True
    assert len(calls) == 1
    cmd = calls[0]
    assert "color=c=black:s=256x256:d=0.1" in cmd
    assert ["-preset", "p6", "-rc", "vbr", "-cq", "20", "-b:v", "0"] == cmd[
        cmd.index("-preset") : cmd.index("-b:v") + 2
    ]
    assert "-spatial-aq" in cmd and "-temporal-aq" in cmd


def test_build_ffmpeg_clip_args_gpu_and_cpu_fallback(monkeypatch, tmp_path: Path):
    from app.services import ffmpeg_exporter

    monkeypatch.setattr(ffmpeg_exporter, "_ENCODER_CACHE", {})
    monkeypatch.setattr(
        ffmpeg_exporter,
        "_encoder_really_available",
        lambda _bin, encoder: encoder in ("h264_nvenc", "hevc_nvenc"),
    )

    src = tmp_path / "src.mp4"
    out = tmp_path / "out.mp4"

    gpu_args = ffmpeg_exporter.build_ffmpeg_clip_args(
        "ffmpeg",
        src,
        out,
        start_ms=10_000,
        end_ms=30_000,
        export_mode="encode",
        video_codec="h264",
        crf=20,
    )
    assert gpu_args[gpu_args.index("-hwaccel") : gpu_args.index("-hwaccel") + 2] == [
        "-hwaccel",
        "cuda",
    ]
    assert gpu_args[gpu_args.index("-c:v") : gpu_args.index("-c:v") + 2] == ["-c:v", "h264_nvenc"]
    assert "-preset" in gpu_args and gpu_args[gpu_args.index("-preset") + 1] == "p6"
    assert "-rc" in gpu_args and gpu_args[gpu_args.index("-rc") + 1] == "vbr"
    assert "-cq" in gpu_args and gpu_args[gpu_args.index("-cq") + 1] == "20"
    assert "-spatial-aq" in gpu_args and "-temporal-aq" in gpu_args

    sw_dec_args = ffmpeg_exporter.build_ffmpeg_clip_args(
        "ffmpeg",
        src,
        out,
        start_ms=10_000,
        end_ms=30_000,
        export_mode="encode",
        video_codec="h265",
        crf=22,
        allow_gpu=True,
        use_cuda_hwaccel=False,
    )
    assert "-hwaccel" not in sw_dec_args
    assert sw_dec_args[sw_dec_args.index("-c:v") : sw_dec_args.index("-c:v") + 2] == [
        "-c:v",
        "hevc_nvenc",
    ]

    cpu_args = ffmpeg_exporter.build_ffmpeg_clip_args(
        "ffmpeg",
        src,
        out,
        start_ms=10_000,
        end_ms=30_000,
        export_mode="encode",
        video_codec="h264",
        crf=20,
        allow_gpu=False,
    )
    assert "-hwaccel" not in cpu_args
    assert cpu_args[cpu_args.index("-c:v") : cpu_args.index("-c:v") + 2] == ["-c:v", "libx264"]
    assert cpu_args[cpu_args.index("-crf") : cpu_args.index("-crf") + 2] == ["-crf", "20"]
    assert cpu_args[cpu_args.index("-preset") : cpu_args.index("-preset") + 2] == [
        "-preset",
        "medium",
    ]


def test_execute_ffmpeg_clip_three_tier_fallback_and_cancel(monkeypatch, tmp_path: Path):
    import pytest

    from app.services import ffmpeg_exporter

    monkeypatch.setattr(ffmpeg_exporter.media_probe, "resolve_ffmpeg_bin", lambda: "ffmpeg")
    monkeypatch.setattr(
        ffmpeg_exporter,
        "_encoder_really_available",
        lambda _bin, encoder: encoder == "h264_nvenc",
    )

    attempts: list[tuple[bool, bool | None, str | None]] = []

    def _fake_once(**kwargs):
        attempts.append(
            (kwargs["allow_gpu"], kwargs["use_cuda_hwaccel"], kwargs["encoder_label"])
        )
        if len(attempts) < 3:
            raise RuntimeError(f"simulated failure on {kwargs['encoder_label']}")
        return ffmpeg_exporter.ClipExecResult(
            file_size=1234,
            duration_ms=20_000,
            verified_ok=True,
            encoder_used=kwargs["encoder_label"],
        )

    monkeypatch.setattr(ffmpeg_exporter, "_run_ffmpeg_clip_once", _fake_once)
    res = ffmpeg_exporter.execute_ffmpeg_clip(
        tmp_path / "in.mp4",
        tmp_path / "out.mp4",
        start_ms=0,
        end_ms=20_000,
        export_mode="encode",
        video_codec="h264",
    )
    assert attempts == [
        (True, True, "h264_nvenc (cuda)"),
        (True, False, "h264_nvenc"),
        (False, False, "libx264"),
    ]
    assert res.encoder_used == "libx264"

    # Cancellation must abort immediately without retrying fallback stages.
    attempts.clear()

    def _fake_cancel(**kwargs):
        attempts.append(
            (kwargs["allow_gpu"], kwargs["use_cuda_hwaccel"], kwargs["encoder_label"])
        )
        raise ffmpeg_exporter.ClipCancelledError("Export cancelled by user")

    monkeypatch.setattr(ffmpeg_exporter, "_run_ffmpeg_clip_once", _fake_cancel)
    with pytest.raises(ffmpeg_exporter.ClipCancelledError):
        ffmpeg_exporter.execute_ffmpeg_clip(
            tmp_path / "in.mp4",
            tmp_path / "out.mp4",
            start_ms=0,
            end_ms=20_000,
            export_mode="encode",
            video_codec="h264",
        )
    assert len(attempts) == 1


def test_export_jobs_pagination_default_crf_23_out_of_range_crf_and_delete_cancelled(
    admin_client, sandbox_env, test_db_factory, monkeypatch
):
    from app.db.models import EditSegment, ExportFile, ExportJob, Project, ProjectStatus, SourceFile
    from app.services import ffmpeg_exporter
    from app.workers import tasks as worker_tasks

    monkeypatch.setattr(
        worker_tasks.run_export_job_task,
        "delay",
        lambda *_args, **_kwargs: type("DummyAsync", (), {"id": "mock-celery-id"})(),
    )
    monkeypatch.setattr(ffmpeg_exporter, "_ENCODER_CACHE", {})
    monkeypatch.setattr(
        ffmpeg_exporter,
        "_encoder_really_available",
        lambda _bin, encoder: encoder == "h264_nvenc",
    )

    exp_dir: Path = sandbox_env["exp_dir"]
    rec_dir: Path = sandbox_env["rec_dir"]
    src_video = rec_dir / "alpha.mp4"

    # Default CRF is 23, and out-of-slider values like 0 and 51 work cleanly.
    default_req = CreateExportRequest(confirmed_by_user=True)
    assert default_req.crf == 23
    low_args = ffmpeg_exporter.build_ffmpeg_clip_args(
        "ffmpeg", src_video, exp_dir / "low.mp4", start_ms=0, end_ms=5000, crf=0
    )
    high_args = ffmpeg_exporter.build_ffmpeg_clip_args(
        "ffmpeg", src_video, exp_dir / "high.mp4", start_ms=0, end_ms=5000, crf=51
    )
    assert low_args[low_args.index("-cq") : low_args.index("-cq") + 2] == ["-cq", "0"]
    assert high_args[high_args.index("-cq") : high_args.index("-cq") + 2] == ["-cq", "51"]

    with test_db_factory() as db:
        sf = SourceFile(
            relative_path="alpha.mp4",
            file_name="alpha.mp4",
            extension="mp4",
            file_size=1024,
            mtime_ns=456,
            duration_ms=120_000,
        )
        db.add(sf)
        db.flush()
        project = Project(
            source_file_id=sf.id,
            title="Export Pagination Delete Test",
            status=ProjectStatus.CONFIRMED.value,
        )
        db.add(project)
        db.flush()
        seg = EditSegment(
            project_id=project.id,
            sort_order=1,
            title="Clip 1",
            start_ms=0,
            end_ms=30_000,
            label="singing",
            is_confirmed=True,
        )
        db.add(seg)
        db.flush()

        preserved_file = exp_dir / "keep_me.mp4"
        preserved_file.write_bytes(b"keep-disk-bytes")

        jobs = []
        for idx, st in enumerate(("queued", "running", "completed", "failed", "cancelled")):
            job = ExportJob(
                project_id=project.id,
                confirmed_by_user=True,
                output_subfolder=f"sub_{idx}",
                export_mode="encode",
                video_codec="h264",
                audio_codec="aac",
                crf=0 if idx == 0 else (51 if idx == 4 else None),
                conflict_policy="rename",
                status=st,
                total_items=1,
                completed_items=1 if st == "completed" else 0,
                failed_items=1 if st == "failed" else 0,
            )
            db.add(job)
            db.flush()
            db.add(
                ExportFile(
                    export_job_id=job.id,
                    edit_segment_id=seg.id,
                    relative_output_path="keep_me.mp4",
                    status="completed" if st == "cancelled" else st,
                    verified_ok=True,
                )
            )
            jobs.append(job)
        db.commit()
        ids_by_status = {j.status: j.id for j in jobs}

    # Verify pagination (page=1 and page=2 with page_size=2) and newest-first order
    p1 = admin_client.get("/api/exports/jobs?page=1&page_size=2")
    assert p1.status_code == 200
    d1 = p1.json()
    assert d1["total"] == 5
    assert d1["page"] == 1
    assert d1["page_size"] == 2
    assert len(d1["items"]) == 2
    assert [it["id"] for it in d1["items"]] == [
        ids_by_status["cancelled"],
        ids_by_status["failed"],
    ]
    assert d1["items"][0]["crf"] == 51

    p3 = admin_client.get("/api/exports/jobs?page=3&page_size=2")
    assert p3.status_code == 200
    assert [it["id"] for it in p3.json()["items"]] == [ids_by_status["queued"]]
    assert p3.json()["items"][0]["crf"] == 0

    # Reject delete for non-cancelled statuses
    for forbidden_status in ("queued", "running", "completed", "failed"):
        resp = admin_client.delete(f"/api/exports/jobs/{ids_by_status[forbidden_status]}")
        assert resp.status_code == 409

    # Missing job -> 404
    assert admin_client.delete("/api/exports/jobs/999999").status_code == 404

    # Delete cancelled job succeeds and preserves disk files
    del_resp = admin_client.delete(f"/api/exports/jobs/{ids_by_status['cancelled']}")
    assert del_resp.status_code == 200
    assert del_resp.json() == {"deleted": True, "files_preserved": True}
    assert preserved_file.is_file() and preserved_file.read_bytes() == b"keep-disk-bytes"

    after = admin_client.get("/api/exports/jobs?page=1&page_size=10").json()
    assert after["total"] == 4
    assert all(it["id"] != ids_by_status["cancelled"] for it in after["items"])
