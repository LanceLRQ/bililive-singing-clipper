import shutil
import subprocess
from pathlib import Path


def test_browse_recordings_filters_supported_formats(admin_client):
    resp = admin_client.get("/api/files/recordings")
    assert resp.status_code == 200
    payload = resp.json()

    assert payload["current_path"] == ""
    assert payload["parent_path"] is None
    assert payload["breadcrumbs"] == [{"name": "录制目录", "path": ""}]

    names = [item["name"] for item in payload["items"]]
    # Directories appear first and notes.txt is filtered out.
    assert "streamer_a" in names
    assert "streamer_b" in names
    assert "notes.txt" not in names
    for expected_vid in (
        "alpha.mp4",
        "bravo.flv",
        "charlie.mkv",
        "delta.mov",
        "echo.avi",
        "foxtrot.ts",
        "golf.webm",
    ):
        assert expected_vid in names

    # Verify absolute paths are never leaked in responses
    raw_text = resp.text
    assert "/allowed_rec" not in raw_text
    assert "/private" not in raw_text


def test_browse_recordings_navigation_search_sort_and_pagination(admin_client):
    # Enter subdirectory and navigate nested dir
    sub = admin_client.get("/api/files/recordings?path=streamer_b/nested")
    assert sub.status_code == 200
    data = sub.json()
    assert data["current_path"] == "streamer_b/nested"
    assert data["parent_path"] == "streamer_b"
    assert [c["path"] for c in data["breadcrumbs"]] == ["", "streamer_b", "streamer_b/nested"]
    assert [i["name"] for i in data["items"]] == ["deep.mp4"]

    # Search and pagination
    paged = admin_client.get(
        "/api/files/recordings?search=a&sort_by=name&sort_order=asc&page=1&page_size=2"
    )
    assert paged.status_code == 200
    assert paged.json()["page_size"] == 2
    assert len(paged.json()["items"]) <= 2

    # Show unsupported files when toggled
    all_files = admin_client.get("/api/files/recordings?only_supported=false")
    assert "notes.txt" in [i["name"] for i in all_files.json()["items"]]


def test_browse_recordings_blocks_traversal(admin_client):
    assert admin_client.get("/api/files/recordings?path=../outside").status_code == 403


def test_browse_recordings_blocks_symlink_escape(admin_client, escape_links):
    response = admin_client.get("/api/files/recordings")
    assert response.status_code == 200
    names = {item["name"] for item in response.json()["items"]}
    assert names.isdisjoint(escape_links)
    assert admin_client.get(
        "/api/files/recordings", params={"path": escape_links[1]}
    ).status_code == 403


def test_browse_exports_directory_b(admin_client):
    root_b = admin_client.get("/api/files/exports")
    assert root_b.status_code == 200
    assert root_b.json()["breadcrumbs"] == [{"name": "切片目录", "path": ""}]
    assert [i["name"] for i in root_b.json()["items"]] == ["20261128_120000"]

    sub_b = admin_client.get("/api/files/exports?path=20261128_120000")
    assert sub_b.status_code == 200
    assert [i["name"] for i in sub_b.json()["items"]] == ["01_test.mp4"]


def test_probe_real_generated_video_when_ffmpeg_available(admin_client, sandbox_env):
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return

    real_mp4: Path = sandbox_env["rec_dir"] / "real_sample.mp4"
    proc = subprocess.run(
        [
            ffmpeg_bin,
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=320x240:d=1",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:v",
            "libx264",
            "-c:a",
            "aac",
            "-shortest",
            str(real_mp4),
        ],
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        return

    resp = admin_client.post(
        "/api/files/probe",
        json={"relative_path": "real_sample.mp4", "compute_hash": True},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["relative_path"] == "real_sample.mp4"
    assert body["width"] == 320
    assert body["height"] == 240
    assert body["video_codec"] == "h264"
    assert body["audio_codec"] == "aac"
    assert body["duration_ms"] is not None and body["duration_ms"] > 500
    assert body["sampled_hash"] is not None
