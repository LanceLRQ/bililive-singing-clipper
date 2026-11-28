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
    badgeClass: "bg-[#1b1b1f] text-[#b0b0b6] border-[#2d2d34]",
  },
  queued_analysis: {
    label: "等待分析",
    badgeClass: "bg-[#132230] text-[#7ec2f5] border-[#223e57]",
  },
  analyzing: {
    label: "分析中",
    badgeClass: "bg-[#2b2212] text-[#ebb44c] border-[#4c3c1d]",
  },
  analyzed: {
    label: "分析完成",
    badgeClass: "bg-[#14261c] text-[#57d18c] border-[#214230]",
  },
  analysis_failed: {
    label: "分析失败",
    badgeClass: "bg-[#29161b] text-[#f06e84] border-[#4a232d]",
  },
  pending_review: {
    label: "待人工复核",
    badgeClass: "bg-[#2b2212] text-[#ebb44c] border-[#4c3c1d]",
  },
  confirmed: {
    label: "已确认切片区间",
    badgeClass: "bg-[#132826] text-[#4ecdc4] border-[#204542]",
  },
  queued_export: {
    label: "等待导出",
    badgeClass: "bg-[#132230] text-[#7ec2f5] border-[#223e57]",
  },
  exporting: {
    label: "导出中",
    badgeClass: "bg-[#2b2212] text-[#ebb44c] border-[#4c3c1d]",
  },
  exported: {
    label: "导出完成",
    badgeClass: "bg-[#14261c] text-[#57d18c] border-[#214230]",
  },
  export_failed: {
    label: "导出失败",
    badgeClass: "bg-[#29161b] text-[#f06e84] border-[#4a232d]",
  },
  cancelled: {
    label: "已取消",
    badgeClass: "bg-[#1b1b1f] text-[#b0b0b6] border-[#2d2d34]",
  },
};

export const SEGMENT_LABEL_META: Record<
  string,
  { label: string; color: string; badgeClass: string }
> = {
  singing: {
    label: "唱歌",
    color: "#e8a23b",
    badgeClass: "bg-[#2b2212] text-[#ebb44c] border-[#4c3c1d]",
  },
  singing_acapella: {
    label: "清唱",
    color: "#2fa8a0",
    badgeClass: "bg-[#132826] text-[#4ecdc4] border-[#204542]",
  },
  instrumental: {
    label: "伴奏",
    color: "#5ea8dc",
    badgeClass: "bg-[#132230] text-[#7ec2f5] border-[#223e57]",
  },
  speech: {
    label: "说话",
    color: "#767680",
    badgeClass: "bg-[#1b1b1f] text-[#b0b0b6] border-[#2d2d34]",
  },
  unknown: {
    label: "待复核",
    color: "#d9a441",
    badgeClass: "bg-[#2b2212] text-[#ebb44c] border-[#4c3c1d]",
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
