import {
  FolderOpen,
  LayoutDashboard,
  ListVideo,
  LogOut,
  Scissors,
  Settings,
  Shield,
} from "lucide-react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import type { User } from "@/api/types";

const NAV_ITEMS = [
  { to: "/", label: "概览", icon: LayoutDashboard, end: true },
  { to: "/files", label: "录制目录 A", icon: FolderOpen },
  { to: "/projects", label: "项目列表", icon: ListVideo },
  { to: "/exports", label: "导出目录 B", icon: Scissors },
  { to: "/settings", label: "系统设置", icon: Settings },
];

export function Layout({ user }: { user: User }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const handleLogout = async () => {
    await api.logout();
    queryClient.clear();
    navigate("/login", { replace: true });
  };

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[#0b0d12] text-slate-100">
      <aside className="md:w-56 md:shrink-0 border-b md:border-b-0 md:border-r border-[#232838] bg-[#10131b] flex flex-col justify-between">
        <div>
          <div className="px-4 py-4 border-b border-[#232838] flex items-center gap-2.5">
            <div className="h-7 w-7 rounded bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-400">
              <Scissors className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold tracking-tight truncate">
                bililive-singing-clipper
              </div>
              <div className="text-[11px] text-slate-400">直播歌曲识别与切片台</div>
            </div>
          </div>

          <nav className="p-2 flex md:flex-col gap-1 overflow-x-auto">
            {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex items-center gap-2.5 rounded-md px-3 py-2 text-sm whitespace-nowrap transition-colors ${
                    isActive
                      ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                      : "text-slate-300 hover:bg-[#191e2b] hover:text-white border border-transparent"
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>
        </div>

        <div className="hidden md:flex items-center justify-between px-4 py-3 border-t border-[#232838] text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span className="truncate font-medium text-slate-200">{user.username}</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
              {user.role}
            </span>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            title="退出登录"
            className="p-1.5 rounded text-slate-400 hover:text-rose-300 hover:bg-slate-800/80 transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </aside>

      <main className="flex-1 min-w-0 flex flex-col">
        <div className="flex md:hidden items-center justify-between px-4 py-2 border-b border-[#232838] bg-[#10131b] text-xs">
          <span className="text-slate-300">
            {user.username} ({user.role})
          </span>
          <button
            type="button"
            onClick={handleLogout}
            className="text-slate-400 hover:text-rose-300 flex items-center gap-1"
          >
            <LogOut className="h-3.5 w-3.5" /> 退出
          </button>
        </div>
        <div className="flex-1 p-4 md:p-6 max-w-7xl w-full mx-auto">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
