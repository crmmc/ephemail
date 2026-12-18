import { useState } from "react";
import { Navigate, useNavigate } from "react-router";
import AutoRefreshToggle from "../components/AutoRefreshToggle.tsx";
import EmailList from "../components/EmailList.tsx";
import Icon from "../components/Icon.tsx";
import MailReaderPane from "../components/MailReaderPane.tsx";
import { ConfirmDialog } from "../components/Modal.tsx";
import { useEmails } from "../hooks/useEmails.ts";
import { useLogout, useSession } from "../hooks/useSession.ts";
import { useUiState } from "../state/UiState.tsx";
import { downloadEmailEml } from "../utils/download.ts";
import { errorMessage, inboxListItem } from "../utils/emailListItems.ts";
import MailboxPasswordModal from "./mailbox/MailboxPasswordModal.tsx";

export default function MailboxPage() {
  const sessionQuery = useSession();
  const logoutMutation = useLogout();
  const { showToast } = useUiState();
  const navigate = useNavigate();
  const session = sessionQuery.data?.authenticated === true ? sessionQuery.data : null;
  const mailbox = session?.role === "mailbox" ? session.mailbox : undefined;
  const address = mailbox?.address ?? "";
  const [autoRefresh, setAutoRefresh] = useState(false);
  const emailsQuery = useEmails(address, { autoRefresh });
  const emails = emailsQuery.emails;
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (session === null || mailbox === undefined) {
    return <Navigate to="/login" replace />;
  }

  const keyword = search.trim().toLowerCase();
  const filtered = emails.filter((email) => {
    if (!keyword) return true;
    return [email.sender, email.senderName ?? "", email.subject, email.preview].some((value) =>
      value.toLowerCase().includes(keyword),
    );
  });
  const listItems = [...filtered].reverse().map(inboxListItem);
  const unreadCount = emails.filter((email) => !email.isRead).length;
  const selected = emails.find((email) => email.id === selectedId);
  const windowText = mailbox.effectiveViewWindowHours === 0 ? "不限制" : `${mailbox.effectiveViewWindowHours} 小时`;
  const emptyText = emailsQuery.isLoading
    ? "加载中…"
    : emailsQuery.error !== null
      ? emailsQuery.error.message
      : keyword
        ? "没有匹配的邮件"
        : "暂无邮件";

  const refresh = async () => {
    setRefreshing(true);
    try {
      await emailsQuery.refresh();
      showToast("已刷新");
    } catch (err) {
      showToast(errorMessage(err, "刷新失败"));
    } finally {
      setRefreshing(false);
    }
  };

  const copyAddress = () => {
    const clipboard = navigator.clipboard;
    if (clipboard === undefined) {
      showToast("复制失败，请手动复制");
      return;
    }
    clipboard.writeText(mailbox.address).then(
      () => showToast("已复制邮箱地址"),
      () => showToast("复制失败，请手动复制"),
    );
  };

  const logout = () => {
    logoutMutation.mutate(undefined, {
      onSuccess: () => navigate("/login", { replace: true }),
      onError: (error) => showToast(error.message),
    });
  };

  const selectEmail = (id: number) => {
    setSelectedId(id);
    const target = emails.find((email) => email.id === id);
    if (target !== undefined && !target.isRead) {
      emailsQuery.markRead(id).catch((err: unknown) => showToast(errorMessage(err, "标记已读失败")));
    }
  };

  const deleteSelected = async () => {
    if (selectedId === null) return;
    try {
      await emailsQuery.deleteEmail(selectedId);
      setSelectedId(null);
      showToast("邮件已删除");
    } catch (err) {
      showToast(errorMessage(err, "删除失败"));
    }
  };

  const downloadEml = async (id: number) => {
    try {
      await downloadEmailEml(id);
    } catch (err) {
      showToast(errorMessage(err, "下载失败"));
    }
  };

  return (
    <div className="single-page">
      <header className="single-header">
        <div className="brand"><Icon name="mail" size={19} /><span>ephemail</span></div>
        <span className="role-tag">邮箱用户</span>
        <span className="spacer" />
        <button className="topbar-btn" onClick={() => setPwdOpen(true)}><Icon name="lock" size={15} />修改密码</button>
        <button className="topbar-btn" onClick={logout}>退出</button>
      </header>

      <div className="single-card">
        <div className="single-addr-bar">
          <div className="mail-addr-row">
            <span className="mail-addr">{mailbox.address}</span>
            <button className="icon-btn" title="复制地址" aria-label="复制地址" onClick={copyAddress}>
              <Icon name="copy" size={15} />
            </button>
          </div>
          <div className="single-counts">
            <span className="badge badge-blue">未读 {unreadCount}</span>
            <span className="badge badge-muted">全部 {emails.length}</span>
            <span className="badge badge-muted">查看窗口 {windowText}</span>
          </div>
        </div>
        <div className="single-toolbar">
          <div className="search-box">
            <Icon name="search" size={14} />
            <input className="input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索发件人 / 主题" aria-label="搜索邮件" />
          </div>
          <span className="spacer" />
          <AutoRefreshToggle checked={autoRefresh} onChange={setAutoRefresh} />
          <button className="btn btn-sm" onClick={() => { void refresh(); }} disabled={refreshing}>
            <Icon name="refresh" size={14} />{refreshing ? "刷新中…" : "刷新"}
          </button>
        </div>
        <div className={`single-grid${selected ? " reader-open" : ""}`}>
          <div className="list-pane">
            <EmailList
              items={listItems}
              selectedId={selectedId}
              onSelect={selectEmail}
              emptyText={emptyText}
              hasMore={emailsQuery.hasMoreBefore}
              loadingMore={emailsQuery.isLoadingOlder}
              onLoadMore={() => { void emailsQuery.loadOlder().catch((err: unknown) => showToast(errorMessage(err, "加载失败"))); }}
            />
          </div>
          <div className="reader-pane">
            <MailReaderPane
              folder="inbox"
              emailId={selected ? selectedId : null}
              onBack={() => setSelectedId(null)}
              onDelete={() => setConfirmDelete(true)}
              onDownload={(id) => { void downloadEml(id); }}
            />
          </div>
        </div>
      </div>

      {pwdOpen && (
        <MailboxPasswordModal
          address={mailbox.address}
          passwordIsDefault={mailbox.passwordIsDefault}
          onClose={() => setPwdOpen(false)}
        />
      )}
      {confirmDelete && selected && (
        <ConfirmDialog
          title="删除邮件"
          message="确定删除这封邮件？删除后无法恢复。"
          confirmText="删除"
          onConfirm={() => { void deleteSelected(); }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}
