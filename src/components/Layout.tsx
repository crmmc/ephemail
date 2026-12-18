import { NavLink, Outlet, useNavigate } from "react-router";
import { useLogout, useSession } from "../hooks/useSession.ts";
import { useUiState } from "../state/UiState.tsx";
import type { Role } from "../types.ts";
import Icon from "./Icon.tsx";

const NAV = [
  { to: "/", label: "邮件", end: true, adminOnly: false },
  { to: "/mailboxes", label: "邮箱管理", end: false, adminOnly: false },
  { to: "/admin", label: "用户管理", end: false, adminOnly: true },
  { to: "/api-keys", label: "API 密钥", end: false, adminOnly: false },
  { to: "/settings", label: "系统设置", end: false, adminOnly: true },
];

function roleLabel(role: Role): string {
  if (role === "admin") return "超级管理员";
  if (role === "mailbox") return "邮箱用户";
  return "普通用户";
}

export default function Layout() {
  const sessionQuery = useSession();
  const logoutMutation = useLogout();
  const { theme, toggleTheme, showToast } = useUiState();
  const navigate = useNavigate();
  const session = sessionQuery.data?.authenticated === true ? sessionQuery.data : null;
  const isAdmin = session?.role === "admin";
  const visibleNav = NAV.filter((item) => !item.adminOnly || isAdmin);
  const username = session?.username ?? "";

  const logout = () => {
    logoutMutation.mutate(undefined, {
      onSuccess: () => navigate("/login", { replace: true }),
      onError: (error) => showToast(error.message),
    });
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <Icon name="mail" size={19} />
          <span>ephemail</span>
        </div>
        <nav className="topnav" aria-label="主导航">
          {visibleNav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => `nav-item${isActive ? " active" : ""}`}
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="topbar-right">
          <button className="topbar-btn icon-only" onClick={toggleTheme} title="切换主题" aria-label="切换主题">
            <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
          </button>
          <span className="user-chip">
            <span className="avatar">{username.slice(0, 1).toUpperCase() || "?"}</span>
            <span className="username">{username || "未登录"}</span>
            {session && <span className="role-tag">{roleLabel(session.role)}</span>}
          </span>
          <button className="topbar-btn" onClick={logout} disabled={logoutMutation.isPending}>
            退出
          </button>
        </div>
      </header>
      <Outlet />
    </div>
  );
}
