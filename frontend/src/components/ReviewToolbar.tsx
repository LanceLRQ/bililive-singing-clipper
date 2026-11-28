import {
  Check,
  CheckCheck,
  Merge,
  Play,
  Plus,
  Redo2,
  Save,
  Scissors,
  SkipBack,
  SkipForward,
  Undo2,
  XCircle,
} from "lucide-react";
import { useTimelineStore, type EditableSegment } from "@/store/timelineStore";

interface ReviewToolbarProps {
  currentTimeSec: number;
  durationSec: number;
  activeSegment: EditableSegment | null;
  onPlayRange: (startMs: number, endMs: number) => void;
  onSave: () => void;
  onConfirmAllReview: () => void;
  isSaving: boolean;
  isConfirming: boolean;
}

export function ReviewToolbar({
  currentTimeSec,
  durationSec,
  activeSegment,
  onPlayRange,
  onSave,
  onConfirmAllReview,
  isSaving,
  isConfirming,
}: ReviewToolbarProps) {
  const {
    past,
    future,
    selectedKeys,
    dirty,
    stepSelection,
    addSegment,
    commitUpdate,
    mergeSelected,
    splitAt,
    toggleConfirm,
    toggleFalsePositive,
    undo,
    redo,
  } = useTimelineStore();

  const currentMs = Math.round(currentTimeSec * 1000);
  const durationMs = Math.round(durationSec * 1000);

  const playSegment = (seg: EditableSegment | null) => {
    if (!seg) return;
    onPlayRange(seg.start_ms, seg.end_ms);
  };

  return (
    <div className="rounded-lg border border-[#232838] bg-[#13161f] p-3 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => playSegment(stepSelection(-1))}
            className="inline-flex items-center gap-1 rounded border border-[#2a3145] bg-[#161b26] px-2.5 py-1 text-slate-200 hover:bg-[#1f2636]"
          >
            <SkipBack className="h-3.5 w-3.5" /> 上一段
          </button>
          <button
            type="button"
            disabled={!activeSegment}
            onClick={() => playSegment(activeSegment)}
            className="inline-flex items-center gap-1 rounded bg-amber-500 px-2.5 py-1 font-medium text-slate-950 hover:bg-amber-400 disabled:opacity-40"
          >
            <Play className="h-3.5 w-3.5" /> 试听当前
          </button>
          <button
            type="button"
            onClick={() => playSegment(stepSelection(1))}
            className="inline-flex items-center gap-1 rounded border border-[#2a3145] bg-[#161b26] px-2.5 py-1 text-slate-200 hover:bg-[#1f2636]"
          >
            下一段 <SkipForward className="h-3.5 w-3.5" />
          </button>

          {activeSegment && (
            <>
              <button
                type="button"
                onClick={() =>
                  onPlayRange(Math.max(0, activeSegment.start_ms - 3000), activeSegment.start_ms + 4000)
                }
                className="rounded border border-[#2a3145] px-2 py-1 text-slate-300 hover:bg-[#1f2636]"
                title="试听起唱前 3s 至后 4s"
              >
                前余量试听
              </button>
              <button
                type="button"
                onClick={() =>
                  onPlayRange(
                    Math.max(activeSegment.start_ms, activeSegment.end_ms - 4000),
                    activeSegment.end_ms + 3000
                  )
                }
                className="rounded border border-[#2a3145] px-2 py-1 text-slate-300 hover:bg-[#1f2636]"
                title="试听收尾前 4s 至后 3s"
              >
                尾余量试听
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!activeSegment || currentMs >= activeSegment.end_ms - 500}
            onClick={() => activeSegment && commitUpdate(activeSegment.clientKey, { start_ms: currentMs })}
            className="rounded border border-[#2a3145] px-2 py-1 text-slate-200 hover:bg-[#1f2636] disabled:opacity-40"
          >
            设为起点 (I)
          </button>
          <button
            type="button"
            disabled={!activeSegment || currentMs <= activeSegment.start_ms + 500}
            onClick={() => activeSegment && commitUpdate(activeSegment.clientKey, { end_ms: currentMs })}
            className="rounded border border-[#2a3145] px-2 py-1 text-slate-200 hover:bg-[#1f2636] disabled:opacity-40"
          >
            设为终点 (O)
          </button>
          <button
            type="button"
            onClick={() =>
              addSegment(currentMs, Math.min(Math.max(currentMs + 20_000, 10_000), durationMs || currentMs + 20_000))
            }
            className="inline-flex items-center gap-1 rounded border border-[#2a3145] px-2 py-1 text-slate-200 hover:bg-[#1f2636]"
          >
            <Plus className="h-3.5 w-3.5" /> 新增
          </button>
          <button
            type="button"
            disabled={!activeSegment}
            onClick={() => activeSegment && splitAt(activeSegment.clientKey, currentMs)}
            className="inline-flex items-center gap-1 rounded border border-[#2a3145] px-2 py-1 text-slate-200 hover:bg-[#1f2636] disabled:opacity-40"
          >
            <Scissors className="h-3.5 w-3.5" /> 拆分 (S)
          </button>
          <button
            type="button"
            disabled={selectedKeys.length < 2}
            onClick={() => mergeSelected()}
            className="inline-flex items-center gap-1 rounded border border-[#2a3145] px-2 py-1 text-slate-200 hover:bg-[#1f2636] disabled:opacity-40"
          >
            <Merge className="h-3.5 w-3.5" /> 合并 ({selectedKeys.length})
          </button>

          {activeSegment && (
            <>
              <button
                type="button"
                onClick={() => toggleConfirm(activeSegment.clientKey)}
                className={`inline-flex items-center gap-1 rounded border px-2 py-1 ${
                  activeSegment.is_confirmed
                    ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-200"
                    : "border-[#2a3145] text-slate-200 hover:bg-[#1f2636]"
                }`}
              >
                <Check className="h-3.5 w-3.5" /> 确认 (C)
              </button>
              <button
                type="button"
                onClick={() => toggleFalsePositive(activeSegment.clientKey)}
                className={`inline-flex items-center gap-1 rounded border px-2 py-1 ${
                  activeSegment.is_false_positive
                    ? "border-rose-500/60 bg-rose-500/20 text-rose-200"
                    : "border-[#2a3145] text-slate-200 hover:bg-[#1f2636]"
                }`}
              >
                <XCircle className="h-3.5 w-3.5" /> 误判 (X)
              </button>
            </>
          )}

          <button
            type="button"
            disabled={past.length === 0}
            onClick={undo}
            title="撤销 (Ctrl/Cmd+Z)"
            className="rounded border border-[#2a3145] p-1 text-slate-300 hover:bg-[#1f2636] disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={future.length === 0}
            onClick={redo}
            title="重做 (Ctrl/Cmd+Shift+Z)"
            className="rounded border border-[#2a3145] p-1 text-slate-300 hover:bg-[#1f2636] disabled:opacity-35"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            disabled={!dirty || isSaving}
            onClick={onSave}
            className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium ${
              dirty
                ? "bg-sky-500 text-slate-950 hover:bg-sky-400"
                : "border border-[#2a3145] text-slate-400"
            } disabled:opacity-50`}
          >
            <Save className="h-3.5 w-3.5" />
            {isSaving ? "保存中..." : dirty ? "保存修改*" : "已保存"}
          </button>

          <button
            type="button"
            disabled={isConfirming}
            onClick={onConfirmAllReview}
            className="inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/20 px-2.5 py-1 text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40"
          >
            <CheckCheck className="h-3.5 w-3.5" />
            {isConfirming ? "提交中..." : "确认复核"}
          </button>
        </div>
      </div>

      <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
        <span>快捷键：`Space` 播放/暂停</span>
        <span>`[` / `]` 切换上下片段</span>
        <span>`I` / `O` 设起止</span>
        <span>`C` 确认 · `X` 误判 · `S` 拆分 · `M` 合并</span>
        <span>`Ctrl/Cmd+Z` 撤销 · `Ctrl/Cmd+Shift+Z` 重做</span>
      </div>
    </div>
  );
}
