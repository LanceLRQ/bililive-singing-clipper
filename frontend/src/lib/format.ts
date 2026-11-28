export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0) return "--:--";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const PROJECT_STATUS_META: Record<
  string,
  { label: string; badgeClass: string }
> = {
  unanalyzed: {
    label: "未分析",
    badgeClass: "bg-slate-800 text-slate-300 border-slate-700",
  },
  queued_analysis: {
    label: "等待分析",
    badgeClass: "bg-sky-950/70 text-sky-300 border-sky-800/70",
  },
  analyzing: {
    label: "分析中",
    badgeClass: "bg-blue-950/70 text-blue-300 border-blue-700/70",
  },
  analyzed: {
    label: "分析完成",
    badgeClass: "bg-emerald-950/70 text-emerald-300 border-emerald-800/70",
  },
  analysis_failed: {
    label: "分析失败",
    badgeClass: "bg-rose-950/70 text-rose-300 border-rose-800/70",
  },
  pending_review: {
    label: "待人工复核",
    badgeClass: "bg-amber-950/70 text-amber-300 border-amber-700/70",
  },
  confirmed: {
    label: "已确认切片区间",
    badgeClass: "bg-teal-950/70 text-teal-300 border-teal-700/70",
  },
  queued_export: {
    label: "等待导出",
    badgeClass: "bg-indigo-950/70 text-indigo-300 border-indigo-700/70",
  },
  exporting: {
    label: "导出中",
    badgeClass: "bg-violet-950/70 text-violet-300 border-violet-700/70",
  },
  exported: {
    label: "导出完成",
    badgeClass: "bg-emerald-950/90 text-emerald-200 border-emerald-600/80",
  },
  export_failed: {
    label: "导出失败",
    badgeClass: "bg-rose-950/90 text-rose-200 border-rose-700/80",
  },
};

export const SEGMENT_LABEL_META: Record<
  string,
  { label: string; color: string; badgeClass: string }
> = {
  singing: {
    label: "唱歌",
    color: "#f59e0b",
    badgeClass: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  },
  singing_acapella: {
    label: "清唱",
    color: "#14b8a6",
    badgeClass: "bg-teal-500/20 text-teal-300 border-teal-500/40",
  },
  speech: {
    label: "说话",
    color: "#64748b",
    badgeClass: "bg-slate-700/40 text-slate-300 border-slate-600/60",
  },
  instrumental: {
    label: "伴奏",
    color: "#6366f1",
    badgeClass: "bg-indigo-500/20 text-indigo-300 border-indigo-500/40",
  },
  unknown: {
    label: "待复核",
    color: "#eab308",
    badgeClass: "bg-yellow-500/20 text-yellow-200 border-yellow-500/40",
  },
};

export function parseTimestampInput(raw: string): number | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (/^\d+(\.\d+)?$/.test(cleaned)) {
    return Number(cleaned);
  }
  const parts = cleaned.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (nums.length === 2) {
    return nums[0] * 60 + nums[1];
  }
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

export function formatTimeInput(ms: number): string {
  const safeSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(safeSec / 3600);
  const m = Math.floor((safeSec % 3600) / 60);
  const s = safeSec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
