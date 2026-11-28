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
    badgeClass:
      "bg-[var(--pill-neutral-bg)] text-[var(--pill-neutral-fg)] border-[var(--pill-neutral-border)]",
  },
  queued_analysis: {
    label: "等待分析",
    badgeClass: "bg-[var(--info-bg)] text-[var(--info-fg)] border-[var(--info-border)]",
  },
  analyzing: {
    label: "分析中",
    badgeClass: "bg-[var(--warn-bg)] text-[var(--warn-fg)] border-[var(--warn-border)]",
  },
  analyzed: {
    label: "分析完成",
    badgeClass: "bg-[var(--ok-bg)] text-[var(--ok-fg)] border-[var(--ok-border)]",
  },
  analysis_failed: {
    label: "分析失败",
    badgeClass:
      "bg-[var(--danger-surface)] text-[var(--danger-fg)] border-[var(--danger-border)]",
  },
  pending_review: {
    label: "待人工复核",
    badgeClass: "bg-[var(--warn-bg)] text-[var(--warn-fg)] border-[var(--warn-border)]",
  },
  confirmed: {
    label: "已确认切片区间",
    badgeClass: "bg-[var(--teal-bg)] text-[var(--teal-fg)] border-[var(--teal-border)]",
  },
  queued_export: {
    label: "等待导出",
    badgeClass: "bg-[var(--info-bg)] text-[var(--info-fg)] border-[var(--info-border)]",
  },
  exporting: {
    label: "导出中",
    badgeClass: "bg-[var(--warn-bg)] text-[var(--warn-fg)] border-[var(--warn-border)]",
  },
  exported: {
    label: "导出完成",
    badgeClass: "bg-[var(--ok-bg)] text-[var(--ok-fg)] border-[var(--ok-border)]",
  },
  export_failed: {
    label: "导出失败",
    badgeClass:
      "bg-[var(--danger-surface)] text-[var(--danger-fg)] border-[var(--danger-border)]",
  },
  cancelled: {
    label: "已取消",
    badgeClass:
      "bg-[var(--pill-neutral-bg)] text-[var(--pill-neutral-fg)] border-[var(--pill-neutral-border)]",
  },
};

export const SEGMENT_LABEL_META: Record<
  string,
  { label: string; color: string; badgeClass: string }
> = {
  singing: {
    label: "唱歌",
    color: "#e8a23b",
    badgeClass: "bg-[var(--warn-bg)] text-[var(--warn-fg)] border-[var(--warn-border)]",
  },
  singing_acapella: {
    label: "清唱",
    color: "#2fa8a0",
    badgeClass: "bg-[var(--teal-bg)] text-[var(--teal-fg)] border-[var(--teal-border)]",
  },
  instrumental: {
    label: "伴奏",
    color: "#5ea8dc",
    badgeClass: "bg-[var(--info-bg)] text-[var(--info-fg)] border-[var(--info-border)]",
  },
  speech: {
    label: "说话",
    color: "#767680",
    badgeClass:
      "bg-[var(--pill-neutral-bg)] text-[var(--pill-neutral-fg)] border-[var(--pill-neutral-border)]",
  },
  unknown: {
    label: "待复核",
    color: "#d9a441",
    badgeClass: "bg-[var(--warn-bg)] text-[var(--warn-fg)] border-[var(--warn-border)]",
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

export function formatEta(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s}s`;
}

export function formatTimeInput(ms: number): string {
  const safeSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(safeSec / 3600);
  const m = Math.floor((safeSec % 3600) / 60);
  const s = safeSec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
