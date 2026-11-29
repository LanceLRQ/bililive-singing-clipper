import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from app.ai.types import DetectionSegmentDraft, WindowPrediction
from app.db.models import SegmentLabel

SILENCE_LABEL = "_silence"


@dataclass(slots=True)
class FusedWindow:
    start_ms: int
    end_ms: int
    label: str
    confidence: float
    model_name: str
    needs_review: bool
    raw_scores: dict[str, float]


def _find_matching_aux(
    window: WindowPrediction, aux_windows: list[WindowPrediction]
) -> WindowPrediction | None:
    if not aux_windows:
        return None
    center = (window.start_ms + window.end_ms) / 2.0
    best: WindowPrediction | None = None
    best_overlap = -1.0
    for aux in aux_windows:
        overlap = min(window.end_ms, aux.end_ms) - max(window.start_ms, aux.start_ms)
        if overlap > best_overlap:
            best_overlap = overlap
            best = aux
        elif aux.start_ms <= center <= aux.end_ms and best is None:
            best = aux
    if best is not None and best_overlap > 0:
        return best
    return None


def fuse_predictions(
    smad_windows: list[WindowPrediction],
    ast_windows: list[WindowPrediction] | None = None,
    *,
    profile: str = "smad_plus_ast_selective",
) -> list[FusedWindow]:
    """Fuse SMAD (and optional AST) window probabilities with strict acapella honesty."""
    aux_list = ast_windows or []
    fused: list[FusedWindow] = []

    for win in smad_windows:
        s_sing = float(win.scores.get("singing_music", 0.0))
        s_speech_bgm = float(win.scores.get("speech_music", 0.0))
        s_speech = float(win.scores.get("speech_noise", 0.0))
        s_none = float(win.scores.get("none", 0.0))
        total_speech = s_speech_bgm + s_speech
        model_label = win.model_name

        # Silence floor: skip inactive silence rather than mislabeling as music/singing.
        if win.energy_rms > 0 and win.energy_rms < 0.002 and s_none >= 0.5:
            fused.append(
                FusedWindow(
                    start_ms=win.start_ms,
                    end_ms=win.end_ms,
                    label=SILENCE_LABEL,
                    confidence=s_none,
                    model_name=model_label,
                    needs_review=False,
                    raw_scores=dict(win.scores),
                )
            )
            continue

        aux = _find_matching_aux(win, aux_list) if profile != "smad_only" else None
        raw = {f"smad_{k}": round(float(v), 4) for k, v in win.scores.items()}
        if aux is not None:
            raw.update({f"ast_{k}": round(float(v), 4) for k, v in aux.scores.items()})
            model_label = f"{win.model_name}+{aux.model_name}"

        # Case 1: SMAD sees strong singing over music.
        if s_sing >= 0.55 and s_sing > total_speech:
            if aux is not None:
                ast_sing = float(aux.scores.get("singing", 0.0))
                ast_speech = float(aux.scores.get("speech", 0.0))
                if ast_speech >= 0.62 and ast_sing < 0.15 and s_sing < 0.78:
                    fused.append(
                        FusedWindow(
                            start_ms=win.start_ms,
                            end_ms=win.end_ms,
                            label=SegmentLabel.SPEECH.value,
                            confidence=round(max(s_sing, ast_speech), 4),
                            model_name=model_label,
                            needs_review=True,
                            raw_scores=raw,
                        )
                    )
                    continue
                if ast_speech > 0.65 and ast_sing < 0.25:
                    fused.append(
                        FusedWindow(
                            start_ms=win.start_ms,
                            end_ms=win.end_ms,
                            label=SegmentLabel.UNKNOWN.value,
                            confidence=round(max(s_sing, ast_speech), 4),
                            model_name=model_label,
                            needs_review=True,
                            raw_scores=raw,
                        )
                    )
                    continue
            needs_review = s_sing < 0.72
            fused.append(
                FusedWindow(
                    start_ms=win.start_ms,
                    end_ms=win.end_ms,
                    label=SegmentLabel.SINGING.value,
                    confidence=round(s_sing, 4),
                    model_name=model_label,
                    needs_review=needs_review,
                    raw_scores=raw,
                )
            )
            continue

        # Case 2: Auxiliary AST evidence for acapella, accompanied singing rescue, speech, and BGM.
        if aux is not None:
            ast_sing = float(aux.scores.get("singing", 0.0))
            ast_aca = float(aux.scores.get("acapella_humming", 0.0))
            ast_speech = float(aux.scores.get("speech", 0.0))
            ast_music = float(aux.scores.get("music", 0.0))
            vocal_melody = max(ast_sing, ast_aca)

            if (
                (ast_aca >= 0.30 or ast_sing >= 0.45)
                and ast_music < 0.38
                and vocal_melody >= ast_speech * 0.90
            ) or (
                (ast_aca >= 0.20 or ast_sing >= 0.22)
                and ast_music < 0.35
                and (vocal_melody >= ast_speech * 0.60 or ast_speech < 0.30)
            ):
                conf = round(min(0.99, max(vocal_melody, (vocal_melody + s_sing) / 1.5)), 4)
                fused.append(
                    FusedWindow(
                        start_ms=win.start_ms,
                        end_ms=win.end_ms,
                        label=SegmentLabel.SINGING_ACAPELLA.value,
                        confidence=conf,
                        model_name=model_label,
                        needs_review=conf < 0.60,
                        raw_scores=raw,
                    )
                )
                continue

            if (
                ast_music >= 0.48
                and ast_speech <= 0.18
                and s_speech < 0.30
                and (s_sing + s_speech_bgm >= 0.25 or ast_sing >= 0.04)
            ):
                conf = round(min(0.95, max(s_sing, ast_music * (1.0 - ast_speech), ast_sing)), 4)
                fused.append(
                    FusedWindow(
                        start_ms=win.start_ms,
                        end_ms=win.end_ms,
                        label=SegmentLabel.SINGING.value,
                        confidence=conf,
                        model_name=model_label,
                        needs_review=conf < 0.65,
                        raw_scores=raw,
                    )
                )
                continue

            if ast_sing >= 0.35 and ast_music >= 0.35 and ast_sing > ast_speech * 1.1:
                conf = round(max(ast_sing, (ast_sing + s_sing) / 2.0), 4)
                fused.append(
                    FusedWindow(
                        start_ms=win.start_ms,
                        end_ms=win.end_ms,
                        label=SegmentLabel.SINGING.value,
                        confidence=conf,
                        model_name=model_label,
                        needs_review=conf < 0.65,
                        raw_scores=raw,
                    )
                )
                continue

            if ast_music >= 0.48 and ast_speech <= 0.18 and s_speech < 0.30:
                fused.append(
                    FusedWindow(
                        start_ms=win.start_ms,
                        end_ms=win.end_ms,
                        label=SegmentLabel.INSTRUMENTAL.value,
                        confidence=round(ast_music, 4),
                        model_name=model_label,
                        needs_review=False,
                        raw_scores=raw,
                    )
                )
                continue

            if ast_speech >= 0.48:
                fused.append(
                    FusedWindow(
                        start_ms=win.start_ms,
                        end_ms=win.end_ms,
                        label=SegmentLabel.SPEECH.value,
                        confidence=round(max(ast_speech, total_speech), 4),
                        model_name=model_label,
                        needs_review=False,
                        raw_scores=raw,
                    )
                )
                continue

            if (
                ast_music >= 0.45
                and 0.18 < ast_speech < 0.48
                and s_speech < 0.35
                and s_speech_bgm >= 0.35
            ):
                fused.append(
                    FusedWindow(
                        start_ms=win.start_ms,
                        end_ms=win.end_ms,
                        label=SegmentLabel.UNKNOWN.value,
                        confidence=round(max(ast_music, s_speech_bgm), 4),
                        model_name=model_label,
                        needs_review=True,
                        raw_scores=raw,
                    )
                )
                continue

        # Case 3: Speech (including speech over BGM).
        if total_speech >= 0.50 and total_speech >= s_sing and total_speech >= s_none:
            fused.append(
                FusedWindow(
                    start_ms=win.start_ms,
                    end_ms=win.end_ms,
                    label=SegmentLabel.SPEECH.value,
                    confidence=round(max(s_speech_bgm, s_speech, min(1.0, total_speech)), 4),
                    model_name=model_label,
                    needs_review=False,
                    raw_scores=raw,
                )
            )
            continue

        # Case 4: Pure instrumental / background music without vocals.
        if s_none >= 0.55 and (win.energy_rms == 0 or win.energy_rms >= 0.002):
            fused.append(
                FusedWindow(
                    start_ms=win.start_ms,
                    end_ms=win.end_ms,
                    label=SegmentLabel.INSTRUMENTAL.value,
                    confidence=round(s_none, 4),
                    model_name=model_label,
                    needs_review=False,
                    raw_scores=raw,
                )
            )
            continue

        # Case 5: Ambiguous window -> honest unknown + needs_review (never fake acapella).
        top_conf = max(s_sing, s_speech_bgm, s_speech, s_none)
        fused.append(
            FusedWindow(
                start_ms=win.start_ms,
                end_ms=win.end_ms,
                label=SegmentLabel.UNKNOWN.value,
                confidence=round(top_conf, 4),
                model_name=model_label,
                needs_review=True,
                raw_scores=raw,
            )
        )

    return fused


