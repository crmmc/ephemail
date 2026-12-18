import { Link, Navigate, Outlet, Route, Routes } from "react-router";
import Layout from "./components/Layout.tsx";
import AdminPage from "./pages/AdminPage.tsx";
import ApiKeysPage from "./pages/ApiKeysPage.tsx";
import LoginPage from "./pages/LoginPage.tsx";
import MailboxPage from "./pages/MailboxPage.tsx";
import MailboxesPage from "./pages/MailboxesPage.tsx";
import SettingsPage from "./pages/SettingsPage.tsx";
import WorkbenchPage from "./pages/WorkbenchPage.tsx";
import { useSession } from "./hooks/useSession.ts";
import { useUiState } from "./state/UiState.tsx";
import type { AuthenticatedSession } from "./types.ts";

type SessionGate =
  | { status: "loading" }
  | { status: "error"; message: string; retry: () => void }
  | { status: "ready"; session: AuthenticatedSession | null };

function useSessionGate(): SessionGate {
  const query = useSession();
  if (query.isPending) return { status: "loading" };
  if (query.isError) {
    return {
      status: "error",
      message: query.error.message,
      retry: () => { void query.refetch(); },
    };
  }
  return { status: "ready", session: query.data.authenticated ? query.data : null };
}

function SessionLoading() {
  return <div className="empty-page"><div>加载中…</div></div>;
}

function SessionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="empty-page">
      <p>{message}</p>
      <button className="btn" onClick={onRetry}>重试</button>
    </div>
  );
}

function UserRoutesGate() {
  const gate = useSessionGate();
  if (gate.status === "loading") return <SessionLoading />;
  if (gate.status === "error") return <SessionError message={gate.message} onRetry={gate.retry} />;
  if (gate.session === null) return <Navigate to="/login" replace />;
  if (gate.session.role === "mailbox") return <Navigate to="/mailbox" replace />;
  return <Outlet />;
}

function AdminRoutesGate() {
  const gate = useSessionGate();
  if (gate.status === "loading") return <SessionLoading />;
  if (gate.status === "error") return <SessionError message={gate.message} onRetry={gate.retry} />;
  if (gate.session === null) return <Navigate to="/login" replace />;
  if (gate.session.role !== "admin") {
    return <Navigate to={gate.session.role === "mailbox" ? "/mailbox" : "/"} replace />;
  }
  return <Outlet />;
}

function MailboxRouteGate() {
  const gate = useSessionGate();
  if (gate.status === "loading") return <SessionLoading />;
  if (gate.status === "error") return <SessionError message={gate.message} onRetry={gate.retry} />;
  if (gate.session === null) return <Navigate to="/login" replace />;
  if (gate.session.role !== "mailbox") return <Navigate to="/" replace />;
  return <Outlet />;
}

function NotFound() {
  const sessionQuery = useSession();
  const session = sessionQuery.data?.authenticated === true ? sessionQuery.data : null;
  if (session?.role === "mailbox") return <Navigate to="/mailbox" replace />;
  return (
    <div className="empty-page">
      <h2>404</h2>
      <p>页面不存在</p>
      <Link to="/">返回工作台</Link>
    </div>
  );
}

export default function App() {
  const { toastMessage } = useUiState();
  return (
    <>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<UserRoutesGate />}>
          <Route element={<Layout />}>
            <Route path="/" element={<WorkbenchPage />} />
            <Route path="/mailboxes" element={<MailboxesPage />} />
            <Route path="/api-keys" element={<ApiKeysPage />} />
            <Route element={<AdminRoutesGate />}>
              <Route path="/admin" element={<AdminPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
          </Route>
        </Route>
        <Route element={<MailboxRouteGate />}>
          <Route path="/mailbox" element={<MailboxPage />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
      {toastMessage && <div className="toast" role="status">{toastMessage}</div>}
    </>
  );
}
