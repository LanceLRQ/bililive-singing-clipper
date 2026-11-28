import {
  Copy,
  Crosshair,
  Play,
  Plus,
  Scissors,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
} from "lucide-react";
import {
  formatDuration,
  formatTimeInput,
  parseTimestampInput,
} from "@/lib/format";
import { useTimelineStore, type EditableSegment } from "@/store/timelineStore";

interface ClipEditorPanelProps {
  activeSegment: EditableSegment | null;
  activeColor: string;
  currentTimeSec: number;
  durationSec: number;
  isPreviewing: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onSeek: (timeSec: number) => void;
  onPlayRange: (startMs: number, endMs: number) => void;
  onStopPreview: () => void;
  onExportSingle: (clientKey: string) => void;
}

export function ClipEditorPanel({
  activeSegment,
  activeColor,
  currentTimeSec,
  durationSec,
  isPreviewing,
  disabled = false,
  disabledReason,
  onSeek,
  onPlayRange,
  onStopPreview,
  onExportSingle,
}: ClipEditorPanelProps) {
  const {
    addSegment,
    commitUpdate,
    duplicateSegment,
    deleteSegment,
    splitAt,
    stepSelection,
  } = useTimelineStore();

  const durationMs = Math.max(0, Math.round(durationSec * 1000));
  const currentMs = Math.max(0, Math.round(currentTimeSec * 1000));

  const commitBoundaryInput = (
    seg: EditableSegment,
    field: "start_ms" | "end_ms",
    raw: string
  ) => {
    const parsedSec = parseTimestampInput(raw);
    if (parsedSec === null) return;
    const ms = Math.max(0, Math.round(parsedSec * 1000));
    const bounded = durationMs > 0 ? Math.min(durationMs, ms) : ms;
    if (field === "start_ms" && bounded <= seg.end_ms - 1000) {
      commitUpdate(seg.clientKey, { start_ms: bounded });
    } else if (field === "end_ms" && bounded >= seg.start_ms + 1000) {
      commitUpdate(seg.clientKey, { end_ms: bounded });
    }
  };

  const nudgeBoundary = (
    seg: EditableSegment,
    field: "start_ms" | "end_ms",
    deltaMs: number
  ) => {
    if (field === "start_ms") {
      const next = Math.max(0, Math.min(seg.end_ms - 1000, seg.start_ms + deltaMs));
      commitUpdate(seg.clientKey, { start_ms: next });
      onSeek(next / 1000);
    } else {
      const ceiling = durationMs > 0 ? durationMs : seg.end_ms + Math.max(0, deltaMs);
      const next = Math.min(ceiling, Math.max(seg.start_ms + 1000, seg.end_ms + deltaMs));
      commitUpdate(seg.clientKey, { end_ms: next });
      onSeek(Math.max(seg.start_ms, next - 2000) / 1000);
    }
  };

  const handlePlayStepped = (delta: -1 | 1) => {
    const target = stepSelection(delta);
    if (target) {
      onPlayRange(target.start_ms, target.end_ms);
    }
  };

  if (disabled || !activeSegment) {
    return (
      <div className="h-[396px] shrink-0 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--ground)] p-3.5 space-y-3 text-xs flex flex-col justify-center">
        <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
          <h3 className="text-[13px] font-semibold text-[var(--text)]">剪辑框</h3>
          <span className="text-[11px] text-[var(--faint)]">
            {disabled ? "需先分析" : "未选中区间"}
          </span>
        </div>

        <div className="py-5 flex flex-col items-center justify-center gap-3 text-center">
          <p className="text-xs text-[var(--faint)] leading-relaxed">
            {disabled
              ? disabledReason || "请先完成 AI 识别后启用切片功能。"
              : "在左侧剪辑轨道或下方列表中选择一个区间，或直接从当前播放头创建。"}
          </p>
          <button
            type="button"
            disabled={disabled || durationMs <= 0}
            title={disabled ? disabledReason : undefined}
            onClick={() => {
              if (disabled) return;
              const span = Math.min(60_000, Math.max(15_000, Math.round(durationMs * 0.04)));
              const end = Math.min(durationMs, currentMs + span);
              const start = end <= currentMs + 1000 ? Math.max(0, end - span) : currentMs;
              if (end > start) addSegment(start, end);
            }}
            className="h-8 inline-flex items-center gap-1.5 rounded-md bg-[var(--primary-bg)] px-3 text-xs font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" /> 在当前位置新增区间
          </button>
        </div>
      </div>
    );
  }

  const clipSpanMs = Math.max(0, activeSegment.end_ms - activeSegment.start_ms);

  return (
    <div className="h-[396px] shrink-0 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--ground)] p-3.5 space-y-3 text-xs">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="inline-block h-3 w-3 rounded-sm shrink-0"
            style={{ backgroundColor: activeColor }}
          />
          <h3 className="text-[13px] font-semibold text-[var(--text)] truncate">
            剪辑框 · #{activeSegment.sort_order}
          </h3>
        </div>
        <span className="text-[var(--accent)] tabular-nums shrink-0 font-medium">
          时长 {formatDuration(clipSpanMs)}
        </span>
      </div>

      {/* Segment Title */}
      <div className="space-y-1">
        <label className="block text-[11px] text-[var(--faint)]">片段名称（导出文件名）</label>
        <input
          type="text"
          value={activeSegment.title}
          onChange={(e) => commitUpdate(activeSegment.clientKey, { title: e.target.value })}
          placeholder="输入歌曲或片段名称"
          className="h-8 w-full rounded-md border border-[var(--control)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text)] placeholder-[var(--faint)] focus:border-[var(--accent)] focus:outline-none"
        />
      </div>

      {/* Stacked Start & End Time Rows (fits narrow vertical rail cleanly) */}
      <div className="space-y-2">
        <div className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-2.5 space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[var(--muted)]">起点时间</span>
            <button
              type="button"
              onClick={() => onSeek(activeSegment.start_ms / 1000)}
              className="text-[var(--info-fg)] hover:underline"
            >
              定位
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              key={`start-${activeSegment.clientKey}-${activeSegment.start_ms}`}
              type="text"
              defaultValue={formatTimeInput(activeSegment.start_ms)}
              onBlur={(e) => commitBoundaryInput(activeSegment, "start_ms", e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  commitBoundaryInput(activeSegment, "start_ms", e.currentTarget.value);
                  e.currentTarget.blur();
                }
              }}
              aria-label="起点时间"
              className="h-7 min-w-0 flex-1 rounded border border-[var(--control)] bg-[var(--ground)] px-2 text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              disabled={currentMs >= activeSegment.end_ms - 1000}
              onClick={() => commitUpdate(activeSegment.clientKey, { start_ms: currentMs })}
              className="h-7 inline-flex items-center gap-1 rounded border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40 shrink-0"
              title="将当前播放头设为起点 (I)"
            >
              <Crosshair className="h-3 w-3" /> 标记
            </button>
            <button
              type="button"
              onClick={() => nudgeBoundary(activeSegment, "start_ms", -1000)}
              className="h-7 rounded border border-[var(--border)] px-2 text-[11px] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)] shrink-0"
            >
              -1s
            </button>
            <button
              type="button"
              onClick={() => nudgeBoundary(activeSegment, "start_ms", 1000)}
              className="h-7 rounded border border-[var(--border)] px-2 text-[11px] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)] shrink-0"
            >
              +1s
            </button>
          </div>
        </div>

        <div className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-2.5 space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[var(--muted)]">终点时间</span>
            <button
              type="button"
              onClick={() => onSeek(activeSegment.end_ms / 1000)}
              className="text-[var(--info-fg)] hover:underline"
            >
              定位
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              key={`end-${activeSegment.clientKey}-${activeSegment.end_ms}`}
              type="text"
              defaultValue={formatTimeInput(activeSegment.end_ms)}
              onBlur={(e) => commitBoundaryInput(activeSegment, "end_ms", e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  commitBoundaryInput(activeSegment, "end_ms", e.currentTarget.value);
                  e.currentTarget.blur();
                }
              }}
              aria-label="终点时间"
              className="h-7 min-w-0 flex-1 rounded border border-[var(--control)] bg-[var(--ground)] px-2 text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              disabled={currentMs <= activeSegment.start_ms + 1000}
              onClick={() => commitUpdate(activeSegment.clientKey, { end_ms: currentMs })}
              className="h-7 inline-flex items-center gap-1 rounded border border-[var(--control)] bg-[var(--raised)] px-2 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40 shrink-0"
              title="将当前播放头设为终点 (O)"
            >
              <Crosshair className="h-3 w-3" /> 标记
            </button>
            <button
              type="button"
              onClick={() => nudgeBoundary(activeSegment, "end_ms", -1000)}
              className="h-7 rounded border border-[var(--border)] px-2 text-[11px] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)] shrink-0"
            >
              -1s
            </button>
            <button
              type="button"
              onClick={() => nudgeBoundary(activeSegment, "end_ms", 1000)}
              className="h-7 rounded border border-[var(--border)] px-2 text-[11px] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)] shrink-0"
            >
              +1s
            </button>
          </div>
        </div>
      </div>

      {/* Preview Controls */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => handlePlayStepped(-1)}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-[var(--control)] bg-[var(--raised)] text-[var(--text)] hover:bg-[var(--active)]"
          title="上一段 ([)"
          aria-label="上一段"
        >
          <SkipBack className="h-3.5 w-3.5" />
        </button>

        {isPreviewing ? (
          <button
            type="button"
            onClick={onStopPreview}
            className="h-7 inline-flex items-center gap-1 rounded-md bg-[var(--negative)] px-3 font-medium text-white hover:brightness-110"
          >
            <Square className="h-3 w-3 fill-current" /> 停止试听
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onPlayRange(activeSegment.start_ms, activeSegment.end_ms)}
            className="h-7 inline-flex items-center gap-1 rounded-md bg-[var(--primary-bg)] px-3 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)]"
          >
            <Play className="h-3 w-3 fill-current" /> 试听区间
          </button>
        )}

        <button
          type="button"
          onClick={() => handlePlayStepped(1)}
          className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-[var(--control)] bg-[var(--raised)] text-[var(--text)] hover:bg-[var(--active)]"
          title="下一段 (])"
          aria-label="下一段"
        >
          <SkipForward className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() =>
            onPlayRange(
              Math.max(0, activeSegment.start_ms - 2000),
              Math.min(activeSegment.end_ms, activeSegment.start_ms + 4000)
            )
          }
          className="h-7 rounded-md border border-[var(--control)] bg-[var(--surface)] px-2.5 text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]"
          title="试听起点前 2s 至后 4s"
        >
          开头
        </button>
        <button
          type="button"
          onClick={() =>
            onPlayRange(
              Math.max(activeSegment.start_ms, activeSegment.end_ms - 4000),
              durationMs > 0
                ? Math.min(durationMs, activeSegment.end_ms + 2000)
                : activeSegment.end_ms + 2000
            )
          }
          className="h-7 rounded-md border border-[var(--control)] bg-[var(--surface)] px-2.5 text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]"
          title="试听终点前 4s 至后 2s"
        >
          结尾
        </button>
      </div>

      {/* Footer Actions */}
      <div className="pt-2.5 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => splitAt(activeSegment.clientKey, currentMs)}
            className="h-7 inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--surface)] px-2 text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]"
            title="在当前播放头拆分 (S)"
          >
            <Scissors className="h-3 w-3" /> 拆分
          </button>
          <button
            type="button"
            onClick={() => duplicateSegment(activeSegment.clientKey)}
            className="h-7 inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--surface)] px-2 text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]"
          >
            <Copy className="h-3 w-3" /> 复制
          </button>
          <button
            type="button"
            onClick={() => deleteSegment(activeSegment.clientKey)}
            className="h-7 inline-flex items-center gap-1 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2 text-[var(--danger-fg)] hover:bg-[var(--danger-bg-hover)]"
          >
            <Trash2 className="h-3 w-3" /> 删除
          </button>
        </div>

        <button
          type="button"
          onClick={() => onExportSingle(activeSegment.clientKey)}
          className="h-7 inline-flex items-center gap-1 rounded-md border border-[var(--ok-border)] bg-[var(--ok-bg)] px-2.5 font-medium text-[var(--ok-fg)] hover:bg-[var(--ok-bg-hover)]"
        >
          <Scissors className="h-3.5 w-3.5" /> 导出此片段
        </button>
      </div>
    </div>
  );
}
