import { Check, Play, Trash2, XCircle } from "lucide-react";
import type { DetectionSegment } from "@/api/types";
import {
  formatDuration,
  formatTimeInput,
  parseTimestampInput,
  SEGMENT_LABEL_META,
} from "@/lib/format";
import { useTimelineStore, type EditableSegment } from "@/store/timelineStore";

interface SegmentListTableProps {
  detections: DetectionSegment[];
  onPlayRange: (startMs: number, endMs: number) => void;
}

export function SegmentListTable({ detections, onPlayRange }: SegmentListTableProps) {
  const {
    items,
    activeKey,
    selectedKeys,
    selectSegment,
    commitUpdate,
    toggleConfirm,
    toggleFalsePositive,
    deleteSegment,
  } = useTimelineStore();

  const detById = new Map(detections.map((d) => [d.id, d]));

  const commitTimestamp = (seg: EditableSegment, field: "start_ms" | "end_ms", raw: string) => {
    const parsedSec = parseTimestampInput(raw);
    if (parsedSec === null) return;
    const ms = Math.round(parsedSec * 1000);
    if (field === "start_ms" && ms < seg.end_ms) {
      commitUpdate(seg.clientKey, { start_ms: ms });
    } else if (field === "end_ms" && ms > seg.start_ms) {
      commitUpdate(seg.clientKey, { end_ms: ms });
    }
  };

  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-[#232838] bg-[#13161f] p-6 text-center text-xs text-slate-400">
        暂无候选切片区间。可点击「开始 AI 识别」自动检测唱歌段落，或双击时间轴手动添加。
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-[#232838] bg-[#13161f] overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="border-b border-[#232838] bg-[#10131b] text-slate-400">
          <tr>
            <th className="px-3 py-2 font-medium">#</th>
            <th className="px-3 py-2 font-medium">片段名称 / 类型</th>
            <th className="px-3 py-2 font-medium">开始时间</th>
            <th className="px-3 py-2 font-medium">结束时间</th>
            <th className="px-3 py-2 font-medium">时长</th>
            <th className="px-3 py-2 font-medium">置信度</th>
            <th className="px-3 py-2 font-medium">标记状态</th>
            <th className="px-3 py-2 font-medium text-right">操作</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#1e2333]">
          {items.map((seg) => {
            const isActive = activeKey === seg.clientKey;
            const isSelected = selectedKeys.includes(seg.clientKey);
            const linkedDet = seg.source_detection_id ? detById.get(seg.source_detection_id) : undefined;
            const meta = SEGMENT_LABEL_META[seg.label] ?? SEGMENT_LABEL_META.unknown;

            return (
              <tr
                key={seg.clientKey}
                onClick={(e) => selectSegment(seg.clientKey, e.ctrlKey || e.metaKey || e.shiftKey)}
                className={`cursor-pointer transition-colors ${
                  isActive
                    ? "bg-amber-500/10"
                    : isSelected
                      ? "bg-sky-500/10"
                      : "hover:bg-[#191d29]"
                } ${seg.is_false_positive ? "opacity-50" : ""}`}
              >
                <td className="px-3 py-2 font-mono text-slate-400 tabular-nums">{seg.sort_order}</td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={seg.title}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => commitUpdate(seg.clientKey, { title: e.target.value })}
                      className="w-40 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-slate-100 hover:border-[#2a3145] focus:border-amber-500 focus:bg-[#0b0d12] focus:outline-none"
                    />
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] ${meta.badgeClass}`}>
                      {meta.label}
                    </span>
                  </div>
                </td>
                <td className="px-3 py-2">
                  <input
                    key={`s-${seg.clientKey}-${seg.start_ms}`}
                    type="text"
                    defaultValue={formatTimeInput(seg.start_ms)}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={(e) => commitTimestamp(seg, "start_ms", e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        commitTimestamp(seg, "start_ms", e.currentTarget.value);
                        e.currentTarget.blur();
                      }
                    }}
                    className="w-20 rounded border border-[#2a3145] bg-[#0b0d12] px-1.5 py-0.5 font-mono text-slate-200 tabular-nums focus:border-amber-500 focus:outline-none"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    key={`e-${seg.clientKey}-${seg.end_ms}`}
                    type="text"
                    defaultValue={formatTimeInput(seg.end_ms)}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={(e) => commitTimestamp(seg, "end_ms", e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        commitTimestamp(seg, "end_ms", e.currentTarget.value);
                        e.currentTarget.blur();
                      }
                    }}
                    className="w-20 rounded border border-[#2a3145] bg-[#0b0d12] px-1.5 py-0.5 font-mono text-slate-200 tabular-nums focus:border-amber-500 focus:outline-none"
                  />
                </td>
                <td className="px-3 py-2 font-mono text-slate-300 tabular-nums whitespace-nowrap">
                  {formatDuration(seg.end_ms - seg.start_ms)}
                </td>
                <td className="px-3 py-2 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                  {linkedDet ? `${(linkedDet.confidence * 100).toFixed(0)}%` : "人工"}
                </td>
                <td className="px-3 py-2 whitespace-nowrap space-x-1">
                  {seg.is_manually_modified && (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      已调整
                    </span>
                  )}
                  {seg.is_confirmed && (
                    <span className="rounded bg-emerald-950/80 border border-emerald-700/70 px-1.5 py-0.5 text-[10px] text-emerald-300">
                      已确认
                    </span>
                  )}
                  {seg.is_false_positive && (
                    <span className="rounded bg-rose-950/80 border border-rose-700/70 px-1.5 py-0.5 text-[10px] text-rose-300">
                      误识别
                    </span>
                  )}
                  {seg.is_exported && (
                    <span className="rounded bg-indigo-950/80 border border-indigo-700/70 px-1.5 py-0.5 text-[10px] text-indigo-300">
                      已导出({seg.export_count})
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      selectSegment(seg.clientKey, false);
                      onPlayRange(seg.start_ms, seg.end_ms);
                    }}
                    title="试听此片段"
                    className="inline-flex items-center rounded border border-[#2a3145] p-1 text-amber-300 hover:bg-[#1e2638]"
                  >
                    <Play className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleConfirm(seg.clientKey);
                    }}
                    title="确认/取消确认"
                    className="inline-flex items-center rounded border border-[#2a3145] p-1 text-emerald-300 hover:bg-[#1e2638]"
                  >
                    <Check className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFalsePositive(seg.clientKey);
                    }}
                    title="标记/取消误识别"
                    className="inline-flex items-center rounded border border-[#2a3145] p-1 text-slate-300 hover:bg-[#1e2638]"
                  >
                    <XCircle className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteSegment(seg.clientKey);
                    }}
                    title="删除此切片区间"
                    className="inline-flex items-center rounded border border-[#2a3145] p-1 text-rose-300 hover:bg-[#1e2638]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
