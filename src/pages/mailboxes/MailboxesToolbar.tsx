import Icon from "../../components/Icon.tsx";
import type { User, YesNoFilter } from "../../types.ts";

function toYesNo(value: string): YesNoFilter {
  return value === "yes" || value === "no" ? value : "";
}

interface Props {
  isAdmin: boolean;
  searchInput: string;
  onSearchChange: (value: string) => void;
  userFilter: string;
  onUserFilterChange: (value: string) => void;
  users: User[];
  domains: string[];
  domain: string;
  onDomainChange: (value: string) => void;
  loginFilter: YesNoFilter;
  onLoginFilterChange: (value: YesNoFilter) => void;
  favoriteFilter: YesNoFilter;
  onFavoriteFilterChange: (value: YesNoFilter) => void;
  forwardFilter: YesNoFilter;
  onForwardFilterChange: (value: YesNoFilter) => void;
  view: "table" | "grid";
  onViewChange: (view: "table" | "grid") => void;
}

export default function MailboxesToolbar({
  isAdmin,
  searchInput,
  onSearchChange,
  userFilter,
  onUserFilterChange,
  users,
  domains,
  domain,
  onDomainChange,
  loginFilter,
  onLoginFilterChange,
  favoriteFilter,
  onFavoriteFilterChange,
  forwardFilter,
  onForwardFilterChange,
  view,
  onViewChange,
}: Props) {
  return (
    <div className="toolbar">
      <div className="search-box">
        <Icon name="search" size={14} />
        <input
          className="input"
          value={searchInput}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="搜索邮箱地址"
          aria-label="搜索邮箱地址"
        />
      </div>
      {isAdmin && (
        <select
          className="select"
          value={userFilter}
          onChange={(event) => onUserFilterChange(event.target.value)}
          aria-label="按用户筛选"
        >
          <option value="all">按用户筛选：全部</option>
          <option value="unowned">无主邮箱</option>
          {users.map((user) => <option key={user.id} value={user.id}>{user.username}</option>)}
        </select>
      )}
      <select
        className="select"
        value={domain}
        onChange={(event) => onDomainChange(event.target.value)}
        aria-label="按域名筛选"
      >
        <option value="">全部域名</option>
        {domains.map((item) => <option key={item} value={item}>{item}</option>)}
      </select>
      <select
        className="select"
        value={loginFilter}
        onChange={(event) => onLoginFilterChange(toYesNo(event.target.value))}
        aria-label="按登录权限筛选"
      >
        <option value="">登录权限：全部</option>
        <option value="yes">可登录</option>
        <option value="no">禁止登录</option>
      </select>
      <select
        className="select"
        value={favoriteFilter}
        onChange={(event) => onFavoriteFilterChange(toYesNo(event.target.value))}
        aria-label="按收藏筛选"
      >
        <option value="">收藏：全部</option>
        <option value="yes">已收藏</option>
        <option value="no">未收藏</option>
      </select>
      <select
        className="select"
        value={forwardFilter}
        onChange={(event) => onForwardFilterChange(toYesNo(event.target.value))}
        aria-label="按转发筛选"
      >
        <option value="">转发：全部</option>
        <option value="yes">已转发</option>
        <option value="no">未转发</option>
      </select>
      <span className="spacer" />
      <div className="seg">
        <button className={view === "table" ? "active" : ""} onClick={() => onViewChange("table")}>表格</button>
        <button className={view === "grid" ? "active" : ""} onClick={() => onViewChange("grid")}>卡片</button>
      </div>
    </div>
  );
}
