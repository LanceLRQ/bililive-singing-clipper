"""Built-in AI model adapters."""

import os
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.services.model_manager import (
    IGNORE_PATTERNS,
    MODEL_SPECS,
    resolve_model_source,
    snapshot_download_from_mirror,
)


def load_audio_model(
    model_id: str, cache: Path, bundled: str | Path | None, endpoint: str | None,
    load: Callable[..., tuple[Any, Any]],
) -> tuple[Any, Any]:
    """设置可写模块缓存，然后由适配器加载特征提取器和分类器。"""
    cache_dir = cache / "huggingface"
    modules_dir = cache_dir / "modules"
    modules_dir.mkdir(parents=True, exist_ok=True)
    os.environ["HF_HOME"] = str(cache_dir)
    os.environ["HF_MODULES_CACHE"] = str(modules_dir)
    source, local_only, _ = resolve_model_source(model_id, cache, bundled)
    if local_only:
        return load(source, local_files_only=True)
    if not endpoint:
        return load(source, cache_dir=str(cache_dir))

    os.environ["HF_ENDPOINT"] = endpoint
    # Hub 0.x 在首次导入时固定镜像。只有它仍使用当前地址时才能直接用仓库名。
    constants = sys.modules.get("huggingface_hub.constants")
    if constants is None or constants.ENDPOINT == endpoint:
        try:
            return load(source, cache_dir=str(cache_dir))
        except OSError:
            # Transformers 会将镜像缺少元数据等错误包装为通用的加载失败。
            # 用同一镜像获取完整快照后再离线加载，以保留动态模块与权重的一致性。
            pass

    known_model = any(spec.repo_id == source for spec in MODEL_SPECS.values())
    snapshot = snapshot_download_from_mirror(
        source, endpoint=endpoint, cache_dir=str(cache_dir),
        ignore_patterns=IGNORE_PATTERNS if known_model else None,
    )
    return load(snapshot, local_files_only=True)
