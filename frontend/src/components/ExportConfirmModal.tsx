import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Scissors, X } from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { ExportPreviewRequest } from "@/api/types";
import { formatDuration } from "@/lib/format";

interface ExportConfirmModalProps {
  projectId: number;
  segmentIds?: number[];
  onClose: () => void;
  onExportStarted: (jobId: number) => void;
}

export function ExportConfirmModal({
  projectId,
  segmentIds,
  onClose,
  onExportStarted,
}: ExportConfirmModalProps) {
  const [exportMode, setExportMode] = useState<"encode" | "copy" | "audio_only">("encode");
  const [videoCodec, setVideoCodec] = useState("h264");
  const [audioCodec, setAudioCodec] = useState("aac");
  const [crf, setCrf] = useState(20);
  const [conflictPolicy, setConflictPolicy] = useState<"rename" | "overwrite" | "skip">("rename");
  const [subfolder, setSubfolder] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const previewPayload: ExportPreviewRequest = {
    segment_ids: segmentIds,
    export_mode: exportMode,
    video_codec: videoCodec,
    audio_codec: audioCodec,
    crf,
    conflict_policy: conflictPolicy,
    output_subfolder: subfolder.trim() || undefined,
  };

  const { data: preview, isLoading, error } = useQuery({
    queryKey: ["export-preview", projectId, previewPayload],
    queryFn: () => api.previewExport(projectId, previewPayload),
  });

  const exportMutation = useMutation({
    mutationFn: () =>
      api.createExportJob(projectId, {
        ...previewPayload,
        output_subfolder: preview?.output_subfolder || previewPayload.output_subfolder,
        confirmed_by_user: true,
      }),
    onSuccess: (job) => {
      onExportStarted(job.id);
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiError ? err.message : "提交导出任务失败");
    },
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-lg border border-[#2a3145] bg-[#13161f] shadow-2xl">
        <div className="px-5 py-3.5 border-b border-[#232838] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Scissors className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">确认切片并导出至目录 B</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">导出模式</label>
              <select
                value={exportMode}
                onChange={(e) => setExportMode(e.target.value as typeof exportMode)}
                className="w-full rounded border border-[#2a3145] bg-[#0b0d12] px-2.5 py-1.5 text-slate-200"
              >
                <option value="encode">高质量重编码（帧级精确）</option>
                <option value="copy">快速流复制（无重编码）</option>
                <option value="audio_only">仅导出纯音频</option>
              </select>
            </div>

            {exportMode === "encode" && (
              <div>
                <label className="block text-slate-400 mb-1">视频编码 / 质量 (CRF/CQ)</label>
                <div className="flex gap-2">
                  <select
                    value={videoCodec}
                    onChange={(e) => setVideoCodec(e.target.value)}
                    className="flex-1 rounded border border-[#2a3145] bg-[#0b0d12] px-2 py-1.5 text-slate-200"
                  >
                    <option value="h264">H.264 (高兼容)</option>
                    <option value="h265">H.265 / HEVC</option>
                  </select>
                  <input
                    type="number"
                    min={12}
                    max={36}
                    value={crf}
                    onChange={(e) => setCrf(Number(e.target.value))}
                    className="w-16 rounded border border-[#2a3145] bg-[#0b0d12] px-2 py-1.5 text-slate-200 tabular-nums"
                  />
                </div>
              </div>
            )}

            {exportMode === "audio_only" && (
              <div>
                <label className="block text-slate-400 mb-1">音频格式</label>
                <select
                  value={audioCodec}
                  onChange={(e) => setAudioCodec(e.target.value)}
                  className="w-full rounded border border-[#2a3145] bg-[#0b0d12] px-2.5 py-1.5 text-slate-200"
                >
                  <option value="aac">AAC (.m4a)</option>
                  <option value="mp3">MP3 (.mp3)</option>
                  <option value="flac">FLAC (.flac)</option>
                </select>
              </div>
            )}

            <div>
              <label className="block text-slate-400 mb-1">同名文件冲突策略</label>
              <select
                value={conflictPolicy}
                onChange={(e) => setConflictPolicy(e.target.value as typeof conflictPolicy)}
                className="w-full rounded border border-[#2a3145] bg-[#0b0d12] px-2.5 py-1.5 text-slate-200"
              >
                <option value="rename">自动编号重命名</option>
                <option value="skip">跳过同名文件</option>
                <option value="overwrite">覆盖导出目标</option>
              </select>
            </div>

            <div className="sm:col-span-2 md:col-span-3">
              <label className="block text-slate-400 mb-1">
                目录 B 导出分组子目录（留空则按当前时间自动命名组文件夹）
              </label>
              <input
                type="text"
                value={subfolder}
                onChange={(e) => setSubfolder(e.target.value)}
                placeholder={preview?.output_subfolder ?? "例如：20261128_140000_歌回"}
                className="w-full rounded border border-[#2a3145] bg-[#0b0d12] px-3 py-1.5 text-slate-200 placeholder-slate-500"
              />
            </div>
          </div>

          {preview?.keyframe_warning && (
            <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-200 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{preview.keyframe_warning}</span>
            </div>
          )}

          {error && (
            <div className="rounded border border-rose-800 bg-rose-950/60 px-3 py-2 text-rose-200">
              {error instanceof ApiError ? error.message : "预览生成失败，请确认存在有效片段。"}
            </div>
          )}
          {errorMsg && (
            <div className="rounded border border-rose-800 bg-rose-950/60 px-3 py-2 text-rose-200">
              {errorMsg}
            </div>
          )}

          <div className="rounded border border-[#232838] bg-[#0b0d12] overflow-hidden">
            <div className="px-3 py-2 border-b border-[#232838] flex items-center justify-between text-slate-300">
              <span>待导出片段明细 ({preview?.items.length ?? 0} 个)</span>
              <span className="font-mono text-slate-400">
                视频 {preview?.video_codec ?? videoCodec} / 音频 {preview?.audio_codec ?? audioCodec}
              </span>
            </div>
            {isLoading ? (
              <div className="p-4 text-slate-400">生成预览清单...</div>
            ) : (
              <div className="max-h-56 overflow-y-auto divide-y divide-[#1a1f2c]">
                {(preview?.items ?? []).map((item, idx) => (
                  <div key={item.edit_segment_id} className="px-3 py-2 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-slate-200 font-medium truncate">
                        {idx + 1}. {item.title}
                        {item.conflict_exists && (
                          <span className="ml-2 text-[10px] text-amber-300">[存在同名]</span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-slate-400 truncate">
                        目录 B / {item.relative_output_path}
                      </div>
                    </div>
                    <div className="text-right font-mono text-slate-300 tabular-nums shrink-0">
                      <div>
                        {formatDuration(item.start_ms)} – {formatDuration(item.end_ms)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        时长 {formatDuration(item.duration_ms)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[#232838] flex items-center justify-between text-xs">
          <span className="text-slate-400">不会修改或覆盖原始录制文件（目录 A 只读）</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-[#2a3145] px-3 py-1.5 text-slate-300 hover:bg-[#1a202e]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!preview || preview.items.length === 0 || exportMutation.isPending}
              onClick={() => exportMutation.mutate()}
              className="inline-flex items-center gap-1.5 rounded bg-emerald-500 px-4 py-1.5 font-medium text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
            >
              <CheckCircle2 className="h-4 w-4" />
              {exportMutation.isPending ? "派发任务中..." : `确认开始导出 (${preview?.items.length ?? 0})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
