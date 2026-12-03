// Мелкие общие утилиты.
export const TURN_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
export function sanitizeTurnId(id) {
  const s = String(id ?? "").trim();
  return TURN_ID_RE.test(s) ? s : null;
}
