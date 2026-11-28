import json
import math
import struct
import subprocess
import threading
from pathlib import Path

from app.services.local_runner import is_shutting_down
from app.services.media_probe import resolve_ffmpeg_bin
from app.services.subprocess_registry import graceful_kill_process, tracked_subprocess

WAVEFORM_SAMPLE_RATE = 8000
DEFAULT_WINDOW_MS = 500
_READ_BUFFER_BYTES = 65536
_MAX_STDERR_BYTES = 64 * 1024


def _drain_stderr_tail(pipe, target: list[bytes]) -> None:
    buf = bytearray()
    while True:
        chunk = pipe.read(4096)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > _MAX_STDERR_BYTES:
            del buf[: len(buf) - _MAX_STDERR_BYTES // 2]
    target.append(bytes(buf))


def get_waveform_cache_path(app_cache_dir: str | Path, source_file_id: int) -> Path:
    return Path(app_cache_dir) / "waveforms" / f"source_{source_file_id}.json"


def load_cached_waveform(
    cache_path: Path, expected_size: int, expected_mtime_ns: int
) -> dict | None:
    if not cache_path.is_file():
        return None
    try:
        data = json.loads(cache_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if (
        data.get("source_size") != expected_size
        or data.get("source_mtime_ns") != expected_mtime_ns
    ):
        return None
    return data


def extract_waveform_envelope(
    video_path: Path,
    output_json_path: Path,
    *,
    window_ms: int = DEFAULT_WINDOW_MS,
    source_size: int = 0,
    source_mtime_ns: int = 0,
) -> dict:
    """Decode audio via FFmpeg pipe and stream-compute normalized RMS peaks in O(1) RAM."""
    ffmpeg_bin = resolve_ffmpeg_bin()
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg binary not found in PATH")

    samples_per_window = max(1, (WAVEFORM_SAMPLE_RATE * window_ms) // 1000)

    rms_values: list[float] = []
    max_rms = 0.0
    leftover = b""
    win_sum_sq = 0.0
    win_count = 0

    def _flush_window() -> None:
        nonlocal max_rms, win_sum_sq, win_count
        if win_count == 0:
            return
        rms = math.sqrt(win_sum_sq / win_count)
        if rms > max_rms:
            max_rms = rms
        rms_values.append(rms)
        win_sum_sq = 0.0
        win_count = 0

    with tracked_subprocess(
        [
            ffmpeg_bin,
            "-v",
            "error",
            "-i",
            str(video_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(WAVEFORM_SAMPLE_RATE),
            "-f",
            "f32le",
            "pipe:1",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as proc:
        stderr_holder: list[bytes] = []
        stderr_thread = threading.Thread(
            target=_drain_stderr_tail, args=(proc.stderr, stderr_holder), daemon=True
        )
        stderr_thread.start()
        try:
            while not is_shutting_down():
                chunk = proc.stdout.read(_READ_BUFFER_BYTES)
                if not chunk:
                    break
                data = leftover + chunk
                aligned_len = (len(data) // 4) * 4
                leftover = data[aligned_len:]
                for (sample,) in struct.iter_unpack("<f", memoryview(data)[:aligned_len]):
                    if math.isfinite(sample):
                        win_sum_sq += sample * sample
                    win_count += 1
                    if win_count >= samples_per_window:
                        _flush_window()
            if is_shutting_down():
                raise RuntimeError("应用正在关闭，已中断波形提取")
            return_code = proc.wait(timeout=30)
        finally:
            graceful_kill_process(proc)
            stderr_thread.join()
    _flush_window()

    if return_code != 0:
        err_text = (
            stderr_holder[0].decode("utf-8", errors="replace").strip() if stderr_holder else ""
        )
        raise RuntimeError(f"FFmpeg waveform extraction failed (exit {return_code}): {err_text}")

    if not rms_values:
        raise RuntimeError("No audio samples decoded from media file")

    if max_rms > 0.0:
        peaks = [round(v / max_rms, 4) for v in rms_values]
    else:
        peaks = [0.0 for _ in rms_values]

    payload = {
        "window_ms": window_ms,
        "sample_count": len(peaks),
        "duration_ms": len(peaks) * window_ms,
        "source_size": source_size,
        "source_mtime_ns": source_mtime_ns,
        "peaks": peaks,
    }

    output_json_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_json_path.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    tmp_path.replace(output_json_path)
    return payload


def extract_audio_chunk_pcm(
    video_path: Path,
    start_sec: float,
    duration_sec: float,
    *,
    sample_rate: int = 16000,
) -> bytes:
    """Decode a bounded audio slice to mono 16kHz f32le PCM bytes for chunked AI inference."""
    ffmpeg_bin = resolve_ffmpeg_bin()
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg binary not found in PATH")

    with tracked_subprocess(
        [
            ffmpeg_bin,
            "-v",
            "error",
            "-ss",
            f"{max(0.0, start_sec):.3f}",
            "-t",
            f"{max(0.1, duration_sec):.3f}",
            "-i",
            str(video_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(sample_rate),
            "-f",
            "f32le",
            "pipe:1",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as proc:
        stdout, stderr = proc.communicate(timeout=180)
    if proc.returncode != 0:
        err = stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"FFmpeg chunk decode failed (exit {proc.returncode}): {err}")
    return stdout
