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
    encoder_used: str | None = None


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

    # NVENC rejects sub-145px probes on Turing+ GPUs, so probe at 256x256 with real quality flags.
    cmd = [
        ffmpeg_bin,
        "-hide_banner",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:d=0.1",
        "-c:v",
        encoder,
    ]
    if "nvenc" in encoder:
        cmd.extend(
            [
                "-pix_fmt",
                "yuv420p",
                "-preset",
                "p6",
                "-rc",
                "vbr",
                "-cq",
                "20",
                "-b:v",
                "0",
                "-spatial-aq",
                "1",
                "-temporal-aq",
                "1",
            ]
        )
    cmd.extend(["-frames:v", "1", "-f", "null", "-"])

    proc = subprocess.run(
        cmd,
        capture_output=True,
        check=False,
        timeout=10,
    )
    ok = proc.returncode == 0
    with _ENCODER_LOCK:
        _ENCODER_CACHE[cache_key] = ok
    return ok


def resolve_video_encoder(ffmpeg_bin: str, codec_hint: str, *, allow_gpu: bool = True) -> str:
    hint = (codec_hint or "h264").lower()
    if hint in ("h265", "hevc"):
        if allow_gpu and _encoder_really_available(ffmpeg_bin, "hevc_nvenc"):
            return "hevc_nvenc"
        return "libx265"
    if hint in ("h264", "auto"):
        if allow_gpu and _encoder_really_available(ffmpeg_bin, "h264_nvenc"):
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
    allow_gpu: bool = True,
    use_cuda_hwaccel: bool | None = None,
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
        resolved_v = resolve_video_encoder(ffmpeg_bin, video_codec, allow_gpu=allow_gpu)
        enable_cuda = (
            allow_gpu and ("nvenc" in resolved_v) and (use_cuda_hwaccel is not False)
        )
        if enable_cuda:
            args.extend(["-hwaccel", "cuda"])

        # Frame-accurate encode with fast pre-seek + short fine seek.
        pre_seek = max(0.0, start_sec - 5.0) if start_sec > 5.0 else 0.0
        post_seek = start_sec - pre_seek
        if pre_seek > 0.0:
            args.extend(["-ss", f"{pre_seek:.3f}"])
        args.extend(["-i", str(input_path)])
        if post_seek > 0.0:
            args.extend(["-ss", f"{post_seek:.3f}"])
        args.extend(["-t", f"{dur_sec:.3f}"])

        args.extend(["-c:v", resolved_v, "-pix_fmt", "yuv420p"])
        if "nvenc" in resolved_v:
            args.extend(
                [
                    "-preset",
                    "p6",
                    "-rc",
                    "vbr",
                    "-cq",
                    str(crf),
                    "-b:v",
                    "0",
                    "-spatial-aq",
                    "1",
                    "-temporal-aq",
                    "1",
                ]
            )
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


ProgressCallback = Callable[[float, int | None, float | None, int], None]


def _parse_hhmmss_ms(raw: str) -> int | None:
    text = raw.strip()
    if not text or text == "N/A":
        return None
    parts = text.split(":")
    if len(parts) != 3:
        return None
    try:
        hours = int(parts[0])
        minutes = int(parts[1])
        seconds = float(parts[2])
    except ValueError:
        return None
    if hours < 0 or minutes < 0 or seconds < 0:
        return None
    return int(round((hours * 3600 + minutes * 60 + seconds) * 1000))


def _parse_speed(raw: str | None) -> float | None:
    if not raw:
        return None
    text = raw.strip().rstrip("xX")
    if not text or text == "N/A":
        return None
    try:
        val = float(text)
    except ValueError:
        return None
    return val if val > 0 else None


