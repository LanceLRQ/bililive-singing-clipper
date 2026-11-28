import shutil
import subprocess
from pathlib import Path

from app.services.media_stream import RangeNotSatisfiableError, parse_range_header


def _create_test_video(path: Path, *, fmt: str) -> bool:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return False
    args = [
        ffmpeg_bin,
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=navy:s=320x240:d=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=523.25:duration=2",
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


def test_parse_range_header_variants():
    assert parse_range_header("bytes=0-99", 1000) == (0, 99)
    assert parse_range_header("bytes=500-", 1000) == (500, 999)
    assert parse_range_header("bytes=-200", 1000) == (800, 999)
    assert parse_range_header("bytes=900-5000", 1000) == (900, 999)

    try:
        parse_range_header("bytes=1000-", 1000)
        raise AssertionError("Expected RangeNotSatisfiableError")
    except RangeNotSatisfiableError:
        pass


def test_http_range_stream_and_auth_and_waveform(admin_client, client, sandbox_env):
    rec_dir: Path = sandbox_env["rec_dir"]
    flv_path = rec_dir / "stream_sample.flv"
    if not _create_test_video(flv_path, fmt="flv"):
        return

    created = admin_client.post(
        "/api/projects/batch",
        json={"relative_paths": ["stream_sample.flv"]},
    )
    assert created.status_code == 200
    proj_id = created.json()["projects"][0]["id"]

    # Unauthenticated request must fail
    assert client.get(f"/api/projects/{proj_id}/stream").status_code == 401

    raw_bytes = flv_path.read_bytes()
    total_len = len(raw_bytes)
    assert total_len > 1024

    # HEAD request advertises Accept-Ranges
    head = admin_client.head(f"/api/projects/{proj_id}/stream")
    assert head.status_code == 200
    assert head.headers.get("accept-ranges") == "bytes"
    assert head.headers.get("content-length") == str(total_len)

    # Range 206 byte accuracy check
    r_start, r_end = 128, 1151
    partial = admin_client.get(
        f"/api/projects/{proj_id}/stream",
        headers={"Range": f"bytes={r_start}-{r_end}"},
    )
    assert partial.status_code == 206
    assert partial.headers.get("content-type") == "video/x-flv"
    assert partial.headers.get("content-range") == f"bytes {r_start}-{r_end}/{total_len}"
    assert partial.content == raw_bytes[r_start : r_end + 1]
    assert str(rec_dir) not in str(dict(partial.headers))

    # Out-of-range returns 416
    bad_range = admin_client.get(
        f"/api/projects/{proj_id}/stream",
        headers={"Range": f"bytes={total_len + 10}-"},
    )
    assert bad_range.status_code == 416

    # Waveform initially missing
    wf_missing = admin_client.get(f"/api/projects/{proj_id}/waveform")
    assert wf_missing.status_code == 200
    assert wf_missing.json()["status"] == "missing"

    # Generate waveform synchronously and verify cache hit
    wf_gen = admin_client.post(f"/api/projects/{proj_id}/waveform?sync=true")
    assert wf_gen.status_code == 200
    wf_data = wf_gen.json()
    assert wf_data["status"] == "ready"
    assert wf_data["sample_count"] >= 3
    assert max(wf_data["peaks"]) == 1.0

    wf_cached = admin_client.get(f"/api/projects/{proj_id}/waveform")
    assert wf_cached.status_code == 200
    assert wf_cached.json() == wf_data
