import re
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path

from app.schemas import ParsedRecordingMeta

# Default BililiveRecorder patterns modeled after clipper-studio
DEFAULT_RECORDING_FILENAME_PATTERN = (
    r"^录制-(?P<room_id>\d+)-(?P<date>\d{8})-(?P<time>\d{6})(?:-(?P<ms>\d{3}))?-(?P<title>.+)$"
)
DEFAULT_RECORDING_DIR_PATTERN = r"^(?P<room_id>\d+)-(?P<streamer>.+)$"

_JS_NAMED_GROUP_RE = re.compile(r"\(\?<([A-Za-z_]\w*)>")
_COMPACT_DATE_RE = re.compile(r"^(\d{4})(\d{2})(\d{2})$")
_SEP_DATE_RE = re.compile(r"^(\d{4})[-_./](\d{1,2})[-_./](\d{1,2})$")
_COMPACT_TIME6_RE = re.compile(r"^(\d{2})(\d{2})(\d{2})$")
_COMPACT_TIME4_RE = re.compile(r"^(\d{2})(\d{2})$")
_SEP_TIME_RE = re.compile(r"^(\d{1,2})[-_.:](\d{1,2})(?:[-_.:](\d{1,2}))?$")


def normalize_named_groups(pattern: str) -> str:
    """Convert JS-style `(?<name>...)` groups to Python `(?P<name>...)` syntax."""
    return _JS_NAMED_GROUP_RE.sub(r"(?P<\1>", pattern)


def validate_regex_pattern(pattern: str, *, field_label: str) -> re.Pattern[str] | None:
    """Validate and compile a configurable regex pattern (blank disables matching)."""
    cleaned = pattern.strip()
    if not cleaned:
        return None
    if len(cleaned) > 256:
        raise ValueError(f"{field_label}正则表达式长度不能超过 256 个字符")
    normalized = normalize_named_groups(cleaned)
    try:
        return re.compile(normalized)
    except re.error as exc:
        raise ValueError(f"{field_label}正则表达式无效：{exc}") from exc


def _compile_safe(pattern: object, fallback: str) -> re.Pattern[str] | None:
    raw = fallback if pattern is None else str(pattern)
    cleaned = raw.strip()
    if not cleaned:
        return None
    try:
        return re.compile(normalize_named_groups(cleaned))
    except re.error:
        return None


def _pick_group(groups: dict[str, str | None], *names: str) -> str | None:
    for name in names:
        val = groups.get(name)
        if val is not None:
            stripped = val.strip()
            if stripped:
                return stripped
    return None


def _parse_date_parts(groups: dict[str, str | None]) -> date | None:
    raw_date = _pick_group(groups, "date")
    year: int | None = None
    month: int | None = None
    day: int | None = None

    if raw_date:
        m = _COMPACT_DATE_RE.match(raw_date) or _SEP_DATE_RE.match(raw_date)
        if m:
            year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        y_s = _pick_group(groups, "year")
        m_s = _pick_group(groups, "month")
        d_s = _pick_group(groups, "day")
        if y_s and m_s and d_s and y_s.isdigit() and m_s.isdigit() and d_s.isdigit():
            year, month, day = int(y_s), int(m_s), int(d_s)

    if year is None or month is None or day is None:
        return None
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _parse_time_parts(groups: dict[str, str | None]) -> tuple[int, int, int] | None:
    raw_time = _pick_group(groups, "time")
    hour: int | None = None
    minute: int | None = None
    second = 0

    if raw_time:
        m6 = _COMPACT_TIME6_RE.match(raw_time)
        m4 = _COMPACT_TIME4_RE.match(raw_time) if not m6 else None
        msep = _SEP_TIME_RE.match(raw_time) if not (m6 or m4) else None
        if m6:
            hour, minute, second = int(m6.group(1)), int(m6.group(2)), int(m6.group(3))
        elif m4:
            hour, minute, second = int(m4.group(1)), int(m4.group(2)), 0
        elif msep:
            hour = int(msep.group(1))
            minute = int(msep.group(2))
            second = int(msep.group(3)) if msep.group(3) is not None else 0
    else:
        h_s = _pick_group(groups, "hour")
        min_s = _pick_group(groups, "minute")
        s_s = _pick_group(groups, "second")
        if h_s and min_s and h_s.isdigit() and min_s.isdigit():
            hour = int(h_s)
            minute = int(min_s)
            second = int(s_s) if (s_s and s_s.isdigit()) else 0

    if hour is None or minute is None:
        return None
    if not (0 <= hour <= 23 and 0 <= minute <= 59 and 0 <= second <= 59):
        return None
    return hour, minute, second


