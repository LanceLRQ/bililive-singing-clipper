import { FormEvent, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, CheckCircle2, FolderOpen, Save, ShieldAlert } from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { SettingsData } from "@/api/types";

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
    saveMutation.mutate();
  };

  if (isLoading || !settings) {
    return <div className="p-6 text-sm text-slate-400">正在加载配置...</div>;
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-lg font-semibold text-white">系统与目录设置</h1>
        <p className="text-xs text-slate-400 mt-0.5">
          目录 A（只读录制源）与目录 B（切片输出目标）仅限管理员在允许根目录内调整。
        </p>
      </div>

      {!settings.can_manage_paths && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          当前账号为普通操作员权限，不可查看或修改服务器目录配置。
        </div>
      )}

      {message && (
        <div
          className={`rounded-md border px-3.5 py-2.5 text-xs flex items-center gap-2 ${
            message.ok
              ? "border-emerald-700/80 bg-emerald-950/60 text-emerald-200"
              : "border-rose-700/80 bg-rose-950/60 text-rose-200"
          }`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {message.text}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5">
        {settings.can_manage_paths && (
          <section className="rounded-lg border border-[#232838] bg-[#13161f] p-4 space-y-4">
            <h2 className="text-sm font-medium text-white">服务端目录配置</h2>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                录制资源目录 A（只读，允许根：{settings.allowed_recording_roots.join(", ")}）
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={form.recording_dir ?? ""}
                  onChange={(e) => setForm((prev) => ({ ...prev, recording_dir: e.target.value }))}
                  className="flex-1 rounded border border-[#2a3145] bg-[#0b0d12] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    setPickerKind("recording");
                    setPickerPath(undefined);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[#2a3145] bg-[#161b26] px-2.5 py-1.5 text-xs text-slate-200 hover:bg-[#21283a]"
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
                  className="rounded border border-[#2a3145] px-2.5 py-1.5 text-xs text-slate-300 hover:bg-[#21283a]"
                >
                  校验权限
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                切片结果目录 B（可写，允许根：{settings.allowed_export_roots.join(", ")}）
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={form.export_dir ?? ""}
                  onChange={(e) => setForm((prev) => ({ ...prev, export_dir: e.target.value }))}
                  className="flex-1 rounded border border-[#2a3145] bg-[#0b0d12] px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    setPickerKind("export");
                    setPickerPath(undefined);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[#2a3145] bg-[#161b26] px-2.5 py-1.5 text-xs text-slate-200 hover:bg-[#21283a]"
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
                  className="rounded border border-[#2a3145] px-2.5 py-1.5 text-xs text-slate-300 hover:bg-[#21283a]"
                >
                  校验写入
                </button>
              </div>
            </div>

            {pickerKind && pickerData && (
              <div className="rounded border border-[#2c3347] bg-[#0b0d12] p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-amber-300 truncate">{pickerData.current_path}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    {pickerData.parent_path && (
                      <button
                        type="button"
                        onClick={() => setPickerPath(pickerData.parent_path ?? undefined)}
                        className="inline-flex items-center gap-1 rounded border border-[#2a3145] px-2 py-0.5 text-slate-300"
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
                      className="rounded bg-amber-500 px-2.5 py-0.5 font-medium text-slate-950"
                    >
                      使用当前目录
                    </button>
                    <button
                      type="button"
                      onClick={() => setPickerKind(null)}
                      className="text-slate-400 hover:text-white"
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
                      className="text-left rounded border border-[#232838] px-2 py-1 text-slate-300 hover:border-amber-500/50 hover:text-amber-200 truncate"
                    >
                      📁 {d.name}
                    </button>
                  ))}
                  {pickerData.directories.length === 0 && (
                    <span className="text-slate-500">无下级子目录</span>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        <section className="rounded-lg border border-[#232838] bg-[#13161f] p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div>
            <label className="block font-medium text-slate-300 mb-1.5">导出分组目录模式</label>
            <select
              value={form.export_subfolder_mode ?? "timestamp_group"}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  export_subfolder_mode: e.target.value as SettingsData["export_subfolder_mode"],
                }))
              }
              disabled={!settings.can_manage_paths}
              className="w-full rounded border border-[#2a3145] bg-[#0b0d12] px-3 py-1.5 text-slate-200"
            >
              <option value="timestamp_group">按导出时间创建分组目录（默认）</option>
              <option value="source_video">按原视频名称创建子目录</option>
              <option value="flat">直接放在目录 B 根目录</option>
            </select>
          </div>

          <div>
            <label className="block font-medium text-slate-300 mb-1.5">同名文件冲突策略</label>
            <select
              value={form.export_conflict_policy ?? "rename"}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  export_conflict_policy: e.target.value as SettingsData["export_conflict_policy"],
                }))
              }
              disabled={!settings.can_manage_paths}
              className="w-full rounded border border-[#2a3145] bg-[#0b0d12] px-3 py-1.5 text-slate-200"
            >
              <option value="rename">自动编号重命名</option>
              <option value="skip">跳过已存在文件</option>
              <option value="overwrite">覆盖目标导出文件</option>
            </select>
          </div>

          <div>
            <label className="block font-medium text-slate-300 mb-1.5">AI 识别模型组合</label>
            <select
              value={form.ai_model_profile ?? "smad_plus_ast_selective"}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  ai_model_profile: e.target.value as SettingsData["ai_model_profile"],
                }))
              }
              disabled={!settings.can_manage_paths}
              className="w-full rounded border border-[#2a3145] bg-[#0b0d12] px-3 py-1.5 text-slate-200"
            >
              <option value="smad_plus_ast_selective">SMAD + AST 选择性清唱复核（推荐）</option>
              <option value="smad_only">仅 SMAD（极速 / 低显存）</option>
              <option value="smad_plus_ast_full">SMAD + AST 全片融合</option>
            </select>
          </div>

          <div>
            <label className="block font-medium text-slate-300 mb-1.5">计算设备偏好</label>
            <select
              value={form.ai_device_preference ?? "auto"}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  ai_device_preference: e.target.value as SettingsData["ai_device_preference"],
                }))
              }
              disabled={!settings.can_manage_paths}
              className="w-full rounded border border-[#2a3145] bg-[#0b0d12] px-3 py-1.5 text-slate-200"
            >
              <option value="auto">自动（优先 CUDA GPU，不可用回退 CPU）</option>
              <option value="cuda">优先 CUDA GPU</option>
              <option value="cpu">强制 CPU</option>
            </select>
          </div>
        </section>

        {sys && (
          <section className="rounded-lg border border-[#232838] bg-[#13161f] p-4 text-xs space-y-2">
            <h2 className="text-sm font-medium text-white">当前计算与工具环境</h2>
            <div className="text-slate-400">
              当前设备：<span className="text-slate-200 uppercase">{sys.active_compute_device}</span>
              {" · "}
              {sys.ffmpeg_version ?? "未检测到 FFmpeg"}
            </div>
          </section>
        )}

        {settings.can_manage_paths && (
          <button
            type="submit"
            disabled={saveMutation.isPending}
            className="inline-flex items-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-amber-400 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saveMutation.isPending ? "保存中..." : "保存设置"}
          </button>
        )}
      </form>
    </div>
  );
}
