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
        <p className="login-desc">临时邮箱与邮件管理平台</p>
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
        <p className="login-hint">管理员账号、普通用户、邮箱地址均可登录</p>
      </form>
    </div>
  );
}