def _merge_score_maps(
    sums: dict[str, float],
    counts: dict[str, int],
    extra_sums: dict[str, float],
    extra_counts: dict[str, int],
) -> None:
    for key, total in extra_sums.items():
        sums[key] = sums.get(key, 0.0) + float(total)
        counts[key] = counts.get(key, 0) + int(extra_counts.get(key, 1))


def _resolve_singing_label(singing_ms: int, acapella_ms: int, fallback: str) -> str:
    if singing_ms == 0 and acapella_ms == 0:
        return fallback
    return (
        SegmentLabel.SINGING_ACAPELLA.value
        if acapella_ms > singing_ms
        else SegmentLabel.SINGING.value
    )


def merge_window_predictions(
    fused_windows: list[FusedWindow],
    *,
    max_gap_bridge_ms: int = 8000,
    min_singing_ms: int = 8000,
) -> list[DetectionSegmentDraft]:
    """Merge contiguous windows, bridge brief pauses mid-song, and filter short blips."""
    if not fused_windows:
        return []

    ordered = sorted(fused_windows, key=lambda w: (w.start_ms, w.end_ms))

    # First collapse identical adjacent labels into non-overlapping spans.
    spans: list[dict] = []
    for win in ordered:
        if win.label == SILENCE_LABEL:
            continue
        if not spans:
            dur = max(0, win.end_ms - win.start_ms)
            spans.append(
                {
                    "start_ms": win.start_ms,
                    "end_ms": win.end_ms,
                    "label": win.label,
                    "confidences": [win.confidence],
                    "models": {win.model_name},
                    "needs_review": win.needs_review,
                    "score_sums": {k: float(v) for k, v in win.raw_scores.items()},
                    "score_counts": {k: 1 for k in win.raw_scores},
                    "singing_ms": dur if win.label == SegmentLabel.SINGING.value else 0,
                    "acapella_ms": dur if win.label == SegmentLabel.SINGING_ACAPELLA.value else 0,
                }
            )
            continue

        prev = spans[-1]
        if prev["label"] == win.label and win.start_ms <= prev["end_ms"] + 2500:
            added_dur = max(0, max(prev["end_ms"], win.end_ms) - prev["end_ms"])
            prev["end_ms"] = max(prev["end_ms"], win.end_ms)
            prev["confidences"].append(win.confidence)
            prev["models"].add(win.model_name)
            prev["needs_review"] = prev["needs_review"] or win.needs_review
            _merge_score_maps(
                prev["score_sums"],
                prev["score_counts"],
                win.raw_scores,
                {k: 1 for k in win.raw_scores},
            )
            if win.label == SegmentLabel.SINGING.value:
                prev["singing_ms"] += added_dur
            elif win.label == SegmentLabel.SINGING_ACAPELLA.value:
                prev["acapella_ms"] += added_dur
        else:
            start_ms = max(win.start_ms, prev["end_ms"])
            end_ms = max(start_ms, win.end_ms)
            if end_ms > start_ms:
                dur = end_ms - start_ms
                spans.append(
                    {
                        "start_ms": start_ms,
                        "end_ms": end_ms,
                        "label": win.label,
                        "confidences": [win.confidence],
                        "models": {win.model_name},
                        "needs_review": win.needs_review,
                        "score_sums": {k: float(v) for k, v in win.raw_scores.items()},
                        "score_counts": {k: 1 for k in win.raw_scores},
                        "singing_ms": dur if win.label == SegmentLabel.SINGING.value else 0,
                        "acapella_ms": (
                            dur if win.label == SegmentLabel.SINGING_ACAPELLA.value else 0
                        ),
                    }
                )

    # Second pass: bridge short pauses / instrumental breaks inside a song.
    singing_labels = {SegmentLabel.SINGING.value, SegmentLabel.SINGING_ACAPELLA.value}
    bridgeable_labels = {
        SegmentLabel.INSTRUMENTAL.value,
        SegmentLabel.UNKNOWN.value,
    }

    bridged: list[dict] = []
    idx = 0
    while idx < len(spans):
        cur = spans[idx]
        if (
            cur["label"] in singing_labels
            and idx + 2 < len(spans)
            and spans[idx + 1]["label"] in bridgeable_labels
            and spans[idx + 2]["label"] in singing_labels
            and (spans[idx + 1]["end_ms"] - spans[idx + 1]["start_ms"]) <= max_gap_bridge_ms
        ):
            nxt_song = spans[idx + 2]
            cur["end_ms"] = nxt_song["end_ms"]
            cur["confidences"].extend(nxt_song["confidences"])
            cur["models"].update(nxt_song["models"])
            cur["needs_review"] = cur["needs_review"] or nxt_song["needs_review"]
            _merge_score_maps(
                cur["score_sums"],
                cur["score_counts"],
                nxt_song["score_sums"],
                nxt_song["score_counts"],
            )
            cur["singing_ms"] += nxt_song["singing_ms"]
            cur["acapella_ms"] += nxt_song["acapella_ms"]
            cur["label"] = _resolve_singing_label(
                cur["singing_ms"], cur["acapella_ms"], cur["label"]
            )
            spans[idx + 2] = cur
            idx += 2
            continue

        # Also bridge short silence gaps or separated singing/acapella spans.
        if (
            cur["label"] in singing_labels
            and idx + 1 < len(spans)
            and spans[idx + 1]["label"] in singing_labels
            and (
                spans[idx + 1]["label"] == cur["label"]
                or spans[idx + 1]["start_ms"] > cur["end_ms"]
            )
            and (spans[idx + 1]["start_ms"] - cur["end_ms"]) <= max_gap_bridge_ms
        ):
            nxt_song = spans[idx + 1]
            cur["end_ms"] = nxt_song["end_ms"]
            cur["confidences"].extend(nxt_song["confidences"])
            cur["models"].update(nxt_song["models"])
            cur["needs_review"] = cur["needs_review"] or nxt_song["needs_review"]
            _merge_score_maps(
                cur["score_sums"],
                cur["score_counts"],
                nxt_song["score_sums"],
                nxt_song["score_counts"],
            )
            cur["singing_ms"] += nxt_song["singing_ms"]
            cur["acapella_ms"] += nxt_song["acapella_ms"]
            cur["label"] = _resolve_singing_label(
                cur["singing_ms"], cur["acapella_ms"], cur["label"]
            )
            spans[idx + 1] = cur
            idx += 1
            continue

        bridged.append(cur)
        idx += 1

    drafts: list[DetectionSegmentDraft] = []
    for sp in bridged:
        dur_ms = sp["end_ms"] - sp["start_ms"]
        label = sp["label"]
        needs_review = bool(sp["needs_review"])

        if label in singing_labels and dur_ms < min_singing_ms:
            if dur_ms < 4000:
                label = SegmentLabel.UNKNOWN.value
            needs_review = True

        avg_conf = sum(sp["confidences"]) / max(1, len(sp["confidences"]))
        avg_scores = {
            k: round(sp["score_sums"][k] / max(1, sp["score_counts"][k]), 4)
            for k in sp["score_sums"]
        }
        model_str = "+".join(sorted(sp["models"]))
        drafts.append(
            DetectionSegmentDraft(
                start_ms=int(sp["start_ms"]),
                end_ms=int(sp["end_ms"]),
                label=label,
                confidence=round(float(avg_conf), 4),
                model_name=model_str[:128],
                needs_review=needs_review,
                raw_scores=avg_scores,
            )
        )

    return drafts


