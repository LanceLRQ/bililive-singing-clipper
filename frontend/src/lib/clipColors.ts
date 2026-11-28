/** 高辨识度多剪辑区间配色（true-black-flat 工作室色板） */
export const CLIP_COLORS = [
  "#4c9be8",
  "#3cb371",
  "#e0a538",
  "#e06c88",
  "#2fa8a0",
  "#de7b4f",
  "#8cb359",
] as const;

export function getClipColor(index: number): string {
  const safeIndex = Math.max(0, Math.floor(index));
  return CLIP_COLORS[safeIndex % CLIP_COLORS.length];
}