def parse_ffmpeg_progress_fields(
    fields: dict[str, str],
    target_duration_ms: int,
    *,
    elapsed_seconds: float | None = None,
) -> tuple[float, int | None, float | None, int]:
    """Parse FFmpeg `-progress pipe:1` fields to (progress, eta_seconds, speed, processed_ms)."""
    safe_target_ms = max(1, int(target_duration_ms))

    if fields.get("progress", "").strip() == "end":
        speed = _parse_speed(fields.get("speed"))
        return 1.0, 0, speed, safe_target_ms

    processed_ms: int | None = None
    raw_us = fields.get("out_time_us", "").strip()
    if raw_us and raw_us != "N/A":
        try:
            processed_ms = max(0, int(raw_us) // 1000)
        except ValueError:
            processed_ms = None

    if processed_ms is None:
        processed_ms = _parse_hhmmss_ms(fields.get("out_time", ""))

    # FFmpeg's `out_time_ms` key actually reports microseconds in many builds.
    if processed_ms is None:
        raw_legacy_us = fields.get("out_time_ms", "").strip()
        if raw_legacy_us and raw_legacy_us != "N/A":
            try:
                processed_ms = max(0, int(raw_legacy_us) // 1000)
            except ValueError:
                processed_ms = None

    clamped_ms = max(0, min(safe_target_ms, processed_ms or 0))
    progress = min(0.99, round(clamped_ms / safe_target_ms, 4))

    speed = _parse_speed(fields.get("speed"))
    remaining_sec = max(0.0, (safe_target_ms - clamped_ms) / 1000.0)
    effective_speed = speed
    eta_seconds: int | None = None

    if speed is not None and speed > 0:
        eta_seconds = max(0, int(round(remaining_sec / speed)))
    elif elapsed_seconds is not None and elapsed_seconds > 0.2 and clamped_ms > 500:
        rate = (clamped_ms / 1000.0) / elapsed_seconds
        if rate > 0:
            effective_speed = rate
            eta_seconds = max(0, int(round(remaining_sec / rate)))

    return progress, eta_seconds, effective_speed, clamped_ms


def _run_ffmpeg_clip_once(
    *,
    ffmpeg_bin: str,
    input_path: Path,
    output_path: Path,
    start_ms: int,
    end_ms: int,
    export_mode: str,
    video_codec: str,
    audio_codec: str,
    crf: int,
    is_cancelled: Callable[[], bool] | None,
    on_progress: ProgressCallback | None,
    allow_gpu: bool,
    use_cuda_hwaccel: bool | None,
    encoder_label: str | None,
) -> ClipExecResult:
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
        allow_gpu=allow_gpu,
        use_cuda_hwaccel=use_cuda_hwaccel,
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

    target_duration_ms = max(1, end_ms - start_ms)
    started_mono = time.monotonic()
    last_emit_mono = 0.0
    progress_fields: dict[str, str] = {}
    cancelled = False
    try:
        for line in proc.stdout:
            if is_cancelled and is_cancelled():
                cancelled = True
                _graceful_kill(proc)
                break
            stripped = line.strip()
            if "=" in stripped:
                key, _, value = stripped.partition("=")
                progress_fields[key.strip()] = value.strip()
                if key.strip() == "progress":
                    now_mono = time.monotonic()
                    is_end = value.strip() == "end"
                    should_emit = (
                        is_end or last_emit_mono == 0.0 or now_mono - last_emit_mono >= 0.5
                    )
                    if on_progress is not None and should_emit:
                        pct, eta_sec, speed, processed_ms = parse_ffmpeg_progress_fields(
                            progress_fields,
                            target_duration_ms,
                            elapsed_seconds=max(0.0, now_mono - started_mono),
                        )
                        on_progress(pct, eta_sec, speed, processed_ms)
                        last_emit_mono = now_mono
                    if is_end:
                        break
                    progress_fields.clear()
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
        encoder_used=encoder_label,
    )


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
    on_progress: ProgressCallback | None = None,
) -> ClipExecResult:
    """Execute FFmpeg clip safely with GPU->CPU fallback, cancellation, and verification."""
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg binary not found in PATH")

    if export_mode != "encode":
        return _run_ffmpeg_clip_once(
            ffmpeg_bin=ffmpeg_bin,
            input_path=input_path,
            output_path=output_path,
            start_ms=start_ms,
            end_ms=end_ms,
            export_mode=export_mode,
            video_codec=video_codec,
            audio_codec=audio_codec,
            crf=crf,
            is_cancelled=is_cancelled,
            on_progress=on_progress,
            allow_gpu=True,
            use_cuda_hwaccel=None,
            encoder_label=export_mode,
        )

    primary_encoder = resolve_video_encoder(ffmpeg_bin, video_codec, allow_gpu=True)
    if "nvenc" in primary_encoder:
        cpu_encoder = resolve_video_encoder(ffmpeg_bin, video_codec, allow_gpu=False)
        attempts: list[tuple[bool, bool, str]] = [
            (True, True, f"{primary_encoder} (cuda)"),
            (True, False, primary_encoder),
            (False, False, cpu_encoder),
        ]
        last_exc: Exception | None = None
        for allow_gpu, use_cuda, label in attempts:
            try:
                return _run_ffmpeg_clip_once(
                    ffmpeg_bin=ffmpeg_bin,
                    input_path=input_path,
                    output_path=output_path,
                    start_ms=start_ms,
                    end_ms=end_ms,
                    export_mode=export_mode,
                    video_codec=video_codec,
                    audio_codec=audio_codec,
                    crf=crf,
                    is_cancelled=is_cancelled,
                    on_progress=on_progress,
                    allow_gpu=allow_gpu,
                    use_cuda_hwaccel=use_cuda,
                    encoder_label=label,
                )
            except ClipCancelledError:
                raise
            except Exception as exc:
                last_exc = exc
        assert last_exc is not None
        raise last_exc

    return _run_ffmpeg_clip_once(
        ffmpeg_bin=ffmpeg_bin,
        input_path=input_path,
        output_path=output_path,
        start_ms=start_ms,
        end_ms=end_ms,
        export_mode=export_mode,
        video_codec=video_codec,
        audio_codec=audio_codec,
        crf=crf,
        is_cancelled=is_cancelled,
        on_progress=on_progress,
        allow_gpu=False,
        use_cuda_hwaccel=False,
        encoder_label=primary_encoder,
    )
