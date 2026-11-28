import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { api } from "@/api/client";
import type { AnalysisRun } from "@/api/types";
import { formatDuration, SEGMENT_LABEL_META } from "@/lib/format";

interface AnalysisCompareModalProps {
  projectId: number;
  runs: AnalysisRun[];
  baseRunId: number;
  targetRunId: number;
  onClose: () => void;
}

export function AnalysisCompareModal({
  projectId,
  runs,
  baseRunId,
  targetRunId,
  onClose,
}: AnalysisCompareModalProps) {
  const [selectedBase, setSelectedBase] = useState(baseRunId);
  const [selectedTarget, setSelectedTarget] = useState(targetRunId);

  const { data, isLoading } = useQuery({
    queryKey: ["analysis-compare", projectId, selectedBase, selectedTarget],
    queryFn: () => api.compareAnalysisRuns(projectId, selectedBase, selectedTarget),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-4xl max-h-[85vh] flex flex-col rounded-lg border border-[#2a3145] bg-[#13161f] shadow-2xl">
        <div className="px-4 py-3 border-b border-[#232838] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold text-white">AI 识别版本对比</h2>
            <div className="flex items-center gap-1.5 text-xs">
              <select
                value={selectedBase}
                onChange={(e) => setSelectedBase(Number(e.target.value))}
                className="rounded border border-[#2a3145] bg-[#0b0d12] px-2 py-1 text-slate-200"
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    基准 v{r.version} ({r.model_profile})
                  </option>
                ))}
              </select>
              <span className="text-slate-500">→</span>
              <select
                value={selectedTarget}
                onChange={(e) => setSelectedTarget(Number(e.target.value))}
                className="rounded border border-[#2a3145] bg-[#0b0d12] px-2 py-1 text-slate-200"
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    目标 v{r.version} ({r.model_profile})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 text-xs">
          {isLoading || !data ? (
            <div className="py-8 text-center text-slate-400">正在加载版本对比数据...</div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="rounded border border-[#232838] bg-[#0b0d12] p-3 space-y-1">
                  <div className="text-slate-400">基准版本 v{data.base.version}</div>
                  <div className="text-white font-medium tabular-nums">
                    唱歌 {data.base.singing_count} / 清唱 {data.base.acapella_count}
                  </div>
                  <div className="text-slate-400 tabular-nums">
                    演唱总时长 {formatDuration(data.base.singing_duration_ms)}
                  </div>
                </div>
                <div className="rounded border border-[#232838] bg-[#0b0d12] p-3 space-y-1">
                  <div className="text-slate-400">目标版本 v{data.target.version}</div>
                  <div className="text-white font-medium tabular-nums">
                    唱歌 {data.target.singing_count} / 清唱 {data.target.acapella_count}
                  </div>
                  <div className="text-slate-400 tabular-nums">
                    演唱总时长 {formatDuration(data.target.singing_duration_ms)}
                  </div>
                </div>
                <div className="rounded border border-[#232838] bg-[#0b0d12] p-3 space-y-1">
                  <div className="text-slate-400">变化净值</div>
                  <div className="text-amber-300 font-medium tabular-nums">
                    候选段{" "}
                    {data.delta_singing_count >= 0
                      ? `+${data.delta_singing_count}`
                      : data.delta_singing_count}
                  </div>
                  <div className="text-slate-300 tabular-nums">
                    时长差 {data.delta_singing_duration_ms >= 0 ? "+" : "-"}
                    {formatDuration(Math.abs(data.delta_singing_duration_ms))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {[
                  { title: `v${data.base.version} 检测明细`, list: data.base_segments },
                  { title: `v${data.target.version} 检测明细`, list: data.target_segments },
                ].map((col) => (
                  <div
                    key={col.title}
                    className="rounded border border-[#232838] bg-[#0b0d12] overflow-hidden"
                  >
                    <div className="px-3 py-2 border-b border-[#232838] font-medium text-slate-200">
                      {col.title} ({col.list.length})
                    </div>
                    <div className="max-h-72 overflow-y-auto divide-y divide-[#1a1f2c]">
                      {col.list.map((seg) => {
                        const meta = SEGMENT_LABEL_META[seg.label] ?? SEGMENT_LABEL_META.unknown;
                        return (
                          <div
                            key={seg.id}
                            className="px-3 py-2 flex items-center justify-between gap-2 tabular-nums"
                          >
                            <span className="font-mono text-slate-300">
                              {formatDuration(seg.start_ms)} – {formatDuration(seg.end_ms)}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] ${meta.badgeClass}`}
                            >
                              {meta.label} {(seg.confidence * 100).toFixed(0)}%
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
