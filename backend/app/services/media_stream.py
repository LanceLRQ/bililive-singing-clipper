import re
from collections.abc import Iterator
from pathlib import Path

from fastapi import Response
from fastapi.responses import StreamingResponse

CHUNK_SIZE = 256 * 1024  # 256 KiB per streamed chunk

MEDIA_CONTENT_TYPES: dict[str, str] = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".flv": "video/x-flv",
    ".mkv": "video/x-matroska",
    ".mov": "video/quicktime",
    ".avi": "video/x-msvideo",
    ".ts": "video/mp2t",
    ".webm": "video/webm",
}

_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


class RangeNotSatisfiableError(Exception):
    def __init__(self, file_size: int) -> None:
        super().__init__("Requested range not satisfiable")
        self.file_size = file_size


def get_media_content_type(file_path: Path) -> str:
    return MEDIA_CONTENT_TYPES.get(file_path.suffix.lower(), "application/octet-stream")


def parse_range_header(range_header: str, file_size: int) -> tuple[int, int]:
    """Parse an HTTP `Range: bytes=start-end` header into inclusive bounds."""
    if file_size <= 0:
        raise RangeNotSatisfiableError(file_size)

    match = _RANGE_RE.match(range_header.strip())
    if not match:
        raise RangeNotSatisfiableError(file_size)

    start_raw, end_raw = match.group(1), match.group(2)
    if not start_raw and not end_raw:
        raise RangeNotSatisfiableError(file_size)

    if not start_raw:
        # Suffix byte range: bytes=-N (last N bytes)
        suffix_len = int(end_raw)
        if suffix_len <= 0:
            raise RangeNotSatisfiableError(file_size)
        start = max(0, file_size - suffix_len)
        end = file_size - 1
        return start, end

    start = int(start_raw)
    if start >= file_size:
        raise RangeNotSatisfiableError(file_size)

    if end_raw:
        end = min(int(end_raw), file_size - 1)
    else:
        end = file_size - 1

    if end < start:
        raise RangeNotSatisfiableError(file_size)
    return start, end


def iter_file_range(
    file_path: Path, start: int, end: int, chunk_size: int = CHUNK_SIZE
) -> Iterator[bytes]:
    """Stream `[start, end]` inclusive byte slice with O(1) memory footprint."""
    remaining = end - start + 1
    with file_path.open("rb") as fh:
        fh.seek(start)
        while remaining > 0:
            to_read = min(chunk_size, remaining)
            chunk = fh.read(to_read)
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


def stream_video_response(
    file_path: Path,
    range_header: str | None,
    *,
    head_only: bool = False,
) -> Response:
    """Build a 200 or 206 Range streaming response without exposing host paths."""
    file_size = file_path.stat().st_size
    content_type = get_media_content_type(file_path)

    base_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=60",
    }

    if range_header:
        try:
            start, end = parse_range_header(range_header, file_size)
        except RangeNotSatisfiableError:
            return Response(
                status_code=416,
                headers={"Content-Range": f"bytes */{file_size}"},
            )

        length = end - start + 1
        headers = {
            **base_headers,
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(length),
        }
        if head_only:
            return Response(
                status_code=206,
                media_type=content_type,
                headers=headers,
            )
        return StreamingResponse(
            iter_file_range(file_path, start, end),
            status_code=206,
            media_type=content_type,
            headers=headers,
        )

    headers = {
        **base_headers,
        "Content-Length": str(file_size),
    }
    if head_only:
        return Response(status_code=200, media_type=content_type, headers=headers)
    if file_size == 0:
        return Response(content=b"", status_code=200, media_type=content_type, headers=headers)
    return StreamingResponse(
        iter_file_range(file_path, 0, file_size - 1),
        status_code=200,
        media_type=content_type,
        headers=headers,
    )
