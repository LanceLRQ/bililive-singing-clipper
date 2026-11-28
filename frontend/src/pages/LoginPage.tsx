import { FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Lock, Scissors } from "lucide-react";
import { api, ApiError } from "@/api/client";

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
    <div className="min-h-screen flex items-center justify-center bg-[#0b0d12] px-4">
      <div className="w-full max-w-sm rounded-lg border border-[#232838] bg-[#13161f] p-6 shadow-xl">
        <div className="flex items-center gap-2.5 mb-6">
          <div className="h-8 w-8 rounded bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-400">
            <Scissors className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-white">bililive-singing-clipper</h1>
            <p className="text-xs text-slate-400">私有直播歌曲识别与切片系统</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">用户名</label>
            <input
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-md border border-[#2a3145] bg-[#0b0d12] px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              placeholder="输入管理员或操作员账号"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">密码</label>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-md border border-[#2a3145] bg-[#0b0d12] px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:outline-none"
              placeholder="输入密码"
            />
          </div>

          {error && (
            <div className="rounded border border-rose-800/80 bg-rose-950/60 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-amber-400 disabled:opacity-50 transition-colors"
          >
            <Lock className="h-4 w-4" />
            {loading ? "登录中..." : "登录系统"}
          </button>
        </form>
      </div>
    </div>
  );
}
