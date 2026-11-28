from dataclasses import dataclass, field
from typing import Any, Protocol


class ModelUnavailableError(RuntimeError):
    """Raised when an AI model or runtime dependency cannot be loaded."""


@dataclass(slots=True)
class WindowPrediction:
    start_ms: int
    end_ms: int
    model_name: str
    scores: dict[str, float]
    energy_rms: float = 0.0
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class DetectionSegmentDraft:
    start_ms: int
    end_ms: int
    label: str
    confidence: float
    model_name: str
    needs_review: bool
    raw_scores: dict[str, float] = field(default_factory=dict)


class SingingModelAdapter(Protocol):
    """Plugin contract for singing/speech/music classification adapters."""

    name: str
    window_ms: int
    step_ms: int

    def predict_pcm(
        self,
        samples_f32: Any,
        offset_ms: int,
        *,
        sample_rate: int = 16000,
        device: str = "cpu",
    ) -> list[WindowPrediction]: ...
