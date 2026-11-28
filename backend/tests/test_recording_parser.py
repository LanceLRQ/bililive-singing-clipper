from pathlib import Path

from app.db.models import AnalysisRun
from app.services.recording_parser import (
    DEFAULT_RECORDING_DIR_PATTERN,
    DEFAULT_RECORDING_FILENAME_PATTERN,
    CompiledRecordingRules,
    normalize_named_groups,
    validate_regex_pattern,
)


def test_default_bililive_recorder_parsing_and_invalid_calendar_date():
    rules = CompiledRecordingRules.from_app_settings(
        {
            "recording_filename_pattern": DEFAULT_RECORDING_FILENAME_PATTERN,
            "recording_dir_pattern": DEFAULT_RECORDING_DIR_PATTERN,
        }
    )

    dir_meta = rules.parse_dir_name("9234980-说说Crystal")
    assert dir_meta.matched is True
    assert dir_meta.room_id == "9234980"
    assert dir_meta.streamer_name == "说说Crystal"

    meta = rules.parse_file(
        "9234980-说说Crystal/录制-9234980-20260129-185504-365-下午好，小聊time～.flv"
    )
    assert meta.matched is True
    assert meta.room_id == "9234980"
    assert meta.streamer_name == "说说Crystal"
    assert meta.stream_title == "下午好，小聊time～"
    assert meta.recorded_at == "2026-01-29 18:55:04"
    assert meta.recorded_date == "2026-01-29"

    # Without milliseconds part
    meta_no_ms = rules.parse_file("录制-921076-20260213-143454-我去 这谁啊.flv")
    assert meta_no_ms.matched is True
    assert meta_no_ms.room_id == "921076"
    assert meta_no_ms.recorded_at == "2026-02-13 14:34:54"

    # Invalid calendar date degrades safely without raising
    bad_date = rules.parse_file("录制-9234980-20259999-256100-bad.flv")
    assert bad_date.matched is True
    assert bad_date.recorded_at is None
    assert bad_date.recorded_date is None

    # Unmatched generic file stays unmatched
    generic = rules.parse_file("alpha.mp4")
    assert generic.matched is False


def test_js_named_group_normalization_and_validation():
    js_pattern = (
        r"^(?<streamer>[^-]+)-(?<date>\d{4}-\d{2}-\d{2})"
        r"-(?<time>\d{2}\.\d{2}\.\d{2})-(?<title>.+)$"
    )
    py_pattern = normalize_named_groups(js_pattern)
    assert "(?P<streamer>" in py_pattern
    compiled = validate_regex_pattern(js_pattern, field_label="文件名解析")
    assert compiled is not None

    rules = CompiledRecordingRules(file_re=compiled, dir_re=None)
    meta = rules.parse_file("测试主播-2026-03-15-21.05.30-深夜点歌台.flv")
    assert meta.matched is True
    assert meta.streamer_name == "测试主播"
    assert meta.recorded_at == "2026-03-15 21:05:30"
    assert meta.recorded_date == "2026-03-15"
    assert meta.stream_title == "深夜点歌台"


def test_settings_pattern_api_and_grouped_file_sorting(admin_client, sandbox_env, test_db_factory):
    rec_dir: Path = sandbox_env["rec_dir"]
    up_dir = rec_dir / "9234980-说说Crystal"
    up_dir.mkdir(parents=True, exist_ok=True)
    f_old = "录制-9234980-20251231-193426-403-跨年晚会.flv"
    f_new = "录制-9234980-20260129-185504-365-小聊歌回.flv"
    (up_dir / f_old).write_bytes(b"mock-old")
    (up_dir / f_new).write_bytes(b"mock-new")
    (up_dir / "unparsed_bonus.mp4").write_bytes(b"mock-unparsed")

    # Test recording pattern preview endpoint
    preview_ok = admin_client.post(
        "/api/settings/test-recording-pattern",
        json={
            "filename_pattern": DEFAULT_RECORDING_FILENAME_PATTERN,
            "dir_pattern": DEFAULT_RECORDING_DIR_PATTERN,
            "sample_path": f"9234980-说说Crystal/{f_new}",
        },
    )
    assert preview_ok.status_code == 200
    assert preview_ok.json()["valid"] is True
    assert preview_ok.json()["parsed"]["stream_title"] == "小聊歌回"
    assert preview_ok.json()["parsed"]["recorded_at"] == "2026-01-29 18:55:04"

    preview_bad = admin_client.post(
        "/api/settings/test-recording-pattern",
        json={
            "filename_pattern": r"(?P<unclosed",
            "dir_pattern": DEFAULT_RECORDING_DIR_PATTERN,
            "sample_path": f_new,
        },
    )
    assert preview_bad.status_code == 200
    assert preview_bad.json()["valid"] is False
    assert preview_bad.json()["error"]

    # Reject invalid regex when saving settings
    bad_save = admin_client.put(
        "/api/settings",
        json={"recording_filename_pattern": r"[unclosed"},
    )
    assert bad_save.status_code == 400

    # Directory listing sorts by parsed recorded_at descending while keeping parsed before unparsed
    listing = admin_client.get(
        "/api/files/recordings",
        params={"path": "9234980-说说Crystal", "sort_by": "recorded_at", "sort_order": "desc"},
    )
    assert listing.status_code == 200
    items = listing.json()["items"]
    assert [i["name"] for i in items] == [f_new, f_old, "unparsed_bonus.mp4"]
    assert items[0]["parsed"]["matched"] is True
    assert items[0]["parsed"]["streamer_name"] == "说说Crystal"
    assert items[0]["parsed"]["recorded_date"] == "2026-01-29"
    assert items[2]["parsed"]["matched"] is False

    # Search matches parsed stream title
    searched = admin_client.get(
        "/api/files/recordings",
        params={"path": "9234980-说说Crystal", "search": "跨年晚会"},
    )
    assert searched.status_code == 200
    assert [i["name"] for i in searched.json()["items"]] == [f_old]

    # Creating a project returns parsed metadata and ProjectDetail exposes chunk progress
    created = admin_client.post(
        "/api/projects/batch",
        json={"relative_paths": [f"9234980-说说Crystal/{f_new}"]},
    )
    assert created.status_code == 200
    proj = created.json()["projects"][0]
    assert proj["parsed"]["stream_title"] == "小聊歌回"
    assert proj["parsed"]["recorded_date"] == "2026-01-29"

    with test_db_factory() as db:
        db.add(
            AnalysisRun(
                project_id=proj["id"],
                version=1,
                model_profile="smad_plus_ast_selective",
                model_names=["smad"],
                status="running",
                progress=0.5,
                current_chunk=3,
                total_chunks=6,
            )
        )
        db.commit()

    detail = admin_client.get(f"/api/projects/{proj['id']}")
    assert detail.status_code == 200
    run_out = detail.json()["analysis_runs"][0]
    assert run_out["current_chunk"] == 3
    assert run_out["total_chunks"] == 6
    assert detail.json()["project"]["parsed"]["recorded_at"] == "2026-01-29 18:55:04"
