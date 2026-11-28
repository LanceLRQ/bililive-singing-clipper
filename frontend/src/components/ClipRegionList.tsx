import { Play, Plus, Scissors, Trash2 } from "lucide-react";
import { getClipColor } from "@/lib/clipColors";
import { formatDuration } from "@/lib/format";
import { useTimelineStore } from "@/store/timelineStore";

interface ClipRegionListProps {
  durationSec: number;
  currentTimeSec: number;
  disabled?: boolean;
  disabledReason?: string;
  onSeek: (timeSec: number) => void;
  onPlayRange: (startMs: number, endMs: number) => void;
  onExportSingle: (clientKey: string) => void;
  onExportAll: () => void;
  isSaving: boolean;
}

export function ClipRegionList({
  durationSec,
  currentTimeSec,
  disabled = false,
  disabledReason,
  onSeek,
  onPlayRange,
  onExportSingle,
  onExportAll,
  isSaving,
}: ClipRegionListProps) {
  const {
    items,
    activeKey,
    selectedKeys,
    selectSegment,
    commitUpdate,
    addSegment,
    deleteSegment,
    clearAllSegments,
  } = useTimelineStore();

  const durationMs = Math.max(0, Math.round(durationSec * 1000));
  const currentMs = Math.max(0, Math.round(currentTimeSec * 1000));
  const totalClipMs = items.reduce((acc, s) => acc + Math.max(0, s.end_ms - s.start_ms), 0);

  const handleAddAtCursor = () => {
    if (durationMs <= 0) return;
    const span = Math.min(60_000, Math.max(15_000, Math.round(durationMs * 0.04)));
    const end = Math.min(durationMs, currentMs + span);
    const start = end <= currentMs + 1000 ? Math.max(0, end - span) : currentMs;
    if (end > start) {
      addSegment(start, end);
    }
  };

  return (
    <div className="h-[340px] lg:h-auto lg:flex-1 min-h-0 rounded-lg border border-[var(--border)] bg-[var(--ground)] flex flex-col overflow-hidden text-xs">
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="text-[13px] font-semibold text-[var(--text)]">剪辑区间 ({items.length})</h3>
          {items.length > 0 && (
            <span className="text-[11px] text-[var(--faint)] tabular-nums">
              合计 {formatDuration(totalClipMs)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled || durationMs <= 0}
            title={disabled ? disabledReason : undefined}
            onClick={handleAddAtCursor}
            className="h-7 inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" /> 新增
          </button>

          {items.length > 0 && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                if (window.confirm(`确认清空全部 ${items.length} 个剪辑区间？`)) {
                  clearAllSegments();
                }
              }}
              className="h-7 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2 text-[var(--danger-fg)] hover:bg-[var(--danger-bg-hover)] disabled:opacity-40"
            >
              清空
            </button>
          )}

          <button
            type="button"
            disabled={disabled || items.length === 0 || isSaving}
            title={disabled ? disabledReason : undefined}
            onClick={onExportAll}
            className="h-7 inline-flex items-center gap-1 rounded-md bg-[var(--primary-bg)] px-2.5 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] disabled:opacity-40"
          >
            <Scissors className="h-3.5 w-3.5" />
            导出全部
          </button>
        </div>
      </div>

      {/* Region List (flows naturally inside independent right rail scroll) */}
      {items.length === 0 ? (
        <div className="py-6 px-4 text-center text-[var(--faint)] leading-relaxed">
          {disabled
            ? disabledReason || "请先完成 AI 识别后启用切片功能。"
            : "暂无剪辑区间。请在左侧剪辑轨道双击或拖拽新建，或使用 AI 自动生成。"}
        </div>
      ) : (
          <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[var(--rule)]">
          {items.map((seg, idx) => {
            const color = getClipColor(idx);
            const isActive = activeKey === seg.clientKey;
            const isSelected = selectedKeys.includes(seg.clientKey);
            const spanMs = Math.max(0, seg.end_ms - seg.start_ms);

            return (
              <div
                key={seg.clientKey}
                onClick={(e) => selectSegment(seg.clientKey, e.ctrlKey || e.metaKey || e.shiftKey)}
                className={`px-3 py-2.5 space-y-1.5 cursor-pointer transition-colors ${
                  isActive
                    ? "bg-[var(--active)]"
                    : isSelected
                      ? "bg-[var(--info-bg)]"
                      : "hover:bg-[var(--surface)]"
                }`}
              >
                {/* Line 1: Color marker, index, editable title, exported badge & row actions */}
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-1 h-4 rounded-full shrink-0"
                    style={{ backgroundColor: color }}
                  />
                  <span className="text-[11px] text-[var(--faint)] tabular-nums shrink-0 w-4">
                    {seg.sort_order}
                  </span>
                  <input
                    type="text"
                    value={seg.title}
                    disabled={disabled}
                    onClick={(e) => {
                      e.stopPropagation();
                      selectSegment(seg.clientKey, false);
                    }}
                    onChange={(e) => commitUpdate(seg.clientKey, { title: e.target.value })}
                    aria-label={`片段 ${seg.sort_order} 名称`}
                    className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-xs font-medium text-[var(--text)] hover:border-[var(--control)] focus:border-[var(--accent)] focus:bg-[var(--surface)] focus:outline-none disabled:opacity-50"
                  />

                  {seg.is_exported && (
                    <span className="rounded bg-[var(--ok-bg)] border border-[var(--ok-border)] px-1.5 py-0.5 text-[11px] text-[var(--ok-fg)] shrink-0">
                      已导出
                    </span>
                  )}

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        selectSegment(seg.clientKey, false);
                        onPlayRange(seg.start_ms, seg.end_ms);
                      }}
                      title="试听此区间"
                      aria-label="试听此区间"
                      className="h-6 w-6 inline-flex items-center justify-center rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] hover:bg-[var(--raised)] disabled:opacity-40"
                    >
                      <Play className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        selectSegment(seg.clientKey, false);
                        onExportSingle(seg.clientKey);
                      }}
                      title="仅导出此片段"
                      aria-label="仅导出此片段"
                      className="h-6 w-6 inline-flex items-center justify-center rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--ok-fg)] hover:bg-[var(--raised)] disabled:opacity-40"
                    >
                      <Scissors className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteSegment(seg.clientKey);
                      }}
                      title="删除此区间"
                      aria-label="删除此区间"
                      className="h-6 w-6 inline-flex items-center justify-center rounded border border-[var(--border)] bg-[var(--surface)] text-[var(--danger-fg)] hover:bg-[var(--raised)] disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Line 2: Clickable time range (seeks on click) + right-aligned duration */}
                <div className="flex items-center justify-between pl-6 text-[11px] tabular-nums">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      selectSegment(seg.clientKey, false);
                      onSeek(seg.start_ms / 1000);
                    }}
                    className="text-[var(--muted)] hover:text-[var(--text)] whitespace-nowrap"
                    title="点击跳转到此区间起点"
                  >
                    {formatDuration(seg.start_ms)} – {formatDuration(seg.end_ms)}
                  </button>
                  <span className="text-[var(--faint)]">{formatDuration(spanMs)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
