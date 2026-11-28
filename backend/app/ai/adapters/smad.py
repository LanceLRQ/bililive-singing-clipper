import math
from pathlib import Path
from typing import Any

from app.ai.adapters import load_audio_model
from app.ai.types import ModelUnavailableError, WindowPrediction
from app.services.model_manager import MODEL_SPECS

SMAD_MODEL_ID = MODEL_SPECS["smad"].repo_id


class SmadAdapter:
    """Adapter for duclvQ/smad (Speech / Music / Singing Discrimination CRNN)."""

    name = SMAD_MODEL_ID
    window_ms = 4000
    step_ms = 2000
    sample_rate = 16000

    def __init__(
        self,
        *,
        model_id: str = SMAD_MODEL_ID,
        model_cache_dir: str | Path = "/models",
        hf_endpoint: str | None = None,
        bundled_models_dir: str | Path | None = None,
        batch_size: int = 32,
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

            if self._feature_extractor is None or self._model is None:
                def load(source, **options):
                    from transformers import AutoFeatureExtractor, AutoModelForAudioClassification

                    extractor = AutoFeatureExtractor.from_pretrained(
                        source, trust_remote_code=True, **options,
                    )
                    model = AutoModelForAudioClassification.from_pretrained(
                        source, trust_remote_code=True, **options,
                    )
                    return extractor, model.eval()

                self._feature_extractor, self._model = load_audio_model(
                    self.model_id, self.model_cache_dir, self.bundled_models_dir,
                    self.hf_endpoint, load,
                )
        except ImportError as exc:
            raise ModelUnavailableError(
                "PyTorch / Transformers AI runtime is not installed in this environment"
            ) from exc

        if self._loaded_device != device:
            if device == "mps":
                self._model = self._model.to(device=device, dtype=torch.float32)
            else:
                self._model = self._model.to(device)
            self._loaded_device = device

        return np, torch, self._feature_extractor, self._model

    def predict_pcm(
        self,
        samples_f32: Any,
        offset_ms: int,
        *,
        sample_rate: int = 16000,
        device: str = "cpu",
    ) -> list[WindowPrediction]:
        np, torch, feature_extractor, model = self._ensure_loaded(device)
        arr = np.asarray(samples_f32, dtype=np.float32)
        total_samples = int(arr.shape[0])
        if total_samples == 0:
            return []

        win_samples = int(self.window_ms * sample_rate / 1000)
        step_samples = int(self.step_ms * sample_rate / 1000)
        total_ms = int(round((total_samples / sample_rate) * 1000))

        results: list[WindowPrediction] = []
        pending_indices: list[int] = []
        pending_windows: list[Any] = []

        starts = list(range(0, max(1, total_samples - win_samples // 2), step_samples))
        for start in starts:
            end = min(total_samples, start + win_samples)
            if end - start < int(sample_rate * 0.5) and results:
                continue
            seg = arr[start:end]
            rms = float(math.sqrt(float(np.mean(np.square(seg))))) if seg.size > 0 else 0.0
            win_start_ms = offset_ms + int(round((start / sample_rate) * 1000))
            win_end_ms = offset_ms + min(total_ms, int(round((end / sample_rate) * 1000)))

            if rms < 0.002:
                results.append(
                    WindowPrediction(
                        start_ms=win_start_ms,
                        end_ms=win_end_ms,
                        model_name=self.name,
                        scores={
                            "singing_music": 0.0,
                            "speech_music": 0.0,
                            "speech_noise": 0.0,
                            "none": 1.0,
                        },
                        energy_rms=rms,
                    )
                )
            else:
                if seg.shape[0] < win_samples:
                    seg = np.pad(seg, (0, win_samples - seg.shape[0]), mode="constant")
                pending_indices.append(len(results))
                pending_windows.append(seg)
                results.append(
                    WindowPrediction(
                        start_ms=win_start_ms,
                        end_ms=win_end_ms,
                        model_name=self.name,
                        scores={},
                        energy_rms=rms,
                    )
                )

        temperature = float(getattr(model.config, "temperature", 1.0) or 1.0)
        id2label = getattr(model.config, "id2label", {})

        for batch_start in range(0, len(pending_windows), self.batch_size):
            batch_audio = pending_windows[batch_start : batch_start + self.batch_size]
            batch_idx = pending_indices[batch_start : batch_start + self.batch_size]

            inputs = feature_extractor(
                batch_audio, sampling_rate=sample_rate, return_tensors="pt"
            )
            inputs = {k: v.to(device) for k, v in inputs.items()}
            with torch.inference_mode():
                logits = model(**inputs).logits
                probs = torch.softmax(logits / temperature, dim=-1).detach().cpu().tolist()

            for res_i, prob_vec in zip(batch_idx, probs, strict=True):
                score_map: dict[str, float] = {}
                for cls_idx, prob_val in enumerate(prob_vec):
                    label_name = str(id2label.get(cls_idx, id2label.get(str(cls_idx), cls_idx)))
                    score_map[label_name] = float(prob_val)
                results[res_i].scores = score_map

        if device.startswith("cuda") and torch.cuda.is_available():
            torch.cuda.empty_cache()
        elif device == "mps":
            empty_cache = getattr(getattr(torch, "mps", None), "empty_cache", None)
            if empty_cache:
                empty_cache()

        return results
