import { FormEvent, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, CheckCircle2, Folder, FolderOpen, Save, ShieldAlert } from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { SettingsData } from "@/api/types";

function formatSecHint(sec?: number): string {
  const s = Number(sec);
  if (!Number.isFinite(s) || s <= 0) return "";
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return m > 0 ? `= ${m} 分 ${rem} 秒` : `= ${rem} 秒`;
}

export function SettingsPage() {
  const queryClient = useQueryClient();

  const { data: settings, isLoading } = useQuery({
    queryKey: ["settings"],
    queryFn: api.getSettings,
  });

  const { data: sys } = useQuery({
    queryKey: ["system", "status"],
    queryFn: api.systemStatus,
  });

  const [form, setForm] = useState<Partial<SettingsData>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pickerKind, setPickerKind] = useState<"recording" | "export" | null>(null);
  const [pickerPath, setPickerPath] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (settings) {
      setForm({
        recording_dir: settings.recording_dir ?? "",
        export_dir: settings.export_dir ?? "",
        export_subfolder_mode: settings.export_subfolder_mode,
        export_naming_template: settings.export_naming_template,
        export_conflict_policy: settings.export_conflict_policy,
        ai_model_profile: settings.ai_model_profile,
        ai_device_preference: settings.ai_device_preference,
        auto_clip_min_duration_sec: settings.auto_clip_min_duration_sec ?? 120,
        auto_clip_max_duration_sec: settings.auto_clip_max_duration_sec ?? 300,
      });
    }
  }, [settings]);

  const { data: pickerData } = useQuery({
    queryKey: ["settings", "browse-roots", pickerKind, pickerPath],
    queryFn: () => api.browseAllowedRoots(pickerKind!, pickerPath),
    enabled: pickerKind !== null && Boolean(settings?.can_manage_paths),
  });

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

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload: Partial<SettingsData> = {
        export_subfolder_mode: form.export_subfolder_mode,
        export_naming_template: form.export_naming_template,
        export_conflict_policy: form.export_conflict_policy,
        ai_model_profile: form.ai_model_profile,
        ai_device_preference: form.ai_device_preference,
        auto_clip_min_duration_sec: Number(form.auto_clip_min_duration_sec ?? 120),
        auto_clip_max_duration_sec: Number(form.auto_clip_max_duration_sec ?? 300),
      };
      if (settings?.can_manage_paths) {
        payload.recording_dir = form.recording_dir;
        payload.export_dir = form.export_dir;
      }
      return api.updateSettings(payload);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(["settings"], updated);
      queryClient.invalidateQueries({ queryKey: ["files"] });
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

  if (isLoading || !settings) {
    return <div className="p-6 text-sm text-[var(--faint)]">正在加载配置...</div>;
  }

  return (
    <div className="space-y-5 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-white">系统设置</h1>
          <p className="text-[13px] text-[var(--faint)] mt-0.5">
            录制目录（只读源）与切片目录（输出目标）仅限管理员在允许根目录内配置。
          </p>
        </div>
      </div>

      {!settings.can_manage_paths && (
        <div className="rounded-md border border-[#4c3c1d] bg-[#2b2212] p-3 text-[13px] text-[#ebb44c] flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          当前账号为普通操作员权限，不可查看或修改服务器目录配置。
        </div>
      )}

      {message && (
        <div
          className={`rounded-md border px-3.5 py-2.5 text-[13px] flex items-center gap-2 ${
            message.ok
              ? "border-[#214230] bg-[#14261c] text-[#57d18c]"
              : "border-[#4a232d] bg-[#29161b] text-[#f06e84]"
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
              <h2 className="text-sm font-medium text-white">服务端目录配置</h2>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--muted)]">
                  录制目录（只读，允许根：{settings.allowed_recording_roots.join(", ")}）
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={form.recording_dir ?? ""}
                    onChange={(e) => setForm((prev) => ({ ...prev, recording_dir: e.target.value }))}
                    className="h-9 flex-1 rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[13px] text-white focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setPickerKind("recording");
                      setPickerPath(undefined);
                    }}
                    className="h-9 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[13px] text-[var(--text)] hover:bg-[var(--active)]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> 选择
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      validateMutation.mutate({
                        kind: "recording",
                        path: form.recording_dir ?? "",
                      })
                    }
                    className="h-9 whitespace-nowrap rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[13px] text-[var(--muted)] hover:text-white hover:bg-[var(--raised)]"
                  >
                    校验权限
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--muted)]">
                  切片目录（可写，允许根：{settings.allowed_export_roots.join(", ")}）
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={form.export_dir ?? ""}
                    onChange={(e) => setForm((prev) => ({ ...prev, export_dir: e.target.value }))}
                    className="h-9 flex-1 rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[13px] text-white focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setPickerKind("export");
                      setPickerPath(undefined);
                    }}
                    className="h-9 whitespace-nowrap inline-flex items-center gap-1 rounded-md border border-[var(--control)] bg-[var(--raised)] px-3 text-[13px] text-[var(--text)] hover:bg-[var(--active)]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> 选择
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      validateMutation.mutate({
                        kind: "export",
                        path: form.export_dir ?? "",
                      })
                    }
                    className="h-9 whitespace-nowrap rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-[13px] text-[var(--muted)] hover:text-white hover:bg-[var(--raised)]"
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
                          className="h-7 inline-flex items-center gap-1 rounded border border-[var(--control)] px-2 text-[var(--muted)] hover:text-white"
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
                        className="text-[var(--faint)] hover:text-white"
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
                        className="flex items-center gap-1.5 text-left rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--muted)] hover:border-[var(--control)] hover:text-white truncate"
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
              <h2 className="text-sm font-medium text-white">当前计算与工具环境</h2>
              <div className="divide-y divide-[var(--rule)]">
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-[var(--muted)]">推理设备</span>
                  <span className="text-white uppercase font-medium">
                    {sys?.active_compute_device ?? "—"}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-[var(--muted)]">FFmpeg</span>
                  <span className={sys?.ffmpeg_available ? "text-[var(--positive)]" : "text-[var(--faint)]"}>
                    {sys?.ffmpeg_available ? "已就绪" : "未知"}
                  </span>
                </div>
                <div className="py-2 flex items-center justify-between gap-2">
                  <span className="text-[var(--muted)]">允许录制根</span>
                  <span className="text-[var(--faint)] truncate max-w-[160px]">
                    {settings.allowed_recording_roots.join(", ") || "—"}
                  </span>
                </div>
              </div>
            </div>
            {sys?.ffmpeg_version && (
              <div className="rounded border border-[var(--rule)] bg-[var(--ground)] px-2.5 py-2 text-xs text-[var(--faint)] truncate">
                {sys.ffmpeg_version}
              </div>
            )}
          </section>
        </div>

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
              <option value="auto">自动（优先 CUDA GPU，不可用回退 CPU）</option>
              <option value="cuda">优先 CUDA GPU</option>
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
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-white tabular-nums focus:border-[var(--accent)] focus:outline-none"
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
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-white tabular-nums focus:border-[var(--accent)] focus:outline-none"
            />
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
    </div>
  );
}
