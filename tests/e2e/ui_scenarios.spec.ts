import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import { clickWorld, dragWorld, lineTool, state, waitGenerated, setNum } from './helpers';

const topo = (page: Page, s = 'base') => page.evaluate((st) => (window as any).__mud.topology(st), s);

test('A3 junction vs crossing: move the T apart and back', async ({ page }) => {
  await page.goto('/');
  await lineTool(page, [[10, 50], [110, 50]]);
  await lineTool(page, [[40, 50], [40, 90]]);
  await lineTool(page, [[80, 20], [80, 90]]);
  let t = await topo(page);
  expect(t.junctions.length).toBe(1);
  expect(t.crossings.length).toBe(1);
  const key = t.junctions[0].key;
  // drag the branch away (select tool)
  await page.getByTestId('tool-select').click();
  await page.evaluate(() => (window as any).__mud.useStore.getState().set({ snaps: { grid: true, endpoints: false, paths: false, junctions: false, ortho: false } }));
  await dragWorld(page, [40, 75], [46, 81]);
  t = await topo(page);
  expect(t.junctions.length).toBe(0);
  await page.screenshot({ path: 'artifacts/e2e/a03-apart.png' });
  // drag back: the same relationship (same key) returns
  await dragWorld(page, [46, 81], [40, 75]);
  t = await topo(page);
  expect(t.junctions.length).toBe(1);
  expect(t.junctions[0].key).toBe(key);
  // crossing is not a junction until explicitly connected
  await clickWorld(page, 80, 50);
  await expect(page.getByTestId('crossing-inspector')).toBeVisible();
  await page.getByTestId('crossing-connected').check();
  expect((await state(page)).project.connectedCrossings.length).toBe(1);
  await page.screenshot({ path: 'artifacts/e2e/a03-back.png' });
});

test('A4 Base/Variant identity', async ({ page }) => {
  await page.goto('/');
  await lineTool(page, [[10, 30], [100, 30]]);
  await lineTool(page, [[10, 70], [100, 70]]);
  let s = await state(page);
  const [A, B] = s.project.walls;
  await page.getByTestId('add-variant').click();
  s = await state(page);
  const vid = s.activeState;
  expect(vid).not.toBe('base');
  // opening on A in the variant only
  await page.getByTestId('tool-opening').click();
  await clickWorld(page, 55, 30);
  await page.getByTestId('tool-select').click();
  // remove inherited B in the variant
  await clickWorld(page, 55, 70);
  await page.getByTestId('delete').click();
  // add a new wall in the variant
  await lineTool(page, [[10, 50], [100, 50]]);
  // change A's thickness while the variant is active
  await page.getByTestId('tool-select').click();
  await clickWorld(page, 20, 30);
  await setNum(page, 'wall-thickness', 14);
  s = await state(page);
  const v = s.project.variants[0];
  expect(v.removed).toEqual([B.id]);
  expect(s.project.walls.find((w: any) => w.id === A.id).thickness).toBe(14);
  expect(s.project.walls.filter((w: any) => w.id === A.id).length).toBe(1); // one wall, not a fork
  const C = s.project.walls.find((w: any) => w.origin === vid);
  expect(C).toBeDefined();
  expect(s.project.openings.length).toBe(1);
  expect(s.project.openings[0].stateId).toBe(vid);
  await page.screenshot({ path: 'artifacts/e2e/a04-variant.png' });
  // Base still has B and no C; the opening does not apply to Base
  await page.getByTestId('state-base').click();
  s = await state(page);
  expect(s.activeState).toBe('base');
  await page.screenshot({ path: 'artifacts/e2e/a04-base.png' });
  const inBase = await page.evaluate(() => {
    const p = (window as any).__mud.useStore.getState().project;
    return p.walls.filter((w: any) => w.origin === 'base').map((w: any) => w.id);
  });
  expect(inBase).toEqual([A.id, B.id]);
});

