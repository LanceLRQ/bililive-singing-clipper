from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import EditSegment, ExportJob, Project, SourceFile
from app.schemas import (
    BreadcrumbItem,
    DirectoryBrowseResponse,
    DirectorySelectNode,
    FileBrowserResponse,
    FileEntryOut,
)
from app.security.path_guard import (
    SUPPORTED_VIDEO_EXTENSIONS,
    PathSecurityError,
    resolve_subpath,
    resolve_within_roots,
    validate_recording_dir,
)
from app.services.recording_parser import CompiledRecordingRules

EXPORT_MEDIA_EXTENSIONS = SUPPORTED_VIDEO_EXTENSIONS | {".aac", ".m4a", ".mp3", ".flac", ".wav"}


def _build_breadcrumbs(relative_dir: str, root_label: str) -> list[BreadcrumbItem]:
    crumbs = [BreadcrumbItem(name=root_label, path="")]
    if not relative_dir:
        return crumbs
    acc: list[str] = []
    for part in relative_dir.split("/"):
        if not part:
            continue
        acc.append(part)
        crumbs.append(BreadcrumbItem(name=part, path="/".join(acc)))
    return crumbs


def _parent_relative_path(relative_dir: str) -> str | None:
    if not relative_dir:
        return None
    parts = [p for p in relative_dir.split("/") if p]
    if len(parts) <= 1:
        return ""
    return "/".join(parts[:-1])


