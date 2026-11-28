import { FormEvent, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, CheckCircle2, ExternalLink, FlaskConical, Folder, FolderOpen, RotateCcw, Save, ShieldAlert } from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { SettingsData, TestRecordingPatternResponse } from "@/api/types";
import { DesktopMediaTools, DesktopModels } from "@/components/DesktopEnvironment";
import { DesktopOnboardingWizard } from "@/components/DesktopOnboardingWizard";
import { isTauriRuntime, openPathInOs, pickLocalDirectory } from "@/lib/desktop";
import { useDesktopModels } from "@/lib/desktopModels";
import { RECORDING_PATTERN_PRESETS } from "@/lib/recordingGroup";

function formatSecHint(sec?: number): string {
  const s = Number(sec);
  if (!Number.isFinite(s) || s <= 0) return "";
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return m > 0 ? `= ${m} 分 ${rem} 秒` : `= ${rem} 秒`;
}

export function SettingsPage() {
  const desktop = isTauriRuntime();
  const queryClient = useQueryClient();

  const { data: settings, isLoading, error } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });

  const { data: sys } = useQuery({
    queryKey: ["system", "status"],
    queryFn: api.systemStatus,
  });

  const [draft, setForm] = useState<Partial<SettingsData>>({});
  const [wizardStart, setWizardStart] = useState<SettingsData | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pickerKind, setPickerKind] = useState<"recording" | "export" | null>(null);
  const [pickerPath, setPickerPath] = useState<string | undefined>(undefined);
  const [samplePath, setSamplePath] = useState(RECORDING_PATTERN_PRESETS[0].samplePath);
  const [patternTestResult, setPatternTestResult] = useState<TestRecordingPatternResponse | null>(null);

  const form: Partial<SettingsData> = settings ? {
    ...settings,
    recording_dir: settings.recording_dir ?? "",
    export_dir: settings.export_dir ?? "",
    recording_filename_pattern:
      settings.recording_filename_pattern ?? RECORDING_PATTERN_PRESETS[0].filenamePattern,
    recording_dir_pattern:
      settings.recording_dir_pattern ?? RECORDING_PATTERN_PRESETS[0].dirPattern,
    ...draft,
  } : draft;

  useEffect(() => {
    if (!desktop) setForm({});
  }, [desktop, settings]);

  const modelState = useDesktopModels(desktop && !wizardStart && Boolean(settings));

  const { data: pickerData } = useQuery({
    queryKey: ["settings", "browse-roots", pickerKind, pickerPath],
    queryFn: () => api.browseAllowedRoots(pickerKind!, pickerPath),
    enabled: pickerKind !== null && Boolean(settings?.can_manage_paths),
  });

  const chooseDir = async (kind: "recording" | "export") => {
    if (!desktop) {
      setPickerKind(kind);
      setPickerPath(undefined);
      return;
    }
    const field = kind === "recording" ? "recording_dir" : "export_dir";
    try {
      const path = await pickLocalDirectory(kind === "recording" ? "选择录制目录" : "选择切片目录", form[field] || undefined);
      if (path) setForm((prev) => ({ ...prev, [field]: path }));
    } catch (error) {
      setMessage({ ok: false, text: String(error) });
    }
  };

  const validateMutation = useMutation({
    mutationFn: ({ kind, path }: { kind: "recording" | "export"; path: string }) =>
      api.validateDir(kind, path),
    onSuccess: (res) => {
      setMessage({ ok: res.valid, text: res.message });
    },
    onError: (err) => {
      setMessage({ ok: false, text: err instanceof ApiError ? err.message : "验证失败" });
    },
  });

  const testPatternMutation = useMutation({
    mutationFn: () =>
      api.testRecordingPattern({
        filename_pattern: form.recording_filename_pattern ?? "",
        dir_pattern: form.recording_dir_pattern ?? "",
        sample_path: samplePath,
      }),
    onSuccess: (res) => {
      setPatternTestResult(res);
    },
    onError: (err) => {
      setPatternTestResult({
        valid: false,
        error: err instanceof ApiError ? err.message : "测试解析失败",
        parsed: null,
      });
    },
  });

  const saveMutation = useMutation({
    scope: { id: "settings" },
    mutationFn: () => {
      const payload: Partial<SettingsData> = {
        export_subfolder_mode: form.export_subfolder_mode,
        export_naming_template: form.export_naming_template,
        export_conflict_policy: form.export_conflict_policy,
        ai_model_profile: form.ai_model_profile,
        ai_device_preference: form.ai_device_preference,
        auto_clip_min_duration_sec: Number(form.auto_clip_min_duration_sec ?? 120),
        auto_clip_max_duration_sec: Number(form.auto_clip_max_duration_sec ?? 300),
        recording_filename_pattern: form.recording_filename_pattern ?? "",
        recording_dir_pattern: form.recording_dir_pattern ?? "",
      };
      if (settings?.can_manage_paths) {
        if (!desktop || form.recording_dir !== (settings.recording_dir ?? "")) {
          payload.recording_dir = form.recording_dir;
        }
        if (!desktop || form.export_dir !== (settings.export_dir ?? "")) {
          payload.export_dir = form.export_dir;
        }
        if (desktop) {
          payload.hf_endpoint = form.hf_endpoint?.trim();
          payload.ffmpeg_path = form.ffmpeg_path?.trim();
          // 只改 FFmpeg 时，让后端发现同目录的 FFprobe。
          if (draft.ffmpeg_path === undefined || draft.ffprobe_path !== undefined) {
            payload.ffprobe_path = form.ffprobe_path?.trim();
          }
        }
      }
      return api.updateSettings(payload);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(["settings"], updated);
      setForm({});
      queryClient.invalidateQueries({ queryKey: ["files"] });
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard", "summary"] });
      if (desktop) {
        queryClient.invalidateQueries({ queryKey: ["system", "status"] });
        queryClient.invalidateQueries({ queryKey: ["system", "models"] });
      }
      setMessage({ ok: true, text: "系统设置已保存并生效。" });
    },
    onError: (err) => {
      setMessage({ ok: false, text: err instanceof ApiError ? err.message : "保存失败" });
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    const minSec = Number(form.auto_clip_min_duration_sec ?? 120);
    const maxSec = Number(form.auto_clip_max_duration_sec ?? 300);
    if (!Number.isFinite(minSec) || minSec < 30 || minSec > 3600) {
      setMessage({ ok: false, text: "自动剪辑最小时长需在 30 至 3600 秒之间。" });
      return;
    }
    if (!Number.isFinite(maxSec) || maxSec < 60 || maxSec > 7200) {
      setMessage({ ok: false, text: "自动剪辑最大时长需在 60 至 7200 秒之间。" });
      return;
    }
    if (maxSec < minSec) {
      setMessage({ ok: false, text: "自动剪辑最大时长不能小于最小时长。" });
      return;
    }
    saveMutation.mutate();
  };

  if (error) return <div role="alert" className="p-6 text-sm text-[var(--danger-fg)]">{error.message}</div>;
  if (isLoading || !settings) {
    return <div className="p-6 text-sm text-[var(--faint)]">正在加载配置...</div>;
  }

  return (
    <div className="space-y-5 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">系统设置</h1>
          <p className="text-[13px] text-[var(--faint)] mt-0.5">
            {desktop
              ? "在桌面端可直接选择电脑上的任意录制目录（只读）与切片导出目录，配置将永久保存在本地数据库。"
              : "录制目录（只读源）与切片目录（输出目标）仅限管理员在允许根目录内配置。"}
          </p>
        </div>
        {desktop && settings.can_manage_paths && (
          <button
            type="button"
            onClick={() => setWizardStart(settings)}
            disabled={saveMutation.isPending}
            className="inline-flex h-9 items-center gap-2 rounded-md border border-[var(--control)] px-3 text-[13px] font-medium text-[var(--text)] hover:bg-[var(--raised)] disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" /> 重新打开环境引导
          </button>
        )}
      </div>

      {!settings.can_manage_paths && (
        <div className="rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] p-3 text-[13px] text-[var(--warn-fg)] flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          当前账号为普通操作员权限，不可查看或修改服务器目录配置。
        </div>
      )}

      {message && (
        <div
          className={`rounded-md border px-3.5 py-2.5 text-[13px] flex items-center gap-2 ${
            message.ok
              ? "border-[var(--ok-border)] bg-[var(--ok-bg)] text-[var(--ok-fg)]"
              : "border-[var(--danger-border)] bg-[var(--danger-surface)] text-[var(--danger-fg)]"
          }`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {message.text}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:items-stretch">
          {settings.can_manage_paths && (
            <section className="lg:col-span-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4">
              <h2 className="text-sm font-medium text-[var(--text)]">{desktop ? "本地目录配置" : "服务端目录配置"}</h2>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--muted)]">
                  录制目录（只读{!desktop && `，允许根：${settings.allowed_recording_roots.join(", ")}`}）
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={form.recording_dir ?? ""}
                    onChange={(e) => setForm((prev) => ({ ...prev, recording_dir: e.target.value }))}
                    className="h-9 flex-1 rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void chooseDir("recording")}
                    className="h-9 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[13px] text-[var(--text)] hover:bg-[var(--active)]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> 选择
                  </button>
                  {desktop && form.recording_dir && (
                    <button
                      type="button"
                      onClick={() => void openPathInOs(form.recording_dir ?? "").catch((err) => setMessage({ ok: false, text: String(err) }))}
                      title="在系统文件管理器中打开录制目录"
                      className="h-9 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[13px] text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> 打开
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      validateMutation.mutate({
                        kind: "recording",
                        path: form.recording_dir ?? "",
                      })
                    }
                    className="h-9 whitespace-nowrap rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[13px] text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)]"
                  >
                    校验权限
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--muted)]">
                  切片目录（可写{!desktop && `，允许根：${settings.allowed_export_roots.join(", ")}`}）
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={form.export_dir ?? ""}
                    onChange={(e) => setForm((prev) => ({ ...prev, export_dir: e.target.value }))}
                    className="h-9 flex-1 rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void chooseDir("export")}
                    className="h-9 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[13px] text-[var(--text)] hover:bg-[var(--active)]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> 选择
                  </button>
                  {desktop && form.export_dir && (
                    <button
                      type="button"
                      onClick={() => void openPathInOs(form.export_dir ?? "").catch((err) => setMessage({ ok: false, text: String(err) }))}
                      title="在系统文件管理器中打开切片目录"
                      className="h-9 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[13px] text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> 打开
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      validateMutation.mutate({
                        kind: "export",
                        path: form.export_dir ?? "",
                      })
                    }
                    className="h-9 whitespace-nowrap rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[13px] text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)]"
                  >
                    校验写入
                  </button>
                </div>
              </div>

              {pickerKind && pickerData && (
                <div className="rounded-md border border-[var(--control)] bg-[var(--ground)] p-3 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--accent)] truncate">{pickerData.current_path}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      {pickerData.parent_path && (
                        <button
                          type="button"
                          onClick={() => setPickerPath(pickerData.parent_path ?? undefined)}
                          className="h-7 inline-flex items-center gap-1 rounded border border-[var(--control)] px-2 text-[var(--muted)] hover:text-[var(--text)]"
                        >
                          <ArrowUp className="h-3 w-3" /> 上级
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setForm((prev) => ({
                            ...prev,
                            [pickerKind === "recording" ? "recording_dir" : "export_dir"]:
                              pickerData.current_path,
                          }));
                          setPickerKind(null);
                        }}
                        className="h-7 rounded bg-[var(--primary-bg)] px-2.5 font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)]"
                      >
                        使用当前目录
                      </button>
                      <button
                        type="button"
                        onClick={() => setPickerKind(null)}
                        className="text-[var(--faint)] hover:text-[var(--text)]"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-40 overflow-y-auto">
                    {pickerData.directories.map((d) => (
                      <button
                        key={d.path}
                        type="button"
                        onClick={() => setPickerPath(d.path)}
                        className="flex items-center gap-1.5 text-left rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--muted)] hover:border-[var(--control)] hover:text-[var(--text)] truncate"
                      >
                        <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--faint)]" />
                        <span className="truncate">{d.name}</span>
                      </button>
                    ))}
                    {pickerData.directories.length === 0 && (
                      <span className="text-[var(--faint)]">无下级子目录</span>
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          <section
            className={`${settings.can_manage_paths ? "lg:col-span-4" : "lg:col-span-12"} rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-col justify-between gap-3 text-[13px]`}
          >
            <div className="space-y-3">
              <h2 className="text-sm font-medium text-[var(--text)]">当前计算与工具环境</h2>
              <div className="divide-y divide-[var(--rule)]">
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-[var(--muted)]">{desktop ? "AI 运行库" : "推理设备"}</span>
                  <span className="text-[var(--text)] uppercase font-medium">
                    {desktop && sys ? (sys.ai_runtime_available ? "已就绪" : "未安装") : sys?.active_compute_device ?? "—"}
                  </span>
                </div>
                {desktop && (
                  <div className="py-2 flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">计算设备</span>
                    <span className="font-medium uppercase">{sys?.active_compute_device ?? "—"}</span>
                  </div>
                )}
                {!desktop && (
                  <div className="py-2 flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">FFmpeg</span>
                    <span className={sys?.ffmpeg_available ? "text-[var(--positive)]" : "text-[var(--faint)]"}>
                      {sys?.ffmpeg_available ? "已就绪" : "未知"}
                    </span>
                  </div>
                )}
                {!desktop && (
                  <div className="py-2 flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">允许录制根</span>
                    <span className="text-[var(--faint)] truncate max-w-[160px]">
                      {settings.allowed_recording_roots.join(", ") || "—"}
                    </span>
                  </div>
                )}
              </div>
            </div>
            {!desktop && sys?.ffmpeg_version && (
              <div className="rounded border border-[var(--rule)] bg-[var(--ground)] px-2.5 py-2 text-xs text-[var(--faint)] truncate">
                {sys.ffmpeg_version}
              </div>
            )}
          </section>
        </div>

        {desktop && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="min-w-0 space-y-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4">
              <h2 className="text-sm font-medium">FFmpeg 与 FFprobe</h2>
              <DesktopMediaTools
                paths={{ ffmpeg_path: form.ffmpeg_path ?? "", ffprobe_path: form.ffprobe_path ?? "" }}
                onChange={(field, path) => setForm((current) => ({ ...current, [field]: path }))}
                disabled={!settings.can_manage_paths || saveMutation.isPending}
              />
            </section>
            <section className="min-w-0 space-y-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4">
              <h2 className="text-sm font-medium">AI 模型与镜像</h2>
              <DesktopModels
                modelState={modelState}
                mirror={form.hf_endpoint ?? ""}
                onMirrorChange={(value) => setForm((current) => ({ ...current, hf_endpoint: value }))}
                onMirrorSaved={() => setForm((current) => {
                  const next = { ...current };
                  delete next.hf_endpoint;
                  return next;
                })}
                disabled={!settings.can_manage_paths || saveMutation.isPending}
              />
            </section>
          </div>
        )}

        <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-[13px]">
          <div>
            <label className="block font-medium text-[var(--muted)] mb-1.5">导出分组目录模式</label>
            <select
              value={form.export_subfolder_mode ?? "timestamp_group"}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  export_subfolder_mode: e.target.value as SettingsData["export_subfolder_mode"],
                }))
              }
              disabled={!settings.can_manage_paths}
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="timestamp_group">按导出时间创建分组目录（默认）</option>
              <option value="source_video">按原视频名称创建子目录</option>
              <option value="flat">直接放在切片目录根目录</option>
            </select>
          </div>

          <div>
            <label className="block font-medium text-[var(--muted)] mb-1.5">同名文件冲突策略</label>
            <select
              value={form.export_conflict_policy ?? "rename"}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  export_conflict_policy: e.target.value as SettingsData["export_conflict_policy"],
                }))
              }
              disabled={!settings.can_manage_paths}
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="rename">自动编号重命名</option>
              <option value="skip">跳过已存在文件</option>
              <option value="overwrite">覆盖目标导出文件</option>
            </select>
          </div>

          <div>
            <label className="block font-medium text-[var(--muted)] mb-1.5">AI 识别模型组合</label>
            <select
              value={form.ai_model_profile ?? "smad_plus_ast_selective"}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  ai_model_profile: e.target.value as SettingsData["ai_model_profile"],
                }))
              }
              disabled={!settings.can_manage_paths}
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="smad_plus_ast_selective">SMAD + AST 选择性清唱复核（推荐）</option>
              <option value="smad_only">仅 SMAD（极速 / 低显存）</option>
              <option value="smad_plus_ast_full">SMAD + AST 全片融合</option>
            </select>
          </div>

          <div>
            <label className="block font-medium text-[var(--muted)] mb-1.5">计算设备偏好</label>
            <select
              value={form.ai_device_preference ?? "auto"}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  ai_device_preference: e.target.value as SettingsData["ai_device_preference"],
                }))
              }
              disabled={!settings.can_manage_paths}
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            >
              <option value="auto">{desktop ? "自动（CUDA / Apple MPS 优先，不可用回退 CPU）" : "自动（优先 CUDA GPU，不可用回退 CPU）"}</option>
              <option value="cuda">优先 CUDA GPU</option>
              {desktop && <option value="mps">优先 Apple Silicon GPU (MPS)</option>}
              <option value="cpu">强制 CPU</option>
            </select>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="font-medium text-[var(--muted)]">
                AI 自动剪辑最小时长（秒）
              </label>
              <span className="text-xs text-[var(--faint)] tabular-nums">
                {formatSecHint(form.auto_clip_min_duration_sec)}
              </span>
            </div>
            <input
              type="number"
              min={30}
              max={3600}
              step={10}
              value={form.auto_clip_min_duration_sec ?? 120}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  auto_clip_min_duration_sec: Number(e.target.value),
                }))
              }
              disabled={!settings.can_manage_paths}
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="font-medium text-[var(--muted)]">
                AI 自动剪辑最大时长（秒）
              </label>
              <span className="text-xs text-[var(--faint)] tabular-nums">
                {formatSecHint(form.auto_clip_max_duration_sec)}
              </span>
            </div>
            <input
              type="number"
              min={60}
              max={7200}
              step={10}
              value={form.auto_clip_max_duration_sec ?? 300}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  auto_clip_max_duration_sec: Number(e.target.value),
                }))
              }
              disabled={!settings.can_manage_paths}
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[var(--text)] tabular-nums focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </section>

        <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-4 text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium text-[var(--text)]">录播文件名解析规则</h2>
              <p className="text-xs text-[var(--faint)] mt-0.5">
                命名分组：<code className="text-[var(--muted)]">(?P&lt;room_id&gt;)</code>{" "}
                <code className="text-[var(--muted)]">(?P&lt;streamer&gt;)</code>{" "}
                <code className="text-[var(--muted)]">(?P&lt;date&gt;)</code>{" "}
                <code className="text-[var(--muted)]">(?P&lt;time&gt;)</code>{" "}
                <code className="text-[var(--muted)]">(?P&lt;title&gt;)</code>（兼容{" "}
                <code className="text-[var(--muted)]">(?&lt;...&gt;)</code>）
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {RECORDING_PATTERN_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={!settings.can_manage_paths}
                  onClick={() => {
                    setForm((prev) => ({
                      ...prev,
                      recording_filename_pattern: preset.filenamePattern,
                      recording_dir_pattern: preset.dirPattern,
                    }));
                    setSamplePath(preset.samplePath);
                    setPatternTestResult(null);
                  }}
                  className="h-7 rounded border border-[var(--control)] bg-[var(--raised)] px-2.5 text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40"
                >
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                disabled={!settings.can_manage_paths}
                onClick={() => {
                  const def = RECORDING_PATTERN_PRESETS[0];
                  setForm((prev) => ({
                    ...prev,
                    recording_filename_pattern: def.filenamePattern,
                    recording_dir_pattern: def.dirPattern,
                  }));
                  setPatternTestResult(null);
                }}
                className="h-7 inline-flex items-center gap-1 rounded border border-[var(--control)] bg-[var(--ground)] px-2.5 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--raised)] disabled:opacity-40"
              >
                <RotateCcw className="h-3 w-3" />
                恢复默认
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block font-medium text-[var(--muted)]">文件名解析正则</label>
              <input
                type="text"
                value={form.recording_filename_pattern ?? ""}
                onChange={(e) => {
                  setPatternTestResult(null);
                  setForm((prev) => ({ ...prev, recording_filename_pattern: e.target.value }));
                }}
                disabled={!settings.can_manage_paths}
                placeholder={RECORDING_PATTERN_PRESETS[0].filenamePattern}
                className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block font-medium text-[var(--muted)]">主播目录解析正则</label>
              <input
                type="text"
                value={form.recording_dir_pattern ?? ""}
                onChange={(e) => {
                  setPatternTestResult(null);
                  setForm((prev) => ({ ...prev, recording_dir_pattern: e.target.value }));
                }}
                disabled={!settings.can_manage_paths}
                placeholder={RECORDING_PATTERN_PRESETS[0].dirPattern}
                className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <div className="rounded-md border border-[var(--rule)] bg-[var(--ground)] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={samplePath}
                onChange={(e) => setSamplePath(e.target.value)}
                aria-label="规则测试样例路径"
                placeholder="输入样例相对路径或文件名，如 9234980-说说Crystal/录制-9234980-20260129-185504-365-歌回.flv"
                className="h-8 flex-1 min-w-[240px] rounded border border-[var(--control)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="button"
                disabled={testPatternMutation.isPending || !samplePath.trim()}
                onClick={() => testPatternMutation.mutate()}
                className="h-8 inline-flex items-center gap-1.5 rounded border border-[var(--control)] bg-[var(--raised)] px-3 text-xs text-[var(--text)] hover:bg-[var(--active)] disabled:opacity-40 shrink-0"
              >
                <FlaskConical className="h-3.5 w-3.5 text-[var(--accent)]" />
                {testPatternMutation.isPending ? "测试中..." : "测试解析"}
              </button>
            </div>

            {patternTestResult && (
              <div className="text-xs flex flex-wrap items-center gap-2">
                {!patternTestResult.valid ? (
                  <span className="text-[var(--danger-fg)]">{patternTestResult.error}</span>
                ) : patternTestResult.parsed?.matched ? (
                  <>
                    <span className="rounded border border-[var(--ok-border)] bg-[var(--ok-bg)] px-2 py-0.5 text-[var(--ok-fg)]">
                      匹配成功
                    </span>
                    {patternTestResult.parsed.streamer_name && (
                      <span className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[var(--text)]">
                        主播：{patternTestResult.parsed.streamer_name}
                      </span>
                    )}
                    {patternTestResult.parsed.room_id && (
                      <span className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[var(--muted)] tabular-nums">
                        房间：{patternTestResult.parsed.room_id}
                      </span>
                    )}
                    {(patternTestResult.parsed.recorded_at || patternTestResult.parsed.recorded_date) && (
                      <span className="rounded border border-[var(--info-border)] bg-[var(--info-bg)] px-2 py-0.5 text-[var(--info-fg)] tabular-nums">
                        时间：{patternTestResult.parsed.recorded_at ?? patternTestResult.parsed.recorded_date}
                      </span>
                    )}
                    {patternTestResult.parsed.stream_title && (
                      <span className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[var(--text)]">
                        标题：{patternTestResult.parsed.stream_title}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-[var(--warn-fg)]">
                    正则语法有效，但未匹配该样例路径（请检查分隔符或命名分组）。
                  </span>
                )}
              </div>
            )}
          </div>
        </section>

        {settings.can_manage_paths && (
          <button
            type="submit"
            disabled={saveMutation.isPending}
            className="h-9 inline-flex items-center gap-2 rounded-md bg-[var(--primary-bg)] px-4 text-[13px] font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {saveMutation.isPending ? "保存中..." : "保存设置"}
          </button>
        )}
      </form>
      {desktop && wizardStart && (
        <DesktopOnboardingWizard
          mode="reopen"
          settings={settings}
          onClose={() => {
            const updated = queryClient.getQueryData<SettingsData>(["settings"]);
            if (updated) {
              setForm((current) => {
                const next = { ...current };
                for (const field of ["recording_dir", "export_dir", "ffmpeg_path", "ffprobe_path", "hf_endpoint"] as const) {
                  if (updated[field] !== wizardStart[field]) delete next[field];
                }
                return next;
              });
            }
            setWizardStart(null);
          }}
          onCompleted={(updated) => queryClient.setQueryData(["settings"], updated)}
        />
      )}
    </div>
  );
}