@dataclass(frozen=True, slots=True)
class _AnchorSpan:
    start_ms: int
    end_ms: int
    label: str
    detection_id: int | None


@dataclass(slots=True)
class DenseSingingCluster:
    start_ms: int
    end_ms: int
    label: str
    singing_duration_ms: int
    segment_count: int
    density: float
    anchor_detection_id: int | None = None


def _gap_speech_stats(
    ordered: Sequence[Any], gap_start: int, gap_end: int
) -> tuple[int, int]:
    """Return `(total_speech_ms, max_single_speech_ms)` overlapping `[gap_start, gap_end]`."""
    gap_speech_ms = 0
    max_speech_ms = 0
    for d in ordered:
        d_start = int(d.start_ms)
        d_end = int(d.end_ms)
        if d_end <= gap_start:
            continue
        if d_start >= gap_end:
            break
        if d.label == SegmentLabel.SPEECH.value:
            overlap = min(d_end, gap_end) - max(d_start, gap_start)
            if overlap > 0:
                gap_speech_ms += overlap
                if overlap > max_speech_ms:
                    max_speech_ms = overlap
    return gap_speech_ms, max_speech_ms


def _split_overlong_cluster(
    cl: list[_AnchorSpan],
    ordered: Sequence[Any],
    min_ms: int,
    max_ms: int,
) -> list[list[_AnchorSpan]]:
    """Split a cluster exceeding `max_ms` along natural breaks, keeping segments in [min, max]."""
    start_ms = cl[0].start_ms
    end_ms = cl[-1].end_ms
    span_ms = end_ms - start_ms
    if span_ms <= max_ms:
        return [cl]

    if len(cl) == 1:
        n = math.ceil(span_ms / max_ms)
        chunk = span_ms // n
        item = cl[0]
        if chunk < min_ms:
            return [
                [
                    _AnchorSpan(
                        start_ms=item.start_ms,
                        end_ms=item.start_ms + max_ms,
                        label=item.label,
                        detection_id=item.detection_id,
                    )
                ]
            ]
        out: list[list[_AnchorSpan]] = []
        for idx in range(n):
            cs = item.start_ms + idx * chunk
            ce = item.end_ms if idx == n - 1 else item.start_ms + (idx + 1) * chunk
            out.append(
                [
                    _AnchorSpan(
                        start_ms=cs,
                        end_ms=ce,
                        label=item.label,
                        detection_id=item.detection_id,
                    )
                ]
            )
        return out

    tier1: list[tuple[tuple[int, int], int]] = []
    tier2: list[tuple[tuple[int, int], int]] = []
    tier3: list[tuple[tuple[int, int], int]] = []
    for i in range(1, len(cl)):
        left_span = cl[i - 1].end_ms - start_ms
        right_span = end_ms - cl[i].start_ms
        gap_ms = max(0, cl[i].start_ms - cl[i - 1].end_ms)
        sp_ms, _ = _gap_speech_stats(ordered, cl[i - 1].end_ms, cl[i].start_ms)
        score = (sp_ms * 2 + gap_ms, -abs(left_span - right_span))
        if min_ms <= left_span <= max_ms and right_span >= min_ms:
            tier1.append((score, i))
        elif min_ms <= left_span <= max_ms:
            tier2.append((score, i))
        elif left_span <= max_ms:
            tier3.append((score, i))

    for candidates in (tier1, tier2, tier3):
        if candidates:
            _, split_i = max(candidates)
            return [cl[:split_i]] + _split_overlong_cluster(
                cl[split_i:], ordered, min_ms, max_ms
            )

    return _split_overlong_cluster([cl[0]], ordered, min_ms, max_ms) + _split_overlong_cluster(
        cl[1:], ordered, min_ms, max_ms
    )


