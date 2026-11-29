import array
import logging
import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from app.ai.adapters.ast_audioset import AstAudioSetAdapter
from app.ai.adapters.smad import SmadAdapter
from app.ai.postprocess import fuse_predictions, merge_window_predictions
from app.ai.types import DetectionSegmentDraft, ModelUnavailableError, WindowPrediction
from app.services.media_probe import probe_video_metadata
from app.services.waveform import extract_audio_chunk_pcm

logger = logging.getLogger(__name__)

DEFAULT_CHUNK_SEC = 300  # 5 minutes per streaming chunk


class AnalysisCancelledError(RuntimeError):
    """Raised when an analysis job is cancelled between chunks."""


@dataclass(slots=True)
class AnalysisPipelineResult:
    segments: list[DetectionSegmentDraft]
    model_names: list[str]
    device_used: str
    total_chunks: int
    summary: dict


def resolve_device(preference: str = "auto") -> str:
    """Resolve PyTorch execution device, automatically falling back to CPU."""
    pref = (preference or "auto").lower()
    if pref == "cpu":
        return "cpu"
    try:
        import torch
    except (ImportError, OSError):
        return "cpu"
    if pref in ("auto", "cuda") and torch.cuda.is_available():
        return "cuda"
    if pref in ("auto", "mps"):
        mps = getattr(getattr(torch, "backends", None), "mps", None)
        if mps and mps.is_available():
            return "mps"
    return "cpu"


