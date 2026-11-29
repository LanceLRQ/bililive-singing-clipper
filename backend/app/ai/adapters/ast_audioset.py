import math
from pathlib import Path
from typing import Any

from app.ai.adapters import load_audio_model
from app.ai.types import ModelUnavailableError, WindowPrediction
from app.services.model_manager import MODEL_SPECS

AST_MODEL_ID = MODEL_SPECS["ast"].repo_id

SINGING_LABELS = frozenset(
    {
        "Singing",
        "Choir",
        "Male singing",
        "Female singing",
        "Child singing",
        "Synthetic singing",
        "Chant",
        "Yodeling",
        "Rapping",
    }
)
ACAPELLA_HUMMING_LABELS = frozenset({"A capella", "Humming", "Chant"})
SPEECH_LABELS = frozenset(
    {
        "Speech",
        "Male speech, man speaking",
        "Female speech, woman speaking",
        "Child speech, kid speaking",
        "Conversation",
        "Narration, monologue",
        "Speech synthesizer",
        "Babbling",
    }
)
MUSIC_LABELS = frozenset(
    {
        "Music",
        "Musical instrument",
        "Pop music",
        "Rock music",
        "Electronic music",
        "Background music",
        "Instrumental music",
        "Piano",
        "Guitar",
        "Drum",
        "Acoustic guitar",
    }
)