test('A16/A17 lifecycle, simulation, speed-only re-timing, upstream staleness', async ({ page }) => {
  await page.goto('/');
  // multi-wall, multi-system, multi-lift building
  await page.evaluate(() => {
    const st = (window as any).__mud.useStore.getState();
    st.update((d: any) => {
      const mk = (id: string, shape: any, over: any = {}) => ({ id, name: id, shape, kind: 'thick', thickness: 10, alignment: 'center', cornerStyle: 'miter', endShape: 'square', systemId: 'sys_hollow', origin: 'base', ...over });
      const L = (a: number, b: number, c: number, e: number) => ({ type: 'path', nodes: [{ x: a, y: b }, { x: c, y: e }], closed: false });
      d.walls.push(mk('w1', L(15, 15, 75, 15), { systemId: 'sys_interleaved' }));
      d.walls.push(mk('w2', L(75, 15, 75, 70), { systemId: 'sys_interleaved' }));
      d.walls.push(mk('w3', L(75, 70, 15, 70), { systemId: 'sys_interleaved' }));
      d.walls.push(mk('w4', L(15, 70, 15, 15), { systemId: 'sys_interleaved' }));
      d.walls.push(mk('w5', { type: 'circle', cx: 98, cy: 98, r: 14 }, { systemId: 'sys_chained' }));
      d.walls.push(mk('w6', L(75, 42, 98, 42), { kind: 'thin', systemId: 'sys_thin' }));
      d.assembly.sections[0].height = 30;
    });
  });
  await page.getByTestId('stage-systems').click();
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('construction-status')).toHaveText(/Generating|Current/);
  await waitGenerated(page);
  await expect(page.getByTestId('construction-status')).toHaveText('Current');
  await page.getByTestId('view-3d').click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: 'artifacts/e2e/a16-systems-3d.png' });
  await page.getByTestId('view-plan').click();
  await page.getByTestId('show-route').check();
  await page.screenshot({ path: 'artifacts/e2e/a15-route.png' });
  // construction change → stale
  await setNum(page, 'interleaved-count', 3);
  await expect(page.getByTestId('construction-status')).toHaveText('Stale');
  await expect(page.getByTestId('chip-plan')).toHaveText(/stale/);
  await page.getByTestId('generate').click();
  await waitGenerated(page);
  await expect(page.getByTestId('construction-status')).toHaveText('Current');
  const s1 = await state(page);
  // Simulation
  await page.getByTestId('stage-simulate').click();
  await expect(page.getByTestId('plan-status')).toHaveText(/current/);
  const lifts = await page.getByTestId('lift-table').locator('tbody tr').count();
  expect(lifts).toBe(2);
  const total1 = await page.getByTestId('total-time').innerText();
  await page.getByTestId('scrub').focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('PageUp');
  const ctxA = await page.getByTestId('sim-context').innerText();
  await page.screenshot({ path: 'artifacts/e2e/a17-sim-3d.png' });
  await page.getByTestId('sim-view').selectOption('top');
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'artifacts/e2e/a17-sim-top.png' });
  await page.getByTestId('play').click();
  await page.waitForTimeout(700);
  await page.getByTestId('play').click();
  const ctxB = await page.getByTestId('sim-context').innerText();
  expect(ctxA).not.toEqual(ctxB);
  // speed-only edit: re-time, no regeneration, same plan geometry/order
  await setNum(page, 'print-speed', 300);
  const s2 = await state(page);
  expect(s2.gen.hash).toBe(s1.gen.hash);
  expect(s2.planHash).toBe(s1.planHash);
  await expect(page.getByTestId('plan-status')).toHaveText(/current/);
  const total2 = await page.getByTestId('total-time').innerText();
  expect(total2).not.toEqual(total1);
  // upstream geometry edit → plan stale
  await page.evaluate(() => (window as any).__mud.useStore.getState().update((d: any) => { d.walls[0].thickness = 12; }));
  await expect(page.getByTestId('plan-status')).toHaveText(/stale/);
});