def _build_recorded_timestamps(
    groups: dict[str, str | None],
) -> tuple[str | None, str | None]:
    parsed_date = _parse_date_parts(groups)
    if parsed_date is None:
        return None, None
    recorded_date = parsed_date.strftime("%Y-%m-%d")
    parsed_time = _parse_time_parts(groups)
    if parsed_time is None:
        return None, recorded_date
    dt = datetime(
        parsed_date.year,
        parsed_date.month,
        parsed_date.day,
        parsed_time[0],
        parsed_time[1],
        parsed_time[2],
    )
    return dt.strftime("%Y-%m-%d %H:%M:%S"), recorded_date


@dataclass(frozen=True)
class CompiledRecordingRules:
    file_re: re.Pattern[str] | None
    dir_re: re.Pattern[str] | None

    @classmethod
    def from_app_settings(cls, app_cfg: dict | None) -> "CompiledRecordingRules":
        cfg = app_cfg or {}
        file_re = _compile_safe(
            cfg.get("recording_filename_pattern"),
            DEFAULT_RECORDING_FILENAME_PATTERN,
        )
        dir_re = _compile_safe(
            cfg.get("recording_dir_pattern"),
            DEFAULT_RECORDING_DIR_PATTERN,
        )
        return cls(file_re=file_re, dir_re=dir_re)

    def parse_dir_name(self, dir_name: str) -> ParsedRecordingMeta:
        if self.dir_re is None or not dir_name:
            return ParsedRecordingMeta(matched=False)
        match = self.dir_re.search(dir_name)
        if not match:
            return ParsedRecordingMeta(matched=False)
        groups = match.groupdict()
        room_id = _pick_group(groups, "room_id", "room")
        streamer_name = _pick_group(groups, "streamer", "streamer_name", "name", "up")
        return ParsedRecordingMeta(
            matched=bool(room_id or streamer_name),
            room_id=room_id,
            streamer_name=streamer_name,
        )

    def _extract_parent_context(self, relative_path: str) -> tuple[str | None, str | None]:
        parts = [p for p in relative_path.replace("\\", "/").split("/") if p]
        if len(parts) <= 1 or self.dir_re is None:
            return None, None
        room_id: str | None = None
        streamer_name: str | None = None
        # Walk from closest parent directory upwards
        for parent_part in reversed(parts[:-1]):
            dir_meta = self.parse_dir_name(parent_part)
            if dir_meta.matched:
                if room_id is None and dir_meta.room_id:
                    room_id = dir_meta.room_id
                if streamer_name is None and dir_meta.streamer_name:
                    streamer_name = dir_meta.streamer_name
                if room_id is not None and streamer_name is not None:
                    break
        return room_id, streamer_name

    def parse_file(
        self, relative_path: str, file_name: str | None = None
    ) -> ParsedRecordingMeta:
        fname = file_name or Path(relative_path.replace("\\", "/")).name
        dir_room_id, dir_streamer = self._extract_parent_context(relative_path)

        if self.file_re is None or not fname:
            return ParsedRecordingMeta(matched=False)

        stem = Path(fname).stem
        match = self.file_re.search(stem)
        if not match and fname != stem:
            match = self.file_re.search(fname)
        if not match:
            return ParsedRecordingMeta(matched=False)

        groups = match.groupdict()
        room_id = _pick_group(groups, "room_id", "room") or dir_room_id
        streamer_name = (
            _pick_group(groups, "streamer", "streamer_name", "name", "up") or dir_streamer
        )
        stream_title = _pick_group(groups, "title", "stream_title")
        recorded_at, recorded_date = _build_recorded_timestamps(groups)

        return ParsedRecordingMeta(
            matched=True,
            room_id=room_id,
            streamer_name=streamer_name,
            stream_title=stream_title,
            recorded_at=recorded_at,
            recorded_date=recorded_date,
        )

    def parse_sample_path(self, sample_path: str) -> ParsedRecordingMeta:
        cleaned = sample_path.strip().replace("\\", "/").lstrip("/")
        if not cleaned:
            return ParsedRecordingMeta(matched=False)
        file_meta = self.parse_file(cleaned)
        if file_meta.matched:
            return file_meta
        parts = [p for p in cleaned.split("/") if p]
        if len(parts) == 1 and "." not in parts[0]:
            return self.parse_dir_name(parts[0])
        return file_meta