class AstAudioSetAdapter:
    """Auxiliary AudioSet AST adapter for acapella, humming, and cross-verification."""

    name = AST_MODEL_ID
    window_ms = 6000
    step_ms = 4000
    sample_rate = 16000

    def __init__(
        self,
        *,
        model_id: str = AST_MODEL_ID,
        model_cache_dir: str | Path = "/models",
        hf_endpoint: str | None = None,
        bundled_models_dir: str | Path | None = None,
        batch_size: int = 4,
    ) -> None:
        self.model_id = model_id
        self.model_cache_dir = Path(model_cache_dir)
        self.hf_endpoint = hf_endpoint
        self.bundled_models_dir = bundled_models_dir
        self.batch_size = batch_size
        self._feature_extractor: Any = None
        self._model: Any = None
        self._loaded_device: str | None = None

    def _ensure_loaded(self, device: str) -> tuple[Any, Any, Any, Any]:
        try:
            import numpy as np
            import torch

            dtype = torch.float16 if device.startswith("cuda") else torch.float32
            if self._feature_extractor is None or self._model is None:
                def load(source, **options):
                    from transformers import ASTFeatureExtractor, ASTForAudioClassification

                    extractor = ASTFeatureExtractor.from_pretrained(
                        source, **options,
                    )
                    model = ASTForAudioClassification.from_pretrained(
                        source, torch_dtype=dtype, **options,
                    )
                    return extractor, model.eval()

                self._feature_extractor, self._model = load_audio_model(
                    self.model_id, self.model_cache_dir, self.bundled_models_dir,
                    self.hf_endpoint, load,
                )
        except ImportError as exc:
            raise ModelUnavailableError(
                "PyTorch / Transformers AST runtime is not installed in this environment"
            ) from exc

        if self._loaded_device != device:
            self._model = self._model.to(device=device, dtype=dtype)
            self._loaded_device = device

        return np, torch, self._feature_extractor, self._model

    def predict_pcm(
        self,
        samples_f32: Any,
        offset_ms: int,
        *,
        sample_rate: int = 16000,
        device: str = "cpu",
        target_ranges_ms: list[tuple[int, int]] | None = None,
    ) -> list[WindowPrediction]:
        np, torch, feature_extractor, model = self._ensure_loaded(device)
        arr = np.asarray(samples_f32, dtype=np.float32)
        total_samples = int(arr.shape[0])
        if total_samples == 0:
            return []

        win_samples = int(self.window_ms * sample_rate / 1000)
        step_samples = int(self.step_ms * sample_rate / 1000)
        total_ms = int(round((total_samples / sample_rate) * 1000))

        selected_windows: list[tuple[int, int, Any, float]] = []
        if target_ranges_ms:
            for r_start_ms, r_end_ms in target_ranges_ms:
                center_ms = (r_start_ms + r_end_ms) // 2 - offset_ms
                center_sample = int(center_ms * sample_rate / 1000)
                start = max(
                    0, min(max(0, total_samples - win_samples), center_sample - win_samples // 2)
                )
                end = min(total_samples, start + win_samples)
                seg = arr[start:end]
                rms = float(math.sqrt(float(np.mean(np.square(seg))))) if seg.size > 0 else 0.0
                if rms < 0.002:
                    continue
                if seg.shape[0] < win_samples:
                    seg = np.pad(seg, (0, win_samples - seg.shape[0]), mode="constant")
                selected_windows.append((r_start_ms, r_end_ms, seg, rms))
        else:
            for start in range(0, max(1, total_samples - win_samples // 2), step_samples):
                end = min(total_samples, start + win_samples)
                seg = arr[start:end]
                rms = float(math.sqrt(float(np.mean(np.square(seg))))) if seg.size > 0 else 0.0
                if rms < 0.002:
                    continue
                if seg.shape[0] < win_samples:
                    seg = np.pad(seg, (0, win_samples - seg.shape[0]), mode="constant")
                w_start_ms = offset_ms + int(round((start / sample_rate) * 1000))
                w_end_ms = offset_ms + min(total_ms, int(round((end / sample_rate) * 1000)))
                selected_windows.append((w_start_ms, w_end_ms, seg, rms))

        if not selected_windows:
            return []

        id2label = getattr(model.config, "id2label", {})
        model_dtype = next(model.parameters()).dtype
        results: list[WindowPrediction] = []

        for batch_start in range(0, len(selected_windows), self.batch_size):
            batch = selected_windows[batch_start : batch_start + self.batch_size]
            inputs = feature_extractor(
                [item[2] for item in batch],
                sampling_rate=sample_rate,
                return_tensors="pt",
            )
            inputs = {k: v.to(device=device, dtype=model_dtype) for k, v in inputs.items()}
            with torch.inference_mode():
                logits = model(**inputs).logits
                probs = torch.sigmoid(logits).detach().float().cpu().tolist()

            for (w_start, w_end, _seg, rms), prob_vec in zip(batch, probs, strict=True):
                singing_max = 0.0
                acapella_max = 0.0
                speech_max = 0.0
                music_max = 0.0
                top_pairs: list[tuple[str, float]] = []

                for idx, val in enumerate(prob_vec):
                    name = str(id2label.get(idx, id2label.get(str(idx), "")))
                    p = float(val)
                    if name in SINGING_LABELS and p > singing_max:
                        singing_max = p
                    if name in ACAPELLA_HUMMING_LABELS and p > acapella_max:
                        acapella_max = p
                    if name in SPEECH_LABELS and p > speech_max:
                        speech_max = p
                    if name in MUSIC_LABELS and p > music_max:
                        music_max = p
                    if p >= 0.08:
                        top_pairs.append((name, round(p, 4)))

                top_pairs.sort(key=lambda pair: pair[1], reverse=True)
                results.append(
                    WindowPrediction(
                        start_ms=w_start,
                        end_ms=w_end,
                        model_name=self.name,
                        scores={
                            "singing": singing_max,
                            "acapella_humming": acapella_max,
                            "speech": speech_max,
                            "music": music_max,
                        },
                        energy_rms=rms,
                        extra={"top_labels": dict(top_pairs[:6])},
                    )
                )

        if device.startswith("cuda") and torch.cuda.is_available():
            torch.cuda.empty_cache()
        elif device == "mps":
            empty_cache = getattr(getattr(torch, "mps", None), "empty_cache", None)
            if empty_cache:
                empty_cache()

        return results
