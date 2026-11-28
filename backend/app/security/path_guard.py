import os
import secrets
from pathlib import Path, PurePosixPath

SUPPORTED_VIDEO_EXTENSIONS = frozenset(
    {".mp4", ".flv", ".mkv", ".mov", ".avi", ".ts", ".webm"}
)


class PathSecurityError(Exception):
    """Raised when a filesystem path violates configured boundaries or permissions."""

    def __init__(self, message: str, status_code: int = 403) -> None:
        super().__init__(message)
        self.status_code = status_code


def _ensure_no_null_bytes(raw: str) -> None:
    if "\x00" in raw:
        raise PathSecurityError("Invalid path characters", status_code=400)


def _canonical_roots(allowed_roots: list[Path]) -> list[Path]:
    resolved_roots: list[Path] = []
    for root in allowed_roots:
        if root.exists():
            resolved_roots.append(root.resolve(strict=True))
    return resolved_roots


def _is_under_any(candidate: Path, roots: list[Path]) -> bool:
    return any(candidate == root or candidate.is_relative_to(root) for root in roots)


def _resolve_pending_path(candidate: Path) -> Path:
    """Resolve the deepest existing ancestor to defeat symlinks on not-yet-created targets."""
    missing_parts: list[str] = []
    cursor = candidate
    while not cursor.exists():
        if cursor.parent == cursor:
            break
        missing_parts.append(cursor.name)
        cursor = cursor.parent
    base = cursor.resolve(strict=True)
    for part in reversed(missing_parts):
        base = base / part
    return base


def resolve_within_roots(
    candidate_path: str | Path,
    allowed_roots: list[Path],
    *,
    must_exist: bool = True,
    require_dir: bool = False,
    require_file: bool = False,
) -> Path:
    """Resolve a configured server path and enforce containment within allowed_roots."""
    raw_str = str(candidate_path).strip()
    _ensure_no_null_bytes(raw_str)
    if not raw_str:
        raise PathSecurityError("Directory path cannot be empty", status_code=400)

    roots = _canonical_roots(allowed_roots)
    if not roots:
        raise PathSecurityError("No valid allowed root directories are mounted", status_code=500)

    candidate = Path(raw_str)
    if must_exist:
        try:
            resolved = candidate.resolve(strict=True)
        except OSError as exc:
            raise PathSecurityError("Target path does not exist", status_code=404) from exc
    else:
        for part in candidate.parts:
            if part == "..":
                raise PathSecurityError("Parent traversal is not permitted", status_code=403)
        resolved = _resolve_pending_path(candidate)

    if not _is_under_any(resolved, roots):
        raise PathSecurityError("Path is outside allowed root boundaries", status_code=403)

    if require_dir and not resolved.is_dir():
        raise PathSecurityError("Target path is not a directory", status_code=400)
    if require_file and not resolved.is_file():
        raise PathSecurityError("Target path is not a file", status_code=400)

    return resolved


def normalize_relative_subpath(relative_subpath: str) -> PurePosixPath:
    """Validate and normalize a client-supplied relative subpath."""
    _ensure_no_null_bytes(relative_subpath)
    cleaned = relative_subpath.replace("\\", "/").strip()
    if not cleaned or cleaned == ".":
        return PurePosixPath(".")
    if cleaned.startswith("/"):
        raise PathSecurityError("Absolute paths are not permitted", status_code=403)

    posix = PurePosixPath(cleaned)
    for part in posix.parts:
        if part in ("..", ""):
            raise PathSecurityError("Path traversal segments are not permitted", status_code=403)
    return posix


def resolve_subpath(
    base_dir: Path,
    relative_subpath: str,
    allowed_roots: list[Path],
    *,
    must_exist: bool = True,
    require_dir: bool = False,
    require_file: bool = False,
) -> tuple[Path, str]:
    """Safely resolve a client relative path under base_dir and allowed_roots.

    Returns `(resolved_absolute_path, normalized_relative_posix_path)`.
    """
    base_resolved = resolve_within_roots(
        base_dir, allowed_roots, must_exist=True, require_dir=True
    )
    posix_rel = normalize_relative_subpath(relative_subpath)
    if str(posix_rel) == ".":
        if require_file:
            raise PathSecurityError("Expected a file path, got directory", status_code=400)
        return base_resolved, ""

    target = base_resolved.joinpath(*posix_rel.parts)
    resolved = resolve_within_roots(
        target,
        [base_resolved],
        must_exist=must_exist,
        require_dir=require_dir,
        require_file=require_file,
    )
    # Re-verify against outer configured roots in case base_dir was nested or symlinked.
    roots = _canonical_roots(allowed_roots)
    if not _is_under_any(resolved, roots):
        raise PathSecurityError("Path escapes allowed roots via symlink", status_code=403)

    return resolved, posix_rel.as_posix()


def validate_recording_dir(path_str: str, allowed_roots: list[Path]) -> Path:
    """Validate Directory A: exists, directory, inside allowed roots, and readable."""
    resolved = resolve_within_roots(
        path_str, allowed_roots, must_exist=True, require_dir=True
    )
    if not os.access(resolved, os.R_OK | os.X_OK):
        raise PathSecurityError("Recording directory is not readable", status_code=403)
    return resolved


def validate_export_dir(
    path_str: str,
    allowed_roots: list[Path],
    recording_dir: Path | None = None,
) -> Path:
    """Validate Directory B: inside allowed roots, distinct from Directory A, and writable."""
    resolved = resolve_within_roots(
        path_str, allowed_roots, must_exist=True, require_dir=True
    )
    if recording_dir is not None and recording_dir.exists():
        rec_resolved = recording_dir.resolve(strict=True)
        if (
            resolved == rec_resolved
            or resolved.is_relative_to(rec_resolved)
            or rec_resolved.is_relative_to(resolved)
        ):
            raise PathSecurityError(
                "Export directory cannot overlap with recording directory",
                status_code=400,
            )

    probe_file = resolved / f".bsc_write_probe_{secrets.token_hex(6)}"
    try:
        probe_file.write_bytes(b"ok")
        probe_file.unlink()
    except OSError as exc:
        raise PathSecurityError(
            "Export directory is not writable (check container volume permissions)",
            status_code=403,
        ) from exc

    return resolved


def assert_not_overwriting_source(output_path: Path, source_path: Path) -> None:
    """Guard against writing an export over the original recording file."""
    source_resolved = source_path.resolve(strict=False)
    output_resolved = _resolve_pending_path(output_path)
    if output_resolved == source_resolved:
        raise PathSecurityError(
            "Refusing to overwrite original recording file", status_code=403
        )