test('A20 Save/Open substantial project', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const st = (window as any).__mud.useStore.getState();
    st.update((d: any) => {
      const mk = (id: string, shape: any, over: any = {}) => ({ id, name: id, shape, kind: 'thick', thickness: 10, alignment: 'center', cornerStyle: 'miter', endShape: 'square', systemId: 'sys_hollow', origin: 'base', ...over });
      const L = (a: number, b: number, c: number, e: number) => ({ type: 'path', nodes: [{ x: a, y: b }, { x: c, y: e }], closed: false });
      d.name = 'A20 house';
      d.walls.push(mk('w1', L(10, 10, 80, 10), { systemId: 'sys_skin-web' }));
      d.walls.push(mk('w2', L(80, 10, 80, 60), { systemId: 'sys_parallel', alignment: 'left' }));
      d.walls.push(mk('w3', L(40, 10, 40, 50), { kind: 'thin', systemId: 'sys_thin' }));
      d.walls.push(mk('w4', { type: 'path', closed: false, nodes: [{ x: 10, y: 80, hout: { x: 20, y: 0 } }, { x: 60, y: 100, hin: { x: -20, y: 0 } }] }, { systemId: 'sys_linked' }));
      d.walls.push(mk('w5', { type: 'circle', cx: 100, cy: 95, r: 15 }, { systemId: 'sys_chained' }));
      d.variants.push({ id: 'v1', name: 'Upper', removed: ['w3'] });
      d.walls.push(mk('w6', L(10, 40, 30, 40), { origin: 'v1', systemId: 'sys_interleaved' }));
      d.openings.push({ id: 'o1', hostId: 'w1', s: 35, width: 12, sill: 2, height: 16, shape: 'lens', header: false, transform: 'plumb', stateId: null });
      d.openings.push({ id: 'o2', hostId: 'w5', s: 30, width: 10, sill: 8, height: 10, shape: 'rect', header: true, transform: 'follow', stateId: 'v1' });
      d.trims.push({ id: 't1', wallId: 'w4', s0: 5, s1: 9, stateId: 'v1' });
      d.junctions['w1:end|w2:start'] = { treatment: 'round' };
      d.assembly.sections = [
        { id: 's1', name: 'Ground', height: 12, stateId: 'base', end: { dx: 0, dy: 0, rot: 0, scale: 1 } },
        { id: 's2', name: 'Upper', height: 12, stateId: 'v1', end: { dx: 1, dy: 0.5, rot: 2, scale: 0.98 } },
      ];
      d.assembly.scaleMode = 'preserve-physical';
      d.topCuts.push({ id: 'c1', name: 'Gable', kind: 'curved', wallIds: ['w2'], x: 80, y: 35, angle: 90, z0: 24, slope: 0.2, stepLength: 12, stepHeight: 3, radius: 40 });
      d.material.maxOverhang = 0.4;
      d.systems.find((x: any) => x.type === 'parallel').pathCount = 4;
    });
  });
  const before = (await state(page)).project;
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save').click()]);
  const f = 'artifacts/e2e/a20.muddesign';
  await dl.saveAs(f);
  expect(JSON.parse(fs.readFileSync(f, 'utf8')).format).toBe('mud-designer-project');
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('new').click();
  expect((await state(page)).project.walls.length).toBe(0);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open').click()]);
  await chooser.setFiles(f);
  await page.waitForFunction(() => (window as any).__mud.useStore.getState().project.walls.length === 6);
  const after = (await state(page)).project;
  expect(after).toEqual(before);
  await expect(page.getByTestId('chip-construction')).toHaveText(/none/);
  await page.getByTestId('stage-systems').click();
  await page.getByTestId('generate').click();
  await waitGenerated(page);
  await page.getByTestId('stage-simulate').click();
  await expect(page.getByTestId('plan-status')).toHaveText(/current/);
  await page.getByTestId('stage-export').click();
  await expect(page.getByTestId('job-executable')).toBeVisible();
  await page.screenshot({ path: 'artifacts/e2e/a20-export.png' });
});

