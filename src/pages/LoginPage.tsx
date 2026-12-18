import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router";
import Icon from "../components/Icon.tsx";
import { useLogin, useSession } from "../hooks/useSession.ts";
import { useUiState } from "../state/UiState.tsx";

export default function LoginPage() {
  const loginMutation = useLogin();
  const sessionQuery = useSession();
  const { showToast } = useUiState();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const session = sessionQuery.data?.authenticated === true ? sessionQuery.data : null;
  if (session !== null) {
    return <Navigate to={session.role === "mailbox" ? "/mailbox" : "/"} replace />;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (loginMutation.isPending) return;
    if (!username.trim() || password === "") {
      setError("请输入用户名和密码");
      return;
    }
    setError("");
    try {
      const data = await loginMutation.mutateAsync({ username: username.trim(), password });
      showToast("登录成功");
      navigate(data.role === "mailbox" ? "/mailbox" : "/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败");
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <span className="login-logo"><Icon name="mail" size={22} /></span>
          <span>ephemail</span>
        </div>
        <h1>登录</h1>
        <label className="form-label" htmlFor="login-user">用户名或邮箱地址</label>
        <input
          id="login-user"
          className="input"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="admin 或 name@example.com"
          autoFocus
        />
        <label className="form-label" htmlFor="login-pass">密码</label>
        <input
          id="login-pass"
          className="input"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="请输入密码"
        />
        {error && <div className="form-error">{error}</div>}
        <button className="btn btn-primary login-submit" type="submit" disabled={loginMutation.isPending}>
          {loginMutation.isPending ? "登录中…" : "登录"}
        </button>
        <div className="login-footer">
          <svg className="login-github-icon" viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
          </svg>
          <span className="login-footer-dot" aria-hidden="true">·</span>
          <a
            className="login-footer-link"
            href="https://github.com/crmmc/ephemail"
            target="_blank"
            rel="noopener noreferrer"
            title="在 GitHub 查看 ephemail"
          >
            ephemail
          </a>
        </div>
      </form>
    </div>
  );
}
