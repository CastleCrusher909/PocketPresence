export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const rand = (a = 0, b = 1) => a + Math.random() * (b - a);
export const randInt = (a, b) => Math.floor(rand(a, b + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const dist = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);
export const yardToZ = (y) => 50 - y;   // y = yards from the offense's own goal line
export const zToYard = (z) => 50 - z;

export function gauss() {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function weighted(entries) {
  const total = entries.reduce((s, e) => s + e[1], 0);
  let r = Math.random() * total;
  for (const [item, w] of entries) { if ((r -= w) <= 0) return item; }
  return entries[entries.length - 1][0];
}

export function wrapAngle(a) {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

export function angleLerp(a, b, t) {
  return a + wrapAngle(b - a) * clamp(t, 0, 1);
}

export function ordinal(n) {
  return ['', '1st', '2nd', '3rd', '4th'][n] || `${n}th`;
}

export function fmtClock(sec) {
  sec = Math.max(0, Math.ceil(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Describe a field position (yards from own goal) as "OWN 25" / "OPP 30" / "50".
export function fieldPosLabel(y, ownAbbr, oppAbbr) {
  const yi = Math.round(y);
  if (yi === 50) return '50';
  return yi < 50 ? `${ownAbbr} ${yi}` : `${oppAbbr} ${100 - yi}`;
}