def _has_speech_overlap(ordered: Sequence[Any], start_ms: int, end_ms: int) -> bool:
    """Return True if any SPEECH segment overlaps `[start_ms, end_ms]`."""
    if end_ms <= start_ms:
        return False
    for d in ordered:
        d_start = int(d.start_ms)
        d_end = int(d.end_ms)
        if d_end <= start_ms:
            continue
        if d_start >= end_ms:
            break
        if (
            d.label == SegmentLabel.SPEECH.value
            and min(d_end, end_ms) > max(d_start, start_ms)
        ):
            return True
    return False


def _expand_cluster_instrumentals(
    clusters: list[DenseSingingCluster],
    ordered: Sequence[Any],
    *,
    safe_max_ms: int,
    max_intro_expand_ms: int,
    max_outro_expand_ms: int,
) -> None:
    """Extend validated cluster bounds into contiguous adjacent instrumental intro/outro spans."""
    if max_intro_expand_ms <= 0 and max_outro_expand_ms <= 0:
        return

    for idx, cluster in enumerate(clusters):
        prev_end = clusters[idx - 1].end_ms if idx > 0 else 0
        next_start = clusters[idx + 1].start_ms if idx + 1 < len(clusters) else None

        orig_start = cluster.start_ms
        orig_end = cluster.end_ms
        new_start = orig_start
        new_end = orig_end

        if max_intro_expand_ms > 0:
            min_allowed = max(prev_end, orig_start - max_intro_expand_ms, orig_end - safe_max_ms)
            cursor = orig_start
            for d in reversed(ordered):
                d_start = int(d.start_ms)
                d_end = int(d.end_ms)
                if d_start >= cursor:
                    continue
                if d_end <= min_allowed:
                    break
                if cursor - d_end > 2000 or d.label != SegmentLabel.INSTRUMENTAL.value:
                    break
                cand_start = max(min_allowed, d_start)
                if cand_start < new_start and not _has_speech_overlap(
                    ordered, cand_start, orig_start
                ):
                    new_start = cand_start
                    cursor = cand_start
                    if cursor <= min_allowed:
                        break
                else:
                    break

        if max_outro_expand_ms > 0:
            max_allowed = min(orig_end + max_outro_expand_ms, new_start + safe_max_ms)
            if next_start is not None:
                max_allowed = min(max_allowed, next_start)
            cursor = orig_end
            for d in ordered:
                d_start = int(d.start_ms)
                d_end = int(d.end_ms)
                if d_end <= cursor:
                    continue
                if d_start >= max_allowed:
                    break
                if d_start - cursor > 2000 or d.label != SegmentLabel.INSTRUMENTAL.value:
                    break
                cand_end = min(max_allowed, d_end)
                if cand_end > new_end and not _has_speech_overlap(ordered, orig_end, cand_end):
                    new_end = cand_end
                    cursor = cand_end
                    if cursor >= max_allowed:
                        break
                else:
                    break

        if new_start != orig_start or new_end != orig_end:
            cluster.start_ms = new_start
            cluster.end_ms = new_end
            cluster.density = round(
                cluster.singing_duration_ms / max(1, new_end - new_start), 4
            )


