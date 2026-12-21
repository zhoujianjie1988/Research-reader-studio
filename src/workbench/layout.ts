export type LayoutPreference = 'auto' | 'desktop' | 'mobile';

export function normalizeLayoutPreference(raw: unknown): LayoutPreference {
  if (raw === 'desktop' || raw === 'mobile' || raw === 'auto') return raw;
  return 'auto';
}

export function resolveMobileMode(
  pref: LayoutPreference,
  env: { coarsePointer?: boolean; noHover?: boolean; urlOverride?: string | null }
): boolean {
  const override = String(env.urlOverride || '').trim().toLowerCase();
  if (override === 'mobile') return true;
  if (override === 'desktop') return false;
  if (pref === 'mobile') return true;
  if (pref === 'desktop') return false;
  return Boolean(env.coarsePointer || env.noHover);
}

export function isTapGesture(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  maxDeltaPx = 8
): boolean {
  if (
    !Number.isFinite(startX) ||
    !Number.isFinite(startY) ||
    !Number.isFinite(endX) ||
    !Number.isFinite(endY)
  ) {
    return false;
  }
  return Math.hypot(endX - startX, endY - startY) <= maxDeltaPx;
}

export function computeKeyboardInset(
  innerHeight: number,
  vvHeight: number,
  vvOffsetTop: number
): number {
  if (!Number.isFinite(innerHeight) || !Number.isFinite(vvHeight)) return 0;
  const offset = Number.isFinite(vvOffsetTop) ? vvOffsetTop : 0;
  const raw = Math.round(innerHeight - vvHeight - offset);
  return raw >= 40 ? raw : 0;
}
