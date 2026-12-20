/** The same wording as the server's time labels, for lists where only the moment itself is sent. */
export function timeAgo(at: number, now = Date.now()): string {
  const sec = Math.max(0, Math.floor((now - at) / 1000));
  if (sec < 60) return 'Just now';
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  const days = Math.floor(sec / 86400);
  return days === 1 ? 'Yesterday' : `${days}d ago`;
}

export function timeLeft(until: number, now = Date.now()): string {
  const days = Math.round((until - now) / 86_400_000);
  if (days >= 2) return `in ${days} days`;
  return days === 1 ? 'tomorrow' : 'today';
}
