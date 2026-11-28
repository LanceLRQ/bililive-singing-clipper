import { FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { api, ApiError } from "@/api/client";
import { BrandMark } from "@/components/BrandMark";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";

export function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.login(username.trim(), password);
      queryClient.setQueryData(["auth", "me"], res.user);
      navigate("/", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "登录失败");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen flex items-center justify-center bg-[var(--ground)] px-4">
      <div className="fixed top-4 right-4">
        <ThemeSwitcher variant="icon" />
      </div>
      <div className="w-full max-w-sm rounded-lg border border-[var(--border)] bg-[var(--surface)] p-6">
        <div className="flex items-center gap-3 mb-6">
          <BrandMark />
          <div>
            <h1 className="text-base font-semibold text-[var(--text)]">bililive-singing-clipper</h1>
            <p className="text-xs text-[var(--faint)]">私有直播歌曲识别与切片系统</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[var(--muted)] mb-1.5">用户名</label>
            <input
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-sm text-[var(--text)] placeholder-[var(--faint)] focus:border-[var(--accent)] focus:outline-none"
              placeholder="输入管理员或操作员账号"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--muted)] mb-1.5">密码</label>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-9 w-full rounded-md border border-[var(--control)] bg-[var(--ground)] px-3 text-sm text-[var(--text)] placeholder-[var(--faint)] focus:border-[var(--accent)] focus:outline-none"
              placeholder="输入密码"
            />
          </div>

          {error && (
            <div className="rounded border border-[var(--danger-border)] bg-[var(--danger-surface)] px-3 py-2 text-xs text-[var(--danger-fg)]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="h-9 w-full inline-flex items-center justify-center gap-2 rounded-md bg-[var(--primary-bg)] px-4 text-sm font-medium text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] disabled:opacity-50 transition-colors"
          >
            <Lock className="h-4 w-4" />
            {loading ? "登录中..." : "登录系统"}
          </button>
        </form>
      </div>
    </div>
  );
}
