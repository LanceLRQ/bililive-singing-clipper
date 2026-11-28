import hashlib
import json
import os
import shutil
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from app.config import Settings, get_settings
from app.services.subprocess_registry import run_media_probe

AI_TELEMETRY_REDIS_KEY = "bsc:ai_worker_telemetry"
SAMPLE_CHUNK_BYTES = 256 * 1024
SAMPLE_SEGMENTS = 8
SAMPLED_HASH_THRESHOLD = SAMPLE_CHUNK_BYTES * SAMPLE_SEGMENTS


@dataclass(slots=True)
class ProbeMetadata:
    duration_ms: int | None
    width: int | None
    height: int | None
    video_codec: str | None
    audio_codec: str | None
    format_name: str | None
    raw_metadata: dict


def compute_sampled_hash(file_path: Path) -> tuple[str, str]:
    """Compute a fast multi-segment fingerprint for large media files.

    Files smaller than 2 MiB are hashed in full; larger files sample 8 evenly
    spaced 256 KiB slices prefixed by the 8-byte little-endian file size.
    """
    file_size = file_path.stat().st_size
    hasher = hashlib.sha256()

    if file_size < SAMPLED_HASH_THRESHOLD:
        with file_path.open("rb") as fh:
            while chunk := fh.read(65536):
                hasher.update(chunk)
        return hasher.hexdigest(), "sha256-full"

    sample_size = min(SAMPLE_CHUNK_BYTES, max(1, file_size // SAMPLE_SEGMENTS))
    max_offset = file_size - sample_size
    hasher.update(file_size.to_bytes(8, "little", signed=False))

    with file_path.open("rb") as fh:
        for index in range(SAMPLE_SEGMENTS):
            offset = (index * max_offset) // (SAMPLE_SEGMENTS - 1)
            fh.seek(offset)
            data = fh.read(sample_size)
            hasher.update(data)

    return hasher.hexdigest(), "sha256-sampled-8x256k"


def _resolve_media_binary(name: str, configured: str) -> str | None:
    for override in (configured, os.environ.get(f"{name.upper()}_PATH")):
        if override and os.path.isfile(override) and os.access(override, os.X_OK):
            return override
    found = shutil.which(name)
    if found:
        return found
    if os.name == "nt":
        filename = f"{name}.exe"
        directories = [
            Path(os.environ.get("SystemDrive", "C:") + "/ffmpeg/bin"),
            Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "ffmpeg" / "bin",
        ]
    else:
        filename = name
        directories = [Path(p) for p in ("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin")]
    for directory in directories:
        candidate = directory / filename
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def resolve_ffmpeg_bin(settings: Settings | None = None) -> str | None:
    return _resolve_media_binary("ffmpeg", (settings or get_settings()).ffmpeg_path)


def resolve_ffprobe_bin(settings: Settings | None = None) -> str | None:
    return _resolve_media_binary("ffprobe", (settings or get_settings()).ffprobe_path)


def probe_video_metadata(file_path: Path) -> ProbeMetadata:
    """Inspect video/audio streams via ffprobe using an argument list (no shell)."""
    ffprobe_bin = resolve_ffprobe_bin()
    if not ffprobe_bin:
        raise RuntimeError("ffprobe binary not found in PATH")

    proc = run_media_probe(
        [
            ffprobe_bin,
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(file_path),
        ],
        timeout=30,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe failed (exit {proc.returncode}): {proc.stderr.strip()}")

    payload = json.loads(proc.stdout or "{}")
    fmt = payload.get("format") or {}
    duration_raw = fmt.get("duration")
    duration_ms: int | None = None
    if duration_raw is not None:
        try:
            duration_ms = int(round(float(duration_raw) * 1000))
        except (TypeError, ValueError):
            duration_ms = None

    width: int | None = None
    height: int | None = None
    video_codec: str | None = None
    audio_codec: str | None = None

    for stream in payload.get("streams") or []:
        codec_type = stream.get("codec_type")
        if codec_type == "video" and video_codec is None:
            video_codec = stream.get("codec_name")
            w_val = stream.get("width")
            h_val = stream.get("height")
            width = int(w_val) if w_val is not None else None
            height = int(h_val) if h_val is not None else None
        elif codec_type == "audio" and audio_codec is None:
            audio_codec = stream.get("codec_name")

    return ProbeMetadata(
        duration_ms=duration_ms,
        width=width,
        height=height,
        video_codec=video_codec,
        audio_codec=audio_codec,
        format_name=fmt.get("format_name"),
        raw_metadata={
            "format": {
                "format_name": fmt.get("format_name"),
                "bit_rate": fmt.get("bit_rate"),
                "duration": fmt.get("duration"),
            },
            "stream_count": len(payload.get("streams") or []),
        },
    )


def detect_compute_capabilities() -> dict:
    """Detect ffmpeg/ffprobe and NVIDIA GPU availability without crashing if absent."""
    ffmpeg_bin = resolve_ffmpeg_bin()
    ffprobe_bin = resolve_ffprobe_bin()
    ffmpeg_version: str | None = None
    if ffmpeg_bin:
        ver_proc = run_media_probe([ffmpeg_bin, "-version"], timeout=5)
        if ver_proc.returncode == 0 and ver_proc.stdout:
            ffmpeg_version = ver_proc.stdout.splitlines()[0].strip()

    gpus: list[dict] = []
    nvidia_smi = shutil.which("nvidia-smi")
    if nvidia_smi:
        gpu_proc = run_media_probe(
            [
                nvidia_smi,
                "--query-gpu=index,name,memory.total,memory.used,memory.free,utilization.gpu",
                "--format=csv,noheader,nounits",
            ],
            timeout=5,
        )
        if gpu_proc.returncode == 0:
            for line in gpu_proc.stdout.splitlines():
                parts = [p.strip() for p in line.split(",")]
                if len(parts) >= 6:
                    gpus.append(
                        {
                            "index": int(parts[0]),
                            "name": parts[1],
                            "memory_total_mb": int(parts[2]),
                            "memory_used_mb": int(parts[3]),
                            "memory_free_mb": int(parts[4]),
                            "utilization_pct": int(parts[5]),
                        }
                    )

    try:
        import torch
    except (ImportError, OSError):
        torch = None
    mps = getattr(getattr(torch, "backends", None), "mps", None)
    mps_available = bool(mps and mps.is_available())
    gpu_available = len(gpus) > 0
    return {
        "ffmpeg_available": ffmpeg_bin is not None,
        "ffprobe_available": ffprobe_bin is not None,
        "ffmpeg_version": ffmpeg_version,
        "gpu_available": gpu_available,
        "gpus": gpus,
        "active_compute_device": "cuda" if gpu_available else "mps" if mps_available else "cpu",
        "ai_runtime_available": torch is not None,
        "mps_available": mps_available,
    }


def publish_ai_worker_telemetry(redis_url: str | None, ttl_seconds: int = 45) -> dict | None:
    """Publish AI worker GPU and compute capabilities to Redis for API status aggregation."""
    if not redis_url:
        return None
    import redis

    caps = detect_compute_capabilities()
    payload = {
        "gpu_available": caps["gpu_available"],
        "gpus": caps["gpus"],
        "active_compute_device": caps["active_compute_device"],
        "ai_runtime_available": caps["ai_runtime_available"],
        "updated_at": datetime.now(UTC).isoformat(),
    }
    try:
        client = redis.Redis.from_url(redis_url, socket_connect_timeout=1.0)
        client.set(AI_TELEMETRY_REDIS_KEY, json.dumps(payload), ex=ttl_seconds)
        return payload
    except Exception:
        return None


def read_ai_worker_telemetry(redis_url: str | None) -> dict | None:
    """Read cached AI worker GPU telemetry from Redis, returning None when unavailable."""
    if not redis_url:
        return None
    import redis

    try:
        client = redis.Redis.from_url(redis_url, socket_connect_timeout=1.0)
        raw = client.get(AI_TELEMETRY_REDIS_KEY)
        if not raw:
            return None
        data = json.loads(raw.decode("utf-8") if isinstance(raw, bytes) else str(raw))
        if not isinstance(data, dict):
            return None
        if "gpu_available" not in data or "gpus" not in data:
            return None
        return data
    except Exception:
        return None
