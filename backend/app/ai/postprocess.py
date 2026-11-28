from dataclasses import dataclass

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

        # Case 2: Auxiliary AST evidence for acapella / humming without strong accompaniment.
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

            if ast_sing >= 0.50 and ast_music >= 0.40 and ast_sing > ast_speech * 1.1:
                fused.append(
                    FusedWindow(
                        start_ms=win.start_ms,
                        end_ms=win.end_ms,
                        label=SegmentLabel.SINGING.value,
                        confidence=round((ast_sing + s_sing) / 2.0, 4),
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
            spans.append(
                {
                    "start_ms": win.start_ms,
                    "end_ms": win.end_ms,
                    "label": win.label,
                    "confidences": [win.confidence],
                    "models": {win.model_name},
                    "needs_review": win.needs_review,
                    "raw_scores": dict(win.raw_scores),
                }
            )
            continue

        prev = spans[-1]
        if prev["label"] == win.label and win.start_ms <= prev["end_ms"] + 2500:
            prev["end_ms"] = max(prev["end_ms"], win.end_ms)
            prev["confidences"].append(win.confidence)
            prev["models"].add(win.model_name)
            prev["needs_review"] = prev["needs_review"] or win.needs_review
        else:
            start_ms = max(win.start_ms, prev["end_ms"])
            end_ms = max(start_ms, win.end_ms)
            if end_ms > start_ms:
                spans.append(
                    {
                        "start_ms": start_ms,
                        "end_ms": end_ms,
                        "label": win.label,
                        "confidences": [win.confidence],
                        "models": {win.model_name},
                        "needs_review": win.needs_review,
                        "raw_scores": dict(win.raw_scores),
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
            and spans[idx + 2]["label"] == cur["label"]
            and (spans[idx + 1]["end_ms"] - spans[idx + 1]["start_ms"]) <= max_gap_bridge_ms
        ):
            nxt_song = spans[idx + 2]
            cur["end_ms"] = nxt_song["end_ms"]
            cur["confidences"].extend(nxt_song["confidences"])
            cur["models"].update(nxt_song["models"])
            cur["needs_review"] = cur["needs_review"] or nxt_song["needs_review"]
            spans[idx + 2] = cur
            idx += 2
            continue

        # Also bridge direct short silence gap between same singing label.
        if (
            cur["label"] in singing_labels
            and idx + 1 < len(spans)
            and spans[idx + 1]["label"] == cur["label"]
            and (spans[idx + 1]["start_ms"] - cur["end_ms"]) <= max_gap_bridge_ms
        ):
            nxt_song = spans[idx + 1]
            cur["end_ms"] = nxt_song["end_ms"]
            cur["confidences"].extend(nxt_song["confidences"])
            cur["models"].update(nxt_song["models"])
            cur["needs_review"] = cur["needs_review"] or nxt_song["needs_review"]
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
        model_str = "+".join(sorted(sp["models"]))
        drafts.append(
            DetectionSegmentDraft(
                start_ms=int(sp["start_ms"]),
                end_ms=int(sp["end_ms"]),
                label=label,
                confidence=round(float(avg_conf), 4),
                model_name=model_str[:128],
                needs_review=needs_review,
                raw_scores=sp["raw_scores"],
            )
        )

    return drafts
