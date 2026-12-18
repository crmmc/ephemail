const pad2 = (value: number): string => String(value).padStart(2, "0");

export function formatDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatRelativeTime(timestamp: number, now: number = Date.now()): string {
  const diff = now - timestamp;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;

  const current = new Date(now);
  const target = new Date(timestamp);
  const dayDiff = Math.round((startOfDay(current) - startOfDay(target)) / 86_400_000);
  if (dayDiff === 0) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (dayDiff === 1) return `昨天 ${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
  if (target.getFullYear() === current.getFullYear()) {
    return `${pad2(target.getMonth() + 1)}-${pad2(target.getDate())}`;
  }
  return `${target.getFullYear()}-${pad2(target.getMonth() + 1)}-${pad2(target.getDate())}`;
}