def _decode_f32_pcm_bytes(raw_bytes: bytes) -> list[float]:
    arr = array.array("f")
    aligned = (len(raw_bytes) // 4) * 4
    arr.frombytes(raw_bytes[:aligned])
    return list(arr)


def _needs_ast_review(win: WindowPrediction) -> bool:
    s_sing = float(win.scores.get("singing_music", 0.0))
    s_speech_noise = float(win.scores.get("speech_noise", 0.0))
    s_speech_bgm = float(win.scores.get("speech_music", 0.0))
    s_none = float(win.scores.get("none", 0.0))
    if win.energy_rms > 0 and win.energy_rms < 0.004:
        return False
    if s_sing >= 0.78 and s_sing > s_speech_bgm + s_speech_noise:
        return False
    # Review speech_music, potential acapella, borderline singing, or low-volume accompaniment.
    if s_speech_bgm >= 0.30:
        return True
    if s_speech_noise >= 0.35:
        return True
    if 0.25 <= s_sing < 0.78:
        return True
    if s_none >= 0.40 and (s_sing + s_speech_bgm >= 0.15 or win.energy_rms >= 0.02):
        return True
    if max(s_sing, s_speech_noise, s_speech_bgm, s_none) < 0.55:
        return True
    return False


def _coalesce_ast_review_ranges(
    windows: list[WindowPrediction], min_step_ms: int = 4000
) -> list[tuple[int, int]]:
    """Coalesce adjacent 2s-stride SMAD review windows into ~4s non-redundant AST slices."""
    candidates = sorted(
        (w for w in windows if _needs_ast_review(w)),
        key=lambda w: (w.start_ms, w.end_ms),
    )
    if not candidates:
        return []

    coalesced: list[tuple[int, int]] = []
    cur_start = int(candidates[0].start_ms)
    cur_end = int(candidates[0].end_ms)
    for win in candidates[1:]:
        w_start = int(win.start_ms)
        w_end = int(win.end_ms)
        if w_start < cur_start + min_step_ms and w_start <= cur_end:
            cur_end = max(cur_end, w_end)
        else:
            coalesced.append((cur_start, cur_end))
            cur_start = w_start
            cur_end = w_end
    coalesced.append((cur_start, cur_end))
    return coalesced


def _window_to_dict(win: WindowPrediction) -> dict:
    return {
        "start_ms": win.start_ms,
        "end_ms": win.end_ms,
        "model_name": win.model_name,
        "scores": win.scores,
        "energy_rms": win.energy_rms,
        "extra": win.extra,
    }


def _window_from_dict(data: dict) -> WindowPrediction:
    return WindowPrediction(
        start_ms=int(data["start_ms"]),
        end_ms=int(data["end_ms"]),
        model_name=str(data["model_name"]),
        scores={str(k): float(v) for k, v in (data.get("scores") or {}).items()},
        energy_rms=float(data.get("energy_rms", 0.0)),
        extra=dict(data.get("extra") or {}),
    )


def plan_chunks(duration_ms: int, chunk_sec: int = DEFAULT_CHUNK_SEC) -> list[tuple[float, float]]:
    """Split video duration into bounded `(start_sec, dur_sec)` chunk intervals."""
    total_sec = max(1.0, duration_ms / 1000.0)
    chunks: list[tuple[float, float]] = []
    cursor = 0.0
    while cursor < total_sec:
        dur = min(float(chunk_sec), total_sec - cursor)
        if dur < 0.5 and chunks:
            break
        chunks.append((cursor, dur))
        cursor += float(chunk_sec)
    return chunks


def run_chunked_analysis(
    video_path: Path,
    *,
    duration_ms: int | None,
    model_profile: str = "smad_plus_ast_selective",
    device_preference: str = "auto",
    model_cache_dir: str | Path = "/models",
    hf_endpoint: str | None = None,
    bundled_models_dir: str | Path | None = None,
    chunk_sec: int = DEFAULT_CHUNK_SEC,
    checkpoint: dict | None = None,
    on_chunk_progress: Callable[[int, int, dict], None] | None = None,
    is_cancelled: Callable[[], bool] | None = None,
    smad_adapter=None,
    ast_adapter=None,
    pcm_extractor=extract_audio_chunk_pcm,
) -> AnalysisPipelineResult:
    """Stream-decode audio in bounded chunks, infer, checkpoint, and fuse timeline."""
    if duration_ms is None or duration_ms <= 0:
        probe = probe_video_metadata(video_path)
        duration_ms = probe.duration_ms or 1000

    chunks = plan_chunks(duration_ms, chunk_sec=chunk_sec)
    total_chunks = len(chunks)
    device_used = resolve_device(device_preference)

    if smad_adapter is None:
        smad_adapter = SmadAdapter(
            model_cache_dir=model_cache_dir, hf_endpoint=hf_endpoint,
            bundled_models_dir=bundled_models_dir,
        )
    use_ast = model_profile in ("smad_plus_ast_selective", "smad_plus_ast_full")
    if use_ast and ast_adapter is None:
        ast_adapter = AstAudioSetAdapter(
            model_cache_dir=model_cache_dir, hf_endpoint=hf_endpoint,
            bundled_models_dir=bundled_models_dir,
        )

    cp = dict(checkpoint or {})
    completed_chunks = int(cp.get("completed_chunks", 0))
    smad_windows: list[WindowPrediction] = [
        _window_from_dict(w) for w in (cp.get("smad_windows") or [])
    ]
    ast_windows: list[WindowPrediction] = [
        _window_from_dict(w) for w in (cp.get("ast_windows") or [])
    ]

    def infer_chunk(samples: list[float], offset_ms: int, device: str):
        smad = smad_adapter.predict_pcm(samples, offset_ms, sample_rate=16000, device=device)
        ast = []
        if use_ast and ast_adapter is not None:
            if model_profile == "smad_plus_ast_full":
                ast = ast_adapter.predict_pcm(samples, offset_ms, sample_rate=16000, device=device)
            else:
                review = _coalesce_ast_review_ranges(smad)
                if review:
                    ast = ast_adapter.predict_pcm(
                        samples,
                        offset_ms,
                        sample_rate=16000,
                        device=device,
                        target_ranges_ms=review,
                    )
        return smad, ast

    for idx in range(completed_chunks, total_chunks):
        if is_cancelled and is_cancelled():
            raise AnalysisCancelledError("Analysis cancelled by user")

        start_sec, dur_sec = chunks[idx]
        offset_ms = int(round(start_sec * 1000))
        try:
            pcm_bytes = pcm_extractor(video_path, start_sec, dur_sec, sample_rate=16000)
        except RuntimeError:
            if is_cancelled and is_cancelled():
                raise AnalysisCancelledError("Analysis cancelled by user") from None
            raise
        samples = _decode_f32_pcm_bytes(pcm_bytes)
        if samples:
            while True:
                try:
                    chunk_smad, chunk_ast = infer_chunk(samples, offset_ms, device_used)
                    break
                except (AnalysisCancelledError, ModelUnavailableError):
                    raise
                except RuntimeError as exc:
                    if device_used != "mps":
                        raise
                    if is_cancelled and is_cancelled():
                        raise AnalysisCancelledError("Analysis cancelled by user") from None
                    logger.warning("第 %d 个分块 MPS 推理失败，切换到 CPU 重试：%s", idx + 1, exc)
                    device_used = "cpu"
            smad_windows.extend(chunk_smad)
            ast_windows.extend(chunk_ast)

        new_cp = {
            "completed_chunks": idx + 1,
            "total_chunks": total_chunks,
            "smad_windows": [_window_to_dict(w) for w in smad_windows],
            "ast_windows": [_window_to_dict(w) for w in ast_windows],
        }
        if on_chunk_progress:
            on_chunk_progress(idx + 1, total_chunks, new_cp)

    fused = fuse_predictions(smad_windows, ast_windows, profile=model_profile)
    drafts = merge_window_predictions(fused)

    model_names = [smad_adapter.name]
    if use_ast and ast_adapter is not None:
        model_names.append(ast_adapter.name)

    singing_drafts = [d for d in drafts if d.label in ("singing", "singing_acapella")]
    singing_ms = sum(d.end_ms - d.start_ms for d in singing_drafts)
    review_count = sum(1 for d in drafts if d.needs_review)

    return AnalysisPipelineResult(
        segments=drafts,
        model_names=model_names,
        device_used=device_used,
        total_chunks=total_chunks,
        summary={
            "total_segments": len(drafts),
            "singing_candidates": len(singing_drafts),
            "singing_duration_ms": singing_ms,
            "needs_review_count": review_count,
            "chunk_count": math.ceil(total_chunks),
        },
    )
