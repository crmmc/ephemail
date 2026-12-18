interface Props {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export default function AutoRefreshToggle({ checked, onChange }: Props) {
  return (
    <label className="auto-refresh-toggle" title="每 10 秒自动检查一次新邮件">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>自动刷新</span>
    </label>
  );
}
