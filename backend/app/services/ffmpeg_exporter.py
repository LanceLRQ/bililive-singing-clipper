import re
import shutil
import signal
import subprocess
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from app.services.media_probe import probe_video_metadata

_STDERR_CAP_BYTES = 4 * 1024 * 1024
_ENCODER_CACHE: dict[str, bool] = {}
_ENCODER_LOCK = threading.Lock()
_INVALID_FILENAME_RE = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


@dataclass(slots=True)
class ClipExecResult:
    file_size: int
    duration_ms: int | None
    verified_ok: bool


class ClipCancelledError(RuntimeError):
    """Raised when an FFmpeg clip execution is cancelled by user."""


def sanitize_filename(name: str, fallback: str = "clip") -> str:
    cleaned = _INVALID_FILENAME_RE.sub("_", name.strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    return cleaned[:100] if cleaned else fallback


def dedup_output_path(target: Path) -> Path:
    """Append ` (N)` suffix if target already exists on disk."""
    if not target.exists():
        return target
    parent = target.parent
    stem = target.stem
    suffix = target.suffix
    for n in range(1, 10_000):
        candidate = parent / f"{stem} ({n}){suffix}"
        if not candidate.exists():
            return candidate
    ts = int(time.time())
    return parent / f"{stem}_{ts}{suffix}"


def _encoder_really_available(ffmpeg_bin: str, encoder: str) -> bool:
    cache_key = f"{ffmpeg_bin}:{encoder}"
    with _ENCODER_LOCK:
        if cache_key in _ENCODER_CACHE:
            return _ENCODER_CACHE[cache_key]

    proc = subprocess.run(
        [
            ffmpeg_bin,
            "-hide_banner",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=64x64:d=0.1",
            "-c:v",
            encoder,
            "-frames:v",
            "1",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        check=False,
        timeout=10,
    )
    ok = proc.returncode == 0
    with _ENCODER_LOCK:
        _ENCODER_CACHE[cache_key] = ok
    return ok


def resolve_video_encoder(ffmpeg_bin: str, codec_hint: str) -> str:
    hint = (codec_hint or "h264").lower()
    if hint in ("h265", "hevc"):
        if _encoder_really_available(ffmpeg_bin, "hevc_nvenc"):
            return "hevc_nvenc"
        return "libx265"
    if hint in ("h264", "auto"):
        if _encoder_really_available(ffmpeg_bin, "h264_nvenc"):
            return "h264_nvenc"
        return "libx264"
    return codec_hint


def build_ffmpeg_clip_args(
    ffmpeg_bin: str,
    input_path: Path,
    output_path: Path,
    *,
    start_ms: int,
    end_ms: int,
    export_mode: str = "encode",
    video_codec: str = "h264",
    audio_codec: str = "aac",
    crf: int = 20,
) -> list[str]:
    """Construct a safe argument vector for FFmpeg clipping (never via shell)."""
    duration_ms = end_ms - start_ms
    if duration_ms <= 0:
        raise ValueError("Clip duration must be positive")

    start_sec = start_ms / 1000.0
    dur_sec = duration_ms / 1000.0

    args = [ffmpeg_bin, "-hide_banner", "-v", "error"]

    if export_mode == "copy":
        args.extend(
            [
                "-ss",
                f"{start_sec:.3f}",
                "-i",
                str(input_path),
                "-t",
                f"{dur_sec:.3f}",
                "-c",
                "copy",
                "-avoid_negative_ts",
                "make_zero",
            ]
        )
        if output_path.suffix.lower() in (".mp4", ".m4v", ".mov"):
            args.extend(["-movflags", "+faststart"])
    elif export_mode == "audio_only":
        audio_enc = "aac"
        if audio_codec == "mp3":
            audio_enc = "libmp3lame"
        elif audio_codec == "flac":
            audio_enc = "flac"
        args.extend(
            [
                "-ss",
                f"{start_sec:.3f}",
                "-i",
                str(input_path),
                "-t",
                f"{dur_sec:.3f}",
                "-vn",
                "-c:a",
                audio_enc,
            ]
        )
        if audio_enc == "aac":
            args.extend(["-b:a", "192k"])
    else:
        # Frame-accurate encode with fast pre-seek + short fine seek.
        pre_seek = max(0.0, start_sec - 5.0) if start_sec > 5.0 else 0.0
        post_seek = start_sec - pre_seek
        if pre_seek > 0.0:
            args.extend(["-ss", f"{pre_seek:.3f}"])
        args.extend(["-i", str(input_path)])
        if post_seek > 0.0:
            args.extend(["-ss", f"{post_seek:.3f}"])
        args.extend(["-t", f"{dur_sec:.3f}"])

        resolved_v = resolve_video_encoder(ffmpeg_bin, video_codec)
        args.extend(["-c:v", resolved_v, "-pix_fmt", "yuv420p"])
        if "nvenc" in resolved_v:
            args.extend(["-cq", str(crf), "-b:v", "0"])
        else:
            args.extend(["-crf", str(crf), "-preset", "medium"])

        a_enc = "aac" if audio_codec in ("aac", "auto", "") else audio_codec
        args.extend(["-c:a", a_enc, "-b:a", "192k"])
        if output_path.suffix.lower() in (".mp4", ".m4v", ".mov"):
            args.extend(["-movflags", "+faststart"])

    args.extend(["-y", "-progress", "pipe:1", str(output_path)])
    return args


def _drain_stderr_ring(pipe, target: list[bytes]) -> None:
    buf = bytearray()
    while True:
        chunk = pipe.read(8192)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > _STDERR_CAP_BYTES:
            del buf[: len(buf) - _STDERR_CAP_BYTES // 2]
    target.append(bytes(buf))


def _graceful_kill(proc: subprocess.Popen) -> None:
    try:
        proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=3)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)
    except OSError:
        pass


def execute_ffmpeg_clip(
    input_path: Path,
    output_path: Path,
    *,
    start_ms: int,
    end_ms: int,
    export_mode: str = "encode",
    video_codec: str = "h264",
    audio_codec: str = "aac",
    crf: int = 20,
    is_cancelled: Callable[[], bool] | None = None,
) -> ClipExecResult:
    """Execute FFmpeg clip safely, monitor cancellation, and verify output."""
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg binary not found in PATH")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    args = build_ffmpeg_clip_args(
        ffmpeg_bin,
        input_path,
        output_path,
        start_ms=start_ms,
        end_ms=end_ms,
        export_mode=export_mode,
        video_codec=video_codec,
        audio_codec=audio_codec,
        crf=crf,
    )

    proc = subprocess.Popen(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    assert proc.stdout is not None
    assert proc.stderr is not None

    stderr_holder: list[bytes] = []
    # Open raw buffer on stderr to cap memory safely
    stderr_thread = threading.Thread(
        target=_drain_stderr_ring, args=(proc.stderr.buffer, stderr_holder), daemon=True
    )
    stderr_thread.start()

    cancelled = False
    try:
        for line in proc.stdout:
            if is_cancelled and is_cancelled():
                cancelled = True
                _graceful_kill(proc)
                break
            if line.strip() == "progress=end":
                break
    finally:
        proc.stdout.close()

    if cancelled:
        stderr_thread.join(timeout=3)
        proc.stderr.close()
        if output_path.exists():
            output_path.unlink(missing_ok=True)
        raise ClipCancelledError("Export cancelled by user")

    rc = proc.wait(timeout=30)
    stderr_thread.join(timeout=5)
    proc.stderr.close()

    if rc != 0:
        err_msg = (
            stderr_holder[0].decode("utf-8", errors="replace").strip()[-500:]
            if stderr_holder
            else ""
        )
        if output_path.exists():
            output_path.unlink(missing_ok=True)
        raise RuntimeError(f"FFmpeg clip failed (exit {rc}): {err_msg}")

    if not output_path.is_file() or output_path.stat().st_size == 0:
        raise RuntimeError("FFmpeg exited 0 but output file is missing or empty")

    probe = probe_video_metadata(output_path)
    verified_ok = probe.duration_ms is not None and probe.duration_ms > 0
    return ClipExecResult(
        file_size=int(output_path.stat().st_size),
        duration_ms=probe.duration_ms,
        verified_ok=verified_ok,
    )
