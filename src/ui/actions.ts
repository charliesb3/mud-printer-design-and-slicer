import { useStore } from './store';
import { BASE } from '../model/types';
import type { Project, Wall } from '../model/types';
import { newId } from '../model/defaults';
import { moveShape, rotateShape, shapeCenter, connectedNetwork } from './editing';
import { globalCurves } from '../arch/layer';
import { crossingKey } from '../arch/topology';

/**
 * Delete selected items in the active state. In a Variant, deleting an
 * inherited (Base) wall removes it from that Variant only; walls that belong
 * to the active state are deleted with everything they own.
 */
export function deleteSelection() {
  const s = useStore.getState();
  const { sel, activeState } = s;
  if (sel.opening) {
    s.update((d) => {
      d.openings = d.openings.filter((o) => o.id !== sel.opening);
    });
    s.select({});
    return;
  }
  if (sel.cut) {
    s.update((d) => {
      d.topCuts = d.topCuts.filter((c) => c.id !== sel.cut);
    });
    s.select({});
    return;
  }
  if (sel.trim) {
    s.update((d) => {
      d.trims = d.trims.filter((t) => t.id !== sel.trim);
    });
    s.select({});
    return;
  }
  if (!sel.walls.length) return;
  s.update((d) => {
    for (const id of sel.walls) {
      const w = d.walls.find((x) => x.id === id);
      if (!w) continue;
      if (activeState !== BASE && w.origin === BASE) {
        const v = d.variants.find((x) => x.id === activeState);
        if (v && !v.removed.includes(id)) v.removed.push(id);
      } else purgeWall(d as Project, id);
    }
  });
  s.select({});
}

export function purgeWall(d: Project, id: string) {
  d.walls = d.walls.filter((w) => w.id !== id);
  d.openings = d.openings.filter((o) => o.hostId !== id);
  d.trims = d.trims.filter((t) => t.wallId !== id);
  for (const v of d.variants) v.removed = v.removed.filter((x) => x !== id);
  for (const c of d.topCuts) c.wallIds = c.wallIds.filter((x) => x !== id);
  d.connectedCrossings = d.connectedCrossings.filter((k) => !k.split('|').includes(id));
}

export function duplicateSelection() {
  const s = useStore.getState();
  if (!s.sel.walls.length) return;
  const off = s.project.machine.grid;
  const ids: string[] = [];
  s.update((d) => {
    for (const id of s.sel.walls) {
      const w = d.walls.find((x) => x.id === id);
      if (!w) continue;
      const copy: Wall = { ...JSON.parse(JSON.stringify(w)), id: newId('w'), name: `${w.name} copy`, origin: s.activeState, shape: moveShape(w.shape, off, -off) };
      d.walls.push(copy);
      ids.push(copy.id);
    }
  });
  s.select({ walls: ids });
}

export function rotateSelection(deg: number) {
  const s = useStore.getState();
  if (!s.sel.walls.length) return;
  const walls = s.project.walls.filter((w) => s.sel.walls.includes(w.id));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const w of walls)
    for (const q of globalCurves.get(w).pts) {
      minX = Math.min(minX, q.x);
      minY = Math.min(minY, q.y);
      maxX = Math.max(maxX, q.x);
      maxY = Math.max(maxY, q.y);
    }
  const c = walls.length === 1 ? shapeCenter(walls[0].shape) : { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  s.update((d) => {
    for (const w of d.walls) if (s.sel.walls.includes(w.id)) w.shape = rotateShape(w.shape, c, deg);
  });
}

export function moveSelection(dx: number, dy: number) {
  const s = useStore.getState();
  s.update((d) => {
    for (const w of d.walls) if (s.sel.walls.includes(w.id)) w.shape = moveShape(w.shape, dx, dy);
  });
}

export function selectConnected() {
  const s = useStore.getState();
  if (!s.sel.walls.length) return;
  s.select({ walls: connectedNetwork(s.project, s.activeState, s.sel.walls) });
}

export function toggleCrossing(a: string, b: string) {
  const key = crossingKey(a, b);
  useStore.getState().update((d) => {
    if (d.connectedCrossings.includes(key)) d.connectedCrossings = d.connectedCrossings.filter((k) => k !== key);
    else d.connectedCrossings.push(key);
  });
}

/** Restore an inherited wall removed in the active Variant. */
export function restoreWall(id: string) {
  const s = useStore.getState();
  s.update((d) => {
    const v = d.variants.find((x) => x.id === s.activeState);
    if (v) v.removed = v.removed.filter((x) => x !== id);
  });
}

/** Show a support finding: select its layer and centre the plan view on it. */
export function focusFinding(layer: number, x: number, y: number) {
  const s = useStore.getState();
  s.set({ layer, view: 'plan' });
  setTimeout(() => window.dispatchEvent(new CustomEvent('mud-focus', { detail: { x, y } })), 30);
}
