export type TimeGroupMode = "day" | "week" | "month" | "none";

export const UNPARSED_GROUP_KEY = "__unparsed__";

export interface RecordingPatternPreset {
  id: string;
  label: string;
  filenamePattern: string;
  dirPattern: string;
  samplePath: string;
}

export const RECORDING_PATTERN_PRESETS: RecordingPatternPreset[] = [
  {
    id: "bililive_default",
    label: "录播姬默认",
    filenamePattern:
      "^录制-(?P<room_id>\\d+)-(?P<date>\\d{8})-(?P<time>\\d{6})(?:-(?P<ms>\\d{3}))?-(?P<title>.+)$",
    dirPattern: "^(?P<room_id>\\d+)-(?P<streamer>.+)$",
    samplePath: "9234980-说说Crystal/录制-9234980-20260129-185504-365-下午好，小聊time～.flv",
  },
  {
    id: "streamer_first",
    label: "主播名-日期-标题",
    filenamePattern: "^(?P<streamer>[^-]+)-(?P<date>\\d{8})-(?P<time>\\d{6})-(?P<title>.+)$",
    dirPattern: "^(?P<room_id>\\d+)-(?P<streamer>.+)$",
    samplePath: "说说Crystal-20260129-185504-晚间歌回.flv",
  },
  {
    id: "generic_datetime",
    label: "通用日期时间",
    filenamePattern:
      "(?P<date>\\d{4}[-_]?\\d{2}[-_]?\\d{2})[-_ ]+(?P<time>\\d{2}[-_.:]?\\d{2}[-_.:]?\\d{2})(?:[-_ ]+(?P<title>.+))?",
    dirPattern: "^(?P<room_id>\\d+)-(?P<streamer>.+)$",
    samplePath: "9234980-说说Crystal/2026-01-29 20.30.00 周五歌回.flv",
  },
];

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function parseYmd(dateStr: string): { year: number; month: number; day: number } | null {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  return { year, month, day };
}

export function getWeekKey(dateStr: string): string {
  const parts = parseYmd(dateStr);
  if (!parts) return dateStr;
  const d = new Date(parts.year, parts.month - 1, parts.day);
  const day = d.getDay();
  const diff = day === 0 ? 6 : day - 1;
  d.setDate(d.getDate() - diff);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function getMonthKey(dateStr: string): string {
  return dateStr.slice(0, 7);
}

export function formatTimeGroupHeader(mode: TimeGroupMode, key: string): string {
  if (key === UNPARSED_GROUP_KEY) return "未解析时间";
  if (mode === "day") {
    const parts = parseYmd(key);
    if (!parts) return key;
    const d = new Date(parts.year, parts.month - 1, parts.day);
    return `${parts.year}年${parts.month}月${parts.day}日 · ${WEEKDAYS[d.getDay()]}`;
  }
  if (mode === "week") {
    const parts = parseYmd(key);
    if (!parts) return key;
    const monday = new Date(parts.year, parts.month - 1, parts.day);
    const sunday = new Date(parts.year, parts.month - 1, parts.day + 6);
    const m1 = monday.getMonth() + 1;
    const d1 = monday.getDate();
    const m2 = sunday.getMonth() + 1;
    const d2 = sunday.getDate();
    if (monday.getFullYear() !== sunday.getFullYear()) {
      return `${monday.getFullYear()}年${m1}月${d1}日 - ${sunday.getFullYear()}年${m2}月${d2}日`;
    }
    if (m1 === m2) {
      return `${monday.getFullYear()}年${m1}月${d1}日 - ${d2}日`;
    }
    return `${monday.getFullYear()}年${m1}月${d1}日 - ${m2}月${d2}日`;
  }
  if (mode === "month") {
    const m = key.match(/^(\d{4})-(\d{2})$/);
    if (!m) return key;
    return `${Number(m[1])}年${Number(m[2])}月`;
  }
  return key;
}

export function formatRecordedTime(
  recordedAt: string | null | undefined,
  recordedDate: string | null | undefined,
  mode: TimeGroupMode
): string {
  if (!recordedAt) {
    return recordedDate ?? "";
  }
  if (mode === "day") {
    return recordedAt.slice(11);
  }
  return recordedAt.slice(5);
}

export interface TimeGroup<T> {
  key: string;
  items: T[];
}

export function groupItemsByTime<T>(
  items: T[],
  getDateStr: (item: T) => string | null | undefined,
  mode: TimeGroupMode
): TimeGroup<T>[] {
  if (mode === "none") {
    return items.length > 0 ? [{ key: "all", items }] : [];
  }

  const buckets = new Map<string, T[]>();
  const unparsed: T[] = [];

  for (const item of items) {
    const rawDate = getDateStr(item);
    if (!rawDate) {
      unparsed.push(item);
      continue;
    }
    const key =
      mode === "day"
        ? rawDate.slice(0, 10)
        : mode === "week"
          ? getWeekKey(rawDate)
          : getMonthKey(rawDate);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(item);
    } else {
      buckets.set(key, [item]);
    }
  }

  const groups: TimeGroup<T>[] = Array.from(buckets.entries()).map(([key, list]) => ({
    key,
    items: list,
  }));
  if (unparsed.length > 0) {
    groups.push({ key: UNPARSED_GROUP_KEY, items: unparsed });
  }
  return groups;
}