def list_directory_entries(
    *,
    db: Session,
    base_dir: Path,
    allowed_roots: list[Path],
    kind: Literal["recordings", "exports"],
    relative_dir: str = "",
    only_supported: bool = True,
    search: str = "",
    sort_by: Literal["recorded_at", "name", "size", "mtime"] = "name",
    sort_order: Literal["asc", "desc"] = "asc",
    page: int = 1,
    page_size: int = 50,
    recording_rules: CompiledRecordingRules | None = None,
) -> FileBrowserResponse:
    """List folders and media files inside a validated server directory."""
    resolved_dir, normalized_rel = resolve_subpath(
        base_dir, relative_dir, allowed_roots, must_exist=True, require_dir=True
    )

    allowed_exts = SUPPORTED_VIDEO_EXTENSIONS if kind == "recordings" else EXPORT_MEDIA_EXTENSIONS
    search_lower = search.strip().lower()

    raw_entries: list[dict] = []
    for child in resolved_dir.iterdir():
        # Skip hidden dotfiles/probe files
        if child.name.startswith("."):
            continue
        child_rel = f"{normalized_rel}/{child.name}" if normalized_rel else child.name
        try:
            resolved_child, safe_rel = resolve_subpath(
                base_dir, child_rel, allowed_roots, must_exist=True
            )
        except PathSecurityError:
            # Isolate broken or out-of-bounds symlinks silently without leaking target paths.
            continue

        is_dir = resolved_child.is_dir()
        ext = "" if is_dir else resolved_child.suffix.lower()
        is_supported = False if is_dir else ext in allowed_exts

        if not is_dir and only_supported and not is_supported:
            continue

        parsed = None
        if kind == "recordings" and recording_rules is not None:
            parsed = (
                recording_rules.parse_dir_name(child.name)
                if is_dir
                else recording_rules.parse_file(safe_rel, child.name)
            )

        if search_lower:
            haystacks = [child.name.lower()]
            if parsed is not None:
                for val in (
                    parsed.stream_title,
                    parsed.streamer_name,
                    parsed.room_id,
                    parsed.recorded_at,
                    parsed.recorded_date,
                ):
                    if val:
                        haystacks.append(val.lower())
            if not any(search_lower in part for part in haystacks):
                continue

        stat = resolved_child.stat()
        raw_entries.append(
            {
                "name": child.name,
                "relative_path": safe_rel,
                "entry_type": "dir" if is_dir else "file",
                "extension": ext.lstrip("."),
                "size": 0 if is_dir else int(stat.st_size),
                "mtime_ts": stat.st_mtime,
                "mtime": datetime.fromtimestamp(stat.st_mtime, tz=UTC),
                "is_supported_media": is_supported,
                "parsed": parsed,
            }
        )

    reverse = sort_order == "desc"
    dirs = [e for e in raw_entries if e["entry_type"] == "dir"]
    files = [e for e in raw_entries if e["entry_type"] == "file"]

    dirs.sort(key=lambda e: e["name"].lower(), reverse=(sort_by == "name" and reverse))

    if sort_by == "size":
        files.sort(key=lambda e: (e["size"], e["name"].lower()), reverse=reverse)
    elif sort_by == "mtime":
        files.sort(key=lambda e: (e["mtime_ts"], e["name"].lower()), reverse=reverse)
    elif sort_by == "recorded_at":
        parsed_files = [
            e
            for e in files
            if e["parsed"] is not None
            and (e["parsed"].recorded_at is not None or e["parsed"].recorded_date is not None)
        ]
        unparsed_files = [e for e in files if e not in parsed_files]
        parsed_files.sort(
            key=lambda e: (
                e["parsed"].recorded_at or f"{e['parsed'].recorded_date} 00:00:00",
                e["mtime_ts"],
                e["name"].lower(),
            ),
            reverse=reverse,
        )
        unparsed_files.sort(key=lambda e: (e["mtime_ts"], e["name"].lower()), reverse=reverse)
        files = parsed_files + unparsed_files
    else:
        files.sort(key=lambda e: e["name"].lower(), reverse=reverse)

    raw_entries = dirs + files

    total = len(raw_entries)
    offset = max(0, (page - 1) * page_size)
    page_slice = raw_entries[offset : offset + page_size]

    project_map: dict[str, dict] = {}
    if kind == "recordings":
        file_rels = [e["relative_path"] for e in page_slice if e["entry_type"] == "file"]
        if file_rels:
            project_map = _load_recording_project_map(db, file_rels)

    items: list[FileEntryOut] = []
    for entry in page_slice:
        meta = project_map.get(entry["relative_path"], {})
        items.append(
            FileEntryOut(
                name=entry["name"],
                relative_path=entry["relative_path"],
                entry_type=entry["entry_type"],
                extension=entry["extension"],
                size=entry["size"],
                mtime=entry["mtime"],
                is_supported_media=entry["is_supported_media"],
                project_id=meta.get("project_id"),
                project_status=meta.get("project_status"),
                duration_ms=meta.get("duration_ms"),
                width=meta.get("width"),
                height=meta.get("height"),
                video_codec=meta.get("video_codec"),
                audio_codec=meta.get("audio_codec"),
                last_analyzed_at=meta.get("last_analyzed_at"),
                segment_count=meta.get("segment_count", 0),
                export_count=meta.get("export_count", 0),
                parsed=entry.get("parsed"),
            )
        )

    root_label = "录制目录" if kind == "recordings" else "切片目录"
    return FileBrowserResponse(
        kind=kind,
        current_path=normalized_rel,
        parent_path=_parent_relative_path(normalized_rel),
        breadcrumbs=_build_breadcrumbs(normalized_rel, root_label),
        total=total,
        page=page,
        page_size=page_size,
        items=items,
    )


