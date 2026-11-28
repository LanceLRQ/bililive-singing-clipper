import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Scissors, X } from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { ExportPreviewRequest } from "@/api/types";
import { DesktopDirectoryAction } from "@/components/DesktopDirectoryAction";
import { useDesktopDirectory } from "@/lib/desktopQueries";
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
  const directory = useDesktopDirectory("export");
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
    enabled: directory.ready,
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
  const needsDirectory = directory.path !== undefined && (
    directory.path === "" || error?.message.includes("尚未配置切片目录") || errorMsg?.includes("尚未配置切片目录")
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-4">
      <div className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-lg border border-[var(--control)] bg-[var(--surface)]">
        <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Scissors className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text)]">确认切片并导出至切片目录</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭导出弹窗"
            className="rounded p-1 text-[var(--faint)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {directory.error && <p role="alert" className="text-[var(--danger-fg)]">{directory.error.message}</p>}
          {needsDirectory && (
            <DesktopDirectoryAction kind="export" path={null} onSelected={() => setErrorMsg(null)} />
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[var(--muted)] mb-1">导出模式</label>
              <select
                value={exportMode}
                onChange={(e) => setExportMode(e.target.value as typeof exportMode)}
                className="h-8 w-full rounded border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[var(--text)]"
              >
                <option value="encode">高质量重编码（帧级精确）</option>
                <option value="copy">快速流复制（无重编码）</option>
                <option value="audio_only">仅导出纯音频</option>
              </select>
            </div>

            {exportMode === "encode" && (
              <div>
                <label className="block text-[var(--muted)] mb-1">视频编码 / 质量 (CRF/CQ)</label>
                <div className="flex gap-2">
                  <select
                    value={videoCodec}
                    onChange={(e) => setVideoCodec(e.target.value)}
                    className="h-8 flex-1 rounded border border-[var(--control)] bg-[var(--ground)] px-2 text-[var(--text)]"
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
                    className="h-8 w-16 rounded border border-[var(--control)] bg-[var(--ground)] px-2 text-[var(--text)] tabular-nums"
                  />
                </div>
              </div>
            )}

            {exportMode === "audio_only" && (
              <div>
                <label className="block text-[var(--muted)] mb-1">音频格式</label>
                <select
                  value={audioCodec}
                  onChange={(e) => setAudioCodec(e.target.value)}
                  className="h-8 w-full rounded border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[var(--text)]"
                >
                  <option value="aac">AAC (.m4a)</option>
                  <option value="mp3">MP3 (.mp3)</option>
                  <option value="flac">FLAC (.flac)</option>
                </select>
              </div>
            )}

            <div>
              <label className="block text-[var(--muted)] mb-1">同名文件冲突策略</label>
              <select
                value={conflictPolicy}
                onChange={(e) => setConflictPolicy(e.target.value as typeof conflictPolicy)}
                className="h-8 w-full rounded border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[var(--text)]"
              >
                <option value="rename">自动编号重命名</option>
                <option value="skip">跳过同名文件</option>
                <option value="overwrite">覆盖导出目标</option>
              </select>
            </div>

            <div className="sm:col-span-2 md:col-span-3">
              <label className="block text-[var(--muted)] mb-1">
                切片目录导出分组子目录（留空则按当前时间自动命名组文件夹）
              </label>
              <input
                type="text"
                value={subfolder}
                onChange={(e) => setSubfolder(e.target.value)}
                placeholder={preview?.output_subfolder ?? "例如：20261128_140000_歌回"}
                className="h-8 w-full rounded border border-[var(--control)] bg-[var(--ground)] px-3 text-[var(--text)] placeholder-[var(--faint)]"
              />
            </div>
          </div>

          {preview?.keyframe_warning && (
            <div className="rounded border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[var(--warn-fg)] flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{preview.keyframe_warning}</span>
            </div>
          )}

          {error && (
            <div className="rounded border border-[var(--danger-border)] bg-[var(--danger-surface)] px-3 py-2 text-[var(--danger-fg)]">
              {error instanceof ApiError ? error.message : "预览生成失败，请确认存在有效片段。"}
            </div>
          )}
          {errorMsg && (
            <div className="rounded border border-[var(--danger-border)] bg-[var(--danger-surface)] px-3 py-2 text-[var(--danger-fg)]">
              {errorMsg}
            </div>
          )}

          <div className="rounded border border-[var(--border)] bg-[var(--ground)] overflow-hidden">
            <div className="px-3 py-2 border-b border-[var(--border)] flex items-center justify-between text-[var(--text)]">
              <span className="tabular-nums">待导出片段明细 ({preview?.items.length ?? 0} 个)</span>
              <span className="text-[var(--faint)] tabular-nums">
                视频 {preview?.video_codec ?? videoCodec} / 音频 {preview?.audio_codec ?? audioCodec}
              </span>
            </div>
            {isLoading ? (
              <div className="p-4 text-[var(--faint)]">生成预览清单...</div>
            ) : (
              <div className="max-h-56 overflow-y-auto divide-y divide-[var(--rule)]">
                {(preview?.items ?? []).map((item, idx) => (
                  <div key={item.edit_segment_id} className="px-3 py-2 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[var(--text)] font-medium truncate">
                        {idx + 1}. {item.title}
                        {item.conflict_exists && (
                          <span className="ml-2 text-[11px] text-[var(--warn-fg)]">[存在同名]</span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--faint)] truncate">
                        切片目录 / {item.relative_output_path}
                      </div>
                    </div>
                    <div className="text-right text-[var(--muted)] tabular-nums shrink-0">
                      <div>
                        {formatDuration(item.start_ms)} – {formatDuration(item.end_ms)}
                      </div>
                      <div className="text-[11px] text-[var(--faint)]">
                        时长 {formatDuration(item.duration_ms)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[var(--border)] flex items-center justify-between text-xs">
          <span className="text-[var(--faint)]">不会修改或覆盖原始录制文件（录制目录只读）</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[var(--text)] hover:bg-[var(--active)]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={needsDirectory || !directory.ready || !preview || preview.items.length === 0 || exportMutation.isPending}
              onClick={() => exportMutation.mutate()}
              className="h-8 inline-flex items-center gap-1.5 rounded-md bg-[var(--primary-bg)] px-4 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] disabled:opacity-40 tabular-nums"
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
