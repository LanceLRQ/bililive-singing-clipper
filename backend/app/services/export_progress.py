"""Live FFmpeg export progress and ETA storage (Redis with local in-memory fallback)."""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Sequence
from typing import Any

from redis import Redis
from redis.exceptions import RedisError

PROGRESS_KEY_PREFIX = "bsc:export_progress:job:"
PROGRESS_TTL_SECONDS = 3600

_LOCK = threading.Lock()
_LOCAL_PROGRESS: dict[int, dict[int, dict[str, Any]]] = {}
_REDIS_CLIENTS: dict[str, Redis] = {}


def _get_redis_client(redis_url: str | None) -> Redis | None:
    if not redis_url:
        return None
    with _LOCK:
        client = _REDIS_CLIENTS.get(redis_url)
        if client is None:
            client = Redis.from_url(
                redis_url,
                decode_responses=True,
                socket_connect_timeout=0.5,
                socket_timeout=0.5,
            )
            _REDIS_CLIENTS[redis_url] = client
        return client


def _job_key(job_id: int) -> str:
    return f"{PROGRESS_KEY_PREFIX}{job_id}"


def _normalize_payload(
    *,
    progress: float,
    eta_seconds: int | None,
    speed: float | None,
    processed_ms: int,
) -> dict[str, Any]:
    clamped = max(0.0, min(1.0, float(progress)))
    clean_eta = int(eta_seconds) if eta_seconds is not None and eta_seconds >= 0 else None
    clean_speed = float(speed) if speed is not None and speed > 0 else None
    return {
        "progress": round(clamped, 4),
        "eta_seconds": clean_eta,
        "speed": round(clean_speed, 3) if clean_speed is not None else None,
        "processed_ms": max(0, int(processed_ms)),
        "updated_at": round(time.time(), 3),
    }


def set_file_progress(
    redis_url: str | None,
    job_id: int,
    file_id: int,
    *,
    progress: float,
    eta_seconds: int | None,
    speed: float | None = None,
    processed_ms: int = 0,
) -> None:
    """Persist throttled progress and ETA for one exporting clip."""
    payload = _normalize_payload(
        progress=progress,
        eta_seconds=eta_seconds,
        speed=speed,
        processed_ms=processed_ms,
    )
    with _LOCK:
        _LOCAL_PROGRESS.setdefault(job_id, {})[file_id] = payload

    client = _get_redis_client(redis_url)
    if client is None:
        return
    try:
        key = _job_key(job_id)
        pipe = client.pipeline()
        pipe.hset(key, str(file_id), json.dumps(payload))
        pipe.expire(key, PROGRESS_TTL_SECONDS)
        pipe.execute()
    except (RedisError, OSError):
        pass


def clear_file_progress(redis_url: str | None, job_id: int, file_id: int) -> None:
    """Remove transient progress entry for a finished clip."""
    with _LOCK:
        job_bucket = _LOCAL_PROGRESS.get(job_id)
        if job_bucket is not None:
            job_bucket.pop(file_id, None)

    client = _get_redis_client(redis_url)
    if client is None:
        return
    try:
        client.hdel(_job_key(job_id), str(file_id))
    except (RedisError, OSError):
        pass


def clear_job_progress(redis_url: str | None, job_id: int) -> None:
    """Remove all transient progress entries for an export job."""
    with _LOCK:
        _LOCAL_PROGRESS.pop(job_id, None)

    client = _get_redis_client(redis_url)
    if client is None:
        return
    try:
        client.delete(_job_key(job_id))
    except (RedisError, OSError):
        pass


def _parse_redis_hash(raw: dict[str, str]) -> dict[int, dict[str, Any]]:
    parsed: dict[int, dict[str, Any]] = {}
    for field_key, raw_json in raw.items():
        try:
            fid = int(field_key)
            data = json.loads(raw_json)
        except (TypeError, ValueError):
            continue
        if isinstance(data, dict):
            parsed[fid] = data
    return parsed


def get_job_progress_map(redis_url: str | None, job_id: int) -> dict[int, dict[str, Any]]:
    """Fetch per-file live progress map for a single export job."""
    return get_jobs_progress_batch(redis_url, [job_id]).get(job_id, {})