def _load_recording_project_map(db: Session, relative_paths: list[str]) -> dict[str, dict]:
    rows = db.execute(
        select(SourceFile, Project)
        .outerjoin(Project, Project.source_file_id == SourceFile.id)
        .where(SourceFile.relative_path.in_(relative_paths))
    ).all()

    project_ids = [proj.id for _, proj in rows if proj is not None]
    seg_counts: dict[int, int] = {}
    exp_counts: dict[int, int] = {}
    if project_ids:
        for pid, cnt in db.execute(
            select(EditSegment.project_id, func.count(EditSegment.id))
            .where(
                EditSegment.project_id.in_(project_ids),
                EditSegment.is_false_positive.is_(False),
            )
            .group_by(EditSegment.project_id)
        ):
            seg_counts[pid] = int(cnt)
        for pid, cnt in db.execute(
            select(ExportJob.project_id, func.count(ExportJob.id))
            .where(ExportJob.project_id.in_(project_ids))
            .group_by(ExportJob.project_id)
        ):
            exp_counts[pid] = int(cnt)

    result: dict[str, dict] = {}
    for sf, proj in rows:
        pid = proj.id if proj is not None else None
        result[sf.relative_path] = {
            "project_id": pid,
            "project_status": proj.status if proj is not None else None,
            "duration_ms": sf.duration_ms,
            "width": sf.width,
            "height": sf.height,
            "video_codec": sf.video_codec,
            "audio_codec": sf.audio_codec,
            "last_analyzed_at": proj.last_analyzed_at if proj is not None else None,
            "segment_count": seg_counts.get(pid, 0) if pid is not None else 0,
            "export_count": exp_counts.get(pid, 0) if pid is not None else 0,
        }
    return result


def collect_supported_videos_in_folder(
    base_dir: Path,
    allowed_roots: list[Path],
    folder_relative_path: str = "",
    recursive: bool = False,
) -> list[str]:
    """Collect validated relative paths for supported videos in a folder."""
    resolved_folder, normalized_rel = resolve_subpath(
        base_dir, folder_relative_path, allowed_roots, must_exist=True, require_dir=True
    )

    collected: list[str] = []

    def _walk(current_dir: Path, current_rel: str) -> None:
        for child in sorted(current_dir.iterdir(), key=lambda p: p.name.lower()):
            if child.name.startswith("."):
                continue
            child_rel = f"{current_rel}/{child.name}" if current_rel else child.name
            try:
                resolved_child, safe_rel = resolve_subpath(
                    base_dir, child_rel, allowed_roots, must_exist=True
                )
            except PathSecurityError:
                continue
            if resolved_child.is_dir():
                if recursive:
                    _walk(resolved_child, safe_rel)
            elif (
                resolved_child.is_file()
                and resolved_child.suffix.lower() in SUPPORTED_VIDEO_EXTENSIONS
            ):
                collected.append(safe_rel)

    _walk(resolved_folder, normalized_rel)
    return collected


def browse_admin_roots(
    kind: Literal["recording", "export"],
    allowed_roots: list[Path],
    target_path: str | None = None,
    *,
    allow_any_root: bool = False,
) -> DirectoryBrowseResponse:
    """Allow administrators to browse directories within configured allowed roots."""
    if allow_any_root:
        current = validate_recording_dir(
            str(Path.home()) if target_path is None else target_path,
            allowed_roots, allow_any_root=True,
        )
        allowed_roots = [Path(current.anchor)]
        existing_roots = [current.anchor]
    else:
        existing_roots = [str(r.resolve(strict=True)) for r in allowed_roots if r.exists()]
        if not existing_roots:
            raise PathSecurityError("No allowed root directory exists on disk", status_code=404)
        chosen = target_path.strip() if target_path else existing_roots[0]
        current = resolve_within_roots(chosen, allowed_roots, must_exist=True, require_dir=True)

    parent_path: str | None = None
    parent_candidate = current.parent
    if str(current) not in existing_roots:
        try:
            resolved_parent = resolve_within_roots(
                parent_candidate, allowed_roots, must_exist=True, require_dir=True
            )
            parent_path = str(resolved_parent)
        except PathSecurityError:
            parent_path = None

    directories: list[DirectorySelectNode] = []
    for entry in sorted(current.iterdir(), key=lambda p: p.name.lower()):
        if entry.name.startswith(".") or not entry.is_dir():
            continue
        try:
            resolved_entry = resolve_within_roots(
                entry, [current] if allow_any_root else allowed_roots,
                must_exist=True, require_dir=True,
            )
        except PathSecurityError:
            continue
        directories.append(DirectorySelectNode(name=entry.name, path=str(resolved_entry)))

    return DirectoryBrowseResponse(
        kind=kind,
        roots=existing_roots,
        current_path=str(current),
        parent_path=parent_path,
        directories=directories,
    )
