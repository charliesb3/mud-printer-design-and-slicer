export interface Vec {
  x: number;
  y: number;
}

export const v = (x: number, y: number): Vec => ({ x, y });
export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Vec, k: number): Vec => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec, b: Vec): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
export const dist2 = (a: Vec, b: Vec): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const lerp = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const perp = (a: Vec): Vec => ({ x: -a.y, y: a.x }); // left normal
export const neg = (a: Vec): Vec => ({ x: -a.x, y: -a.y });
export const eq = (a: Vec, b: Vec, eps = 1e-9): boolean => Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

export function norm(a: Vec): Vec {
  const l = Math.hypot(a.x, a.y);
  return l > 1e-15 ? { x: a.x / l, y: a.y / l } : { x: 1, y: 0 };
}

export function rot(a: Vec, ang: number): Vec {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return { x: a.x * c - a.y * s, y: a.x * s + a.y * c };
}

export function rotAbout(p: Vec, c: Vec, ang: number): Vec {
  return add(c, rot(sub(p, c), ang));
}

/** Signed angle from a to b in (-π, π]. */
export function angleBetween(a: Vec, b: Vec): number {
  return Math.atan2(cross(a, b), dot(a, b));
}

export function angleOf(a: Vec): number {
  return Math.atan2(a.y, a.x);
}

/** Closest point on segment ab to p; returns parameter t∈[0,1] and distance². */
export function closestOnSegment(p: Vec, a: Vec, b: Vec): { t: number; d2: number; q: Vec } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const q = { x: a.x + dx * t, y: a.y + dy * t };
  return { t, d2: (p.x - q.x) ** 2 + (p.y - q.y) ** 2, q };
}

/** Intersection of segments p1p2 and p3p4 (proper or touching). */
export function segIntersect(p1: Vec, p2: Vec, p3: Vec, p4: Vec): { t: number; u: number; p: Vec } | null {
  const d1 = sub(p2, p1);
  const d2 = sub(p4, p3);
  const den = cross(d1, d2);
  if (Math.abs(den) < 1e-14) return null;
  const w = sub(p3, p1);
  const t = cross(w, d2) / den;
  const u = cross(w, d1) / den;
  if (t < -1e-12 || t > 1 + 1e-12 || u < -1e-12 || u > 1 + 1e-12) return null;
  return { t, u, p: add(p1, mul(d1, t)) };
}

/** Intersection of infinite lines (p, dir d) and (q, dir e). */
export function lineIntersect(p: Vec, d: Vec, q: Vec, e: Vec): { t: number; u: number; p: Vec } | null {
  const den = cross(d, e);
  if (Math.abs(den) < 1e-12) return null;
  const w = sub(q, p);
  const t = cross(w, e) / den;
  const u = cross(w, d) / den;
  return { t, u, p: add(p, mul(d, t)) };
}

export function polylineLength(pts: Vec[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  return L;
}

export function bboxOf(pts: Vec[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export const clamp = (x: number, a: number, b: number): number => (x < a ? a : x > b ? b : x);
export const TAU = Math.PI * 2;
