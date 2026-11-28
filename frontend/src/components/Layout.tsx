import { useState } from "react";
import {
  FolderOpen,
  LayoutDashboard,
  ListVideo,
  LogOut,
  Menu,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Scissors,
  Settings,
  Shield,
  X,
} from "lucide-react";
import { NavLink, Outlet, useLocation, useMatch, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import type { User } from "@/api/types";
import { isTauriRuntime } from "@/lib/desktop";
import { BrandMark } from "@/components/BrandMark";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";

const SIDEBAR_STORAGE_KEY = "bsc.sidebar.collapsed";

const NAV_ITEMS = [
  { to: "/", label: "概览", icon: LayoutDashboard, end: true },
  { to: "/files", label: "录制目录", icon: FolderOpen, end: false },
  { to: "/projects", label: "分析结果", icon: ListVideo, end: false },
  { to: "/exports", label: "切片任务", icon: Scissors, end: false },
  { to: "/settings", label: "系统设置", icon: Settings, end: false },
];

export function Layout({ user }: { user: User }) {
  const desktop = isTauriRuntime();
  const AccountIcon = desktop ? Monitor : Shield;
  const accountLabel = desktop ? "本地桌面" : `${user.username} (${user.role})`;
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const projectMatch = useMatch("/projects/:projectId");
  const previewMatch = useMatch("/preview");
  const isStudioRoute = Boolean(projectMatch || previewMatch);

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true";
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const toggleSidebar = () => {
    setCollapsed((prev) => {
      const next = !prev;
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      return next;
    });
  };

  const handleLogout = async () => {
    await api.logout();
    queryClient.clear();
    navigate("/login", { replace: true });
  };

  const currentNavLabel =
    NAV_ITEMS.find((item) =>
      item.end ? location.pathname === item.to : location.pathname.startsWith(item.to)
    )?.label ?? "工作台";

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col md:flex-row bg-[var(--ground)] text-[var(--text)]">
      {/* Mobile Folded Top Bar (< 768px) */}
      <header className="flex md:hidden h-12 shrink-0 items-center justify-between px-4 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandMark />
          <span className="text-sm font-semibold tracking-tight text-[var(--text)] truncate">
            {isStudioRoute ? "工作区" : currentNavLabel}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <ThemeSwitcher variant="icon" />
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="切换导航菜单"
            className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-[var(--border)] bg-[var(--raised)] text-[var(--text)]"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 top-12 z-40 md:hidden bg-[var(--surface)] border-t border-[var(--border)] flex flex-col justify-between p-3 overflow-y-auto">
          <nav className="space-y-1">
            {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                onClick={() => setMobileMenuOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-md px-3 h-11 text-sm transition-colors ${
                    isActive
                      ? "bg-[var(--active)] text-[var(--text)] font-medium"
                      : "text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]"
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>

          <div className="space-y-3">
            <ThemeSwitcher variant="segmented" />
            <div className="pt-3 border-t border-[var(--border)] flex items-center justify-between text-xs text-[var(--muted)]">
              <span className="inline-flex items-center gap-2">
                <AccountIcon className="h-3.5 w-3.5" />
                {accountLabel}
              </span>
              {!desktop && (
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1.5 rounded border border-[var(--control)] px-3 py-1.5 text-[var(--text)] hover:bg-[var(--raised)]"
                >
                  <LogOut className="h-3.5 w-3.5" /> 退出
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Desktop Locked Collapsible Sidebar (>= 768px) */}
      <aside
        className={`hidden md:flex flex-col h-full shrink-0 border-r border-[var(--border)] bg-[var(--surface)] overflow-hidden transition-[width] duration-150 ease-out ${
          collapsed ? "w-[56px]" : "w-[220px]"
        }`}
      >
        {/* Brand + Collapse Toggle */}
        {collapsed ? (
          <div className="py-2.5 px-2 border-b border-[var(--border)] shrink-0 flex flex-col items-center gap-2">
            <div title="bililive-singing-clipper" className="flex items-center justify-center">
              <BrandMark />
            </div>
            <button
              type="button"
              onClick={toggleSidebar}
              title="展开侧边栏"
              aria-label="展开侧边栏"
              className="h-7 w-7 inline-flex items-center justify-center rounded text-[var(--faint)] hover:text-[var(--text)] hover:bg-[var(--raised)] transition-colors"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="h-14 px-3.5 border-b border-[var(--border)] shrink-0 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <BrandMark />
              <div className="min-w-0">
                <div className="text-[13px] font-semibold tracking-tight text-[var(--text)] truncate">
                  bililive-singing-clipper
                </div>
                <div className="text-[11px] text-[var(--faint)] truncate">歌曲识别切片工作台</div>
              </div>
            </div>
            <button
              type="button"
              onClick={toggleSidebar}
              title="折叠侧边栏"
              aria-label="折叠侧边栏"
              className="h-7 w-7 shrink-0 inline-flex items-center justify-center rounded text-[var(--faint)] hover:text-[var(--text)] hover:bg-[var(--raised)] transition-colors"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Navigation Links (scrolls internally only if viewport height is tiny) */}
        <nav className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              title={collapsed ? label : undefined}
              aria-label={label}
              className={({ isActive }) =>
                `flex items-center rounded-md transition-colors ${
                  collapsed
                    ? "justify-center h-9 w-9 mx-auto"
                    : "gap-2.5 h-9 px-2.5 text-[13px]"
                } ${
                  isActive
                    ? "bg-[var(--active)] text-[var(--text)] font-medium"
                    : "text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]"
                }`
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && <span className="truncate">{label}</span>}
            </NavLink>
          ))}
        </nav>

        {/* Pinned Theme Switcher & User Row */}
        {collapsed ? (
          <div className="py-2.5 border-t border-[var(--border)] shrink-0 flex flex-col items-center gap-2">
            <ThemeSwitcher variant="icon" />
            <div
              title={accountLabel}
              className="h-7 w-7 rounded-full border border-[var(--control)] bg-[var(--raised)] flex items-center justify-center text-[11px] font-medium text-[var(--text)] uppercase"
            >
              {desktop ? <Monitor className="h-3.5 w-3.5" /> : user.username.slice(0, 1)}
            </div>
            {!desktop && (
              <button
                type="button"
                onClick={handleLogout}
                title="退出登录"
                aria-label="退出登录"
                className="h-7 w-7 inline-flex items-center justify-center rounded text-[var(--faint)] hover:text-[var(--danger-fg)] hover:bg-[var(--raised)] transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ) : (
          <div className="border-t border-[var(--border)] shrink-0">
            <div className="px-3 pt-2.5 pb-1.5">
              <ThemeSwitcher variant="segmented" />
            </div>
            <div className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <AccountIcon className="h-3.5 w-3.5 text-[var(--faint)] shrink-0" />
                <span className="truncate font-medium text-[var(--text)]">{desktop ? "本地桌面" : user.username}</span>
                {!desktop && (
                  <span className="rounded bg-[var(--raised)] border border-[var(--border)] px-1.5 py-0.5 text-[11px] text-[var(--faint)] shrink-0">
                    {user.role}
                  </span>
                )}
              </div>
              {!desktop && (
                <button
                  type="button"
                  onClick={handleLogout}
                  title="退出登录"
                  aria-label="退出登录"
                  className="p-1.5 rounded text-[var(--faint)] hover:text-[var(--danger-fg)] hover:bg-[var(--raised)] transition-colors"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        )}
      </aside>

      {/* Main Content Container: Studio route uses independent split scroll panes; standard routes scroll inside main */}
      <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[var(--ground)]">
        {isStudioRoute ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <Outlet />
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto">
            <div className="p-5 md:p-6 max-w-[1360px] w-full mx-auto">
              <Outlet />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