test('A21 snap reliability with trim, delete, undo/redo', async ({ page }) => {
  await page.goto('/');
  await lineTool(page, [[0, 0], [100, 0]]);
  await lineTool(page, [[0, 60], [100, 60]]);
  await page.evaluate(() => (window as any).__mud.useStore.getState().set({ snaps: { grid: false, endpoints: true, paths: true, junctions: true, ortho: false } }));
  // trim 40..60 of the first wall
  await page.getByTestId('tool-trim').click();
  await dragWorld(page, [40, 0], [60, 0]);
  expect((await state(page)).project.trims.length).toBe(1);
  // delete the second wall
  await page.getByTestId('tool-select').click();
  await clickWorld(page, 50, 60);
  await page.getByTestId('delete').click();
  // probe: draw a line from (x, y) and read where its first point snapped; then restore
  // the store exactly (history included) so probing does not disturb undo/redo
  const end = async (x: number, y: number) => {
    await page.evaluate(() => {
      const s = (window as any).__mud.useStore.getState();
      (window as any).__saved = { project: s.project, past: s.past, future: s.future };
    });
    await lineTool(page, [[x, y], [x + 7.3, y + 23.1]]);
    const s = await state(page);
    const w = s.project.walls[s.project.walls.length - 1];
    const p0 = w.shape.nodes[0];
    await page.evaluate(() => (window as any).__mud.useStore.setState((window as any).__saved));
    return p0;
  };
  // trimmed part does not attract; untrimmed part does; deleted wall does not
  let p = await end(50.3, 0.4);
  expect(p.y).toBeCloseTo(0.4, 3);
  p = await end(20.3, 0.4);
  expect(p.y).toBeCloseTo(0, 6);
  p = await end(30.3, 60.4);
  expect(p.y).toBeCloseTo(60.4, 3);
  // undo the delete → the wall snaps again; redo → it stops
  await page.evaluate(() => (window as any).__mud.useStore.getState().undo());
  p = await end(30.3, 60.4);
  expect(p.y).toBeCloseTo(60, 6);
  await page.evaluate(() => (window as any).__mud.useStore.getState().redo());
  p = await end(30.3, 60.4);
  expect(p.y).toBeCloseTo(60.4, 3);
  // undo the trim → trimmed part snaps again
  await page.evaluate(() => { const s = (window as any).__mud.useStore.getState(); s.undo(); s.undo(); s.undo(); });
  expect((await state(page)).project.trims.length).toBe(0);
  p = await end(50.3, 0.4);
  expect(p.y).toBeCloseTo(0, 6);
});

test('A22 machine envelope preflight; geometry never clipped', async ({ page }) => {
  await page.goto('/');
  await lineTool(page, [[30, 60], [90, 60]]);
  await expect(page.getByTestId('fit-status')).toContainText('Fits');
  await page.getByTestId('tool-select').click();
  await clickWorld(page, 60, 60);
  await setNum(page, 'node-1-x', 140);
  await expect(page.getByTestId('fit-status')).toContainText('Outside');
  const s = await state(page);
  expect(s.project.walls[0].shape.nodes[1].x).toBe(140);
  await page.screenshot({ path: 'artifacts/e2e/a22-outside.png' });
  await page.getByTestId('stage-systems').click();
  await page.getByTestId('generate').click();
  await waitGenerated(page);
  const maxX = await page.evaluate(() => Math.max(...(window as any).__mud.useStore.getState().gen.result.layers[0].beads.flatMap((b: any) => b.pts.map((q: any) => q.x))));
  expect(maxX).toBeGreaterThan(139);
});
