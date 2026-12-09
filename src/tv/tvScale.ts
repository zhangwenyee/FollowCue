export function getTvUiScale(): number {
  if (typeof window === 'undefined') return 1;
  const w = window.innerWidth || document.documentElement?.clientWidth || 1920;
  const h = window.innerHeight || document.documentElement?.clientHeight || 1080;
  const scale = Math.min(w / 1920, h / 1080);
  return Math.max(1, Math.min(2.5, scale));
}

export function tvPx(base1080Px: number, scale = getTvUiScale()): string {
  return `${Math.round(base1080Px * scale)}px`;
}