def build_dense_singing_clusters(
    detections: Sequence[Any],
    *,
    max_gap_ms: int = 45_000,
    max_gap_speech_ms: int = 20_000,
    max_single_speech_ms: int = 18_000,
    min_cluster_span_ms: int = 90_000,
    max_cluster_span_ms: int = 360_000,
    min_singing_ms: int | None = None,
    min_density: float = 0.35,
    max_intro_expand_ms: int = 16_000,
    max_outro_expand_ms: int = 10_000,
) -> list[DenseSingingCluster]:
    """Cluster dense singing detections into bounded `[min, max]` clip regions.

    Bridges short instrumental breaks / intermittent speech misclassifications inside a song,
    splits across sustained talk gaps or along natural breaks when exceeding `max_cluster_span_ms`,
    drops brief segments below `min_cluster_span_ms`, and extends into adjacent instrumental
    intro/outro spans without crossing speech.
    """
    safe_min_ms = max(1_000, int(min_cluster_span_ms))
    safe_max_ms = max(safe_min_ms, int(max_cluster_span_ms))
    effective_min_singing_ms = (
        max(10_000, int(safe_min_ms * min_density))
        if min_singing_ms is None
        else min(int(min_singing_ms), safe_min_ms)
    )

    singing_labels = {SegmentLabel.SINGING.value, SegmentLabel.SINGING_ACAPELLA.value}
    ordered = sorted(detections, key=lambda d: (int(d.start_ms), int(d.end_ms)))
    singing = [
        _AnchorSpan(
            start_ms=int(d.start_ms),
            end_ms=int(d.end_ms),
            label=str(d.label),
            detection_id=getattr(d, "id", None),
        )
        for d in ordered
        if d.label in singing_labels and int(d.end_ms) > int(d.start_ms)
    ]
    if not singing:
        return []

    clusters: list[list[_AnchorSpan]] = [[singing[0]]]
    for cur in singing[1:]:
        prev = clusters[-1][-1]
        gap_start = prev.end_ms
        gap_end = cur.start_ms
        gap_ms = max(0, gap_end - gap_start)
        if gap_ms > max_gap_ms:
            clusters.append([cur])
            continue

        gap_speech_ms, max_speech_ms = _gap_speech_stats(ordered, gap_start, gap_end)
        if gap_speech_ms <= max_gap_speech_ms and max_speech_ms <= max_single_speech_ms:
            clusters[-1].append(cur)
        else:
            clusters.append([cur])

    result: list[DenseSingingCluster] = []
    for cl in clusters:
        for sub in _split_overlong_cluster(cl, ordered, safe_min_ms, safe_max_ms):
            start_ms = sub[0].start_ms
            end_ms = sub[-1].end_ms
            span_ms = end_ms - start_ms
            singing_ms = sum(d.end_ms - d.start_ms for d in sub)
            density = singing_ms / max(1, span_ms)
            if (
                safe_min_ms <= span_ms <= safe_max_ms
                and singing_ms >= effective_min_singing_ms
                and density >= min_density
            ):
                aca_ms = sum(
                    d.end_ms - d.start_ms
                    for d in sub
                    if d.label == SegmentLabel.SINGING_ACAPELLA.value
                )
                label = (
                    SegmentLabel.SINGING_ACAPELLA.value
                    if aca_ms > singing_ms / 2
                    else SegmentLabel.SINGING.value
                )
                result.append(
                    DenseSingingCluster(
                        start_ms=start_ms,
                        end_ms=end_ms,
                        label=label,
                        singing_duration_ms=singing_ms,
                        segment_count=len(sub),
                        density=round(density, 4),
                        anchor_detection_id=sub[0].detection_id,
                    )
                )

    _expand_cluster_instrumentals(
        result,
        ordered,
        safe_max_ms=safe_max_ms,
        max_intro_expand_ms=max_intro_expand_ms,
        max_outro_expand_ms=max_outro_expand_ms,
    )
    return result