def get_jobs_progress_batch(
    redis_url: str | None,
    job_ids: Sequence[int],
) -> dict[int, dict[int, dict[str, Any]]]:
    """Fetch per-file live progress maps for multiple export jobs in one round-trip."""
    unique_ids = [int(jid) for jid in dict.fromkeys(job_ids)]
    if not unique_ids:
        return {}

    client = _get_redis_client(redis_url)
    if client is not None:
        try:
            pipe = client.pipeline()
            for jid in unique_ids:
                pipe.hgetall(_job_key(jid))
            responses = pipe.execute()
            result: dict[int, dict[int, dict[str, Any]]] = {}
            for jid, raw in zip(unique_ids, responses, strict=True):
                result[jid] = _parse_redis_hash(raw or {})
            return result
        except (RedisError, OSError):
            pass

    with _LOCK:
        return {
            jid: {fid: dict(info) for fid, info in _LOCAL_PROGRESS.get(jid, {}).items()}
            for jid in unique_ids
        }


def summarize_files_progress(
    *,
    job_status: str,
    files: Sequence[Any],
    live_map: dict[int, dict[str, Any]],
    seg_durations: dict[int, int],
    total_items: int = 0,
    completed_items: int = 0,
    failed_items: int = 0,
) -> tuple[dict[int, tuple[float, int | None, int | None]], float, int | None]:
    """Compute per-file (progress, eta_seconds, target_duration_ms) and overall job progress/ETA."""
    per_file: dict[int, tuple[float, int | None, int | None]] = {}

    if not files:
        if job_status == "completed":
            return per_file, 1.0, None
        if total_items > 0:
            ratio = (completed_items + failed_items) / total_items
            if job_status in ("queued", "running"):
                ratio = min(0.99, ratio)
            return per_file, round(max(0.0, min(1.0, ratio)), 4), None
        return per_file, 0.0, None

    total_weight = 0.0
    weighted_done = 0.0
    active_eta: float | None = None
    active_speed: float | None = None
    pending_duration_ms = 0

    for ef in files:
        target_ms: int | None = None
        if getattr(ef, "edit_segment_id", None) is not None:
            target_ms = seg_durations.get(ef.edit_segment_id)
        if target_ms is None and getattr(ef, "duration_ms", None):
            target_ms = int(ef.duration_ms)
        if target_ms is not None and target_ms <= 0:
            target_ms = None

        weight = float(max(target_ms or 0, 1000))
        total_weight += weight

        status = ef.status
        live = live_map.get(ef.id)
        if status in ("completed", "skipped"):
            fp = 1.0
            f_eta: int | None = None
        elif status == "failed" or job_status == "cancelled":
            fp = 0.0
            f_eta = None
        elif status == "running" or (job_status == "running" and live is not None):
            if live is not None:
                fp = max(0.0, min(0.99, float(live.get("progress", 0.0))))
                raw_eta = live.get("eta_seconds")
                f_eta = int(raw_eta) if raw_eta is not None and int(raw_eta) >= 0 else None
                raw_speed = live.get("speed")
                if raw_speed is not None and float(raw_speed) > 0:
                    active_speed = float(raw_speed)
                if f_eta is not None:
                    active_eta = float(f_eta)
            else:
                fp = 0.0
                f_eta = None
        else:
            fp = 0.0
            f_eta = None
            if status in ("queued", "pending"):
                pending_duration_ms += int(target_ms or 0)

        weighted_done += weight * fp
        per_file[ef.id] = (round(fp, 4), f_eta, target_ms)

    if job_status == "completed":
        job_progress = 1.0
    elif total_weight > 0:
        job_progress = weighted_done / total_weight
        if job_status in ("queued", "running"):
            job_progress = min(0.99, job_progress)
        job_progress = round(max(0.0, min(1.0, job_progress)), 4)
    else:
        job_progress = 0.0

    job_eta: int | None = None
    if job_status == "running" and active_eta is not None:
        pending_eta = 0.0
        if pending_duration_ms > 0:
            if active_speed is not None and active_speed > 0:
                pending_eta = (pending_duration_ms / 1000.0) / active_speed
            else:
                pending_eta = pending_duration_ms / 1000.0
        job_eta = max(0, int(round(active_eta + pending_eta)))

    return per_file, job_progress, job_eta
