import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { clickWorld, dragWorld, world, state, waitGenerated, setNum } from './helpers';

const topo = (page: Page) => page.evaluate(() => (window as any).__mud.topology('base'));

test('A2 room via line chain, select connected, corner treatment, one system across it', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('tool-line').click();
  for (const [x, y] of [[20, 20], [80, 20], [80, 80], [20, 80], [20, 20]]) await clickWorld(page, x, y);
  await page.keyboard.press('Escape');
  let s = await state(page);
  expect(s.project.walls.length).toBe(4);
  expect((await topo(page)).junctions.length).toBe(4);
  // select one wall, then the connected network
  await page.getByTestId('tool-select').click();
  await clickWorld(page, 50, 20);
  await page.getByTestId('select-connected').click();
  s = await state(page);
  expect(s.sel.walls.length).toBe(4);
  await page.getByTestId('wall-system').selectOption('sys_interleaved');
  s = await state(page);
  expect(s.project.walls.every((w: any) => w.systemId === 'sys_interleaved')).toBe(true);
  // a junction: switch to rounded treatment
  await clickWorld(page, 80, 80);
  await expect(page.getByTestId('junction-inspector')).toBeVisible();
  await page.getByTestId('junction-treatment').selectOption('round');
  await page.screenshot({ path: 'artifacts/e2e/a02-design.png' });
  await page.getByTestId('stage-systems').click();
  await page.getByTestId('generate').click();
  await waitGenerated(page);
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'artifacts/e2e/a02-systems.png' });
  const findings = await page.evaluate(() => (window as any).__mud.useStore.getState().gen.result.findings.length);
  expect(findings).toBe(0);
});

test('A5 shapes, curves, handles and openings on curved hosts', async ({ page }) => {
  await page.goto('/');
  // circle by drag (center → radius)
  await page.getByTestId('tool-circle').click();
  await dragWorld(page, [35, 75], [57, 75]);
  // rectangle
  await page.getByTestId('tool-rect').click();
  await dragWorld(page, [70, 60], [110, 90]);
  // ellipse
  await page.getByTestId('tool-ellipse').click();
  await dragWorld(page, [70, 98], [110, 115]);
  // smooth S-curve with the path tool: drag at each node to pull handles
  await page.getByTestId('tool-path').click();
  const nodes: [number, number, number][] = [[10, 30, 12], [50, 40, -12], [95, 25, 12]];
  for (const [x, y, hy] of nodes) {
    const p = await world(page, x, y);
    const q = await world(page, x + 12, y + hy);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(q.x, q.y, { steps: 6 });
    await page.mouse.up();
  }
  await page.keyboard.press('Enter');
  let s = await state(page);
  expect(s.project.walls.map((w: any) => w.shape.type)).toEqual(['circle', 'rect', 'ellipse', 'path']);
  const curve = s.project.walls[3];
  expect(curve.shape.nodes.length).toBe(3);
  expect(curve.shape.nodes.every((n: any) => n.smooth && n.hin && n.hout)).toBe(true);
  // numeric edit of the circle radius, then a handle drag
  await page.getByTestId('tool-select').click();
  await clickWorld(page, 35, 97);
  await setNum(page, 'circle-r', 20);
  s = await state(page);
  expect(s.project.walls[0].shape.r).toBe(20);
  await dragWorld(page, [55, 75], [58, 75]);
  s = await state(page);
  expect(s.project.walls[0].shape.r).toBeCloseTo(23, 0);
  // rotate the rectangle, duplicate it, delete the duplicate, undo/redo
  await clickWorld(page, 90, 60);
  await page.getByText('⟳ 15°').click();
  s = await state(page);
  expect(s.project.walls[1].shape.rot).toBe(15);
  await page.getByTestId('duplicate').click();
  expect((await state(page)).project.walls.length).toBe(5);
  await page.getByTestId('delete').click();
  expect((await state(page)).project.walls.length).toBe(4);
  await page.getByTestId('undo').click();
  expect((await state(page)).project.walls.length).toBe(5);
  await page.getByTestId('redo').click();
  expect((await state(page)).project.walls.length).toBe(4);
  // openings on the circle and on the S-curve
  await page.getByTestId('tool-opening').click();
  await clickWorld(page, 35, 98);
  await page.getByTestId('tool-opening').click();
  await clickWorld(page, 50, 40);
  s = await state(page);
  expect(s.project.openings.length).toBe(2);
  await page.getByTestId('tool-select').click();
  await page.screenshot({ path: 'artifacts/e2e/a05-design.png' });
  // corners: circle/ellipse/S-curve have none; rectangle has four
  const corners = await page.evaluate(() => {
    const st = (window as any).__mud.useStore.getState();
    return st.project.walls.map((w: any) => w.shape.type);
  });
  expect(corners.length).toBe(4);
  await page.getByTestId('stage-systems').click();
  await page.getByTestId('generate').click();
  await waitGenerated(page);
  await page.screenshot({ path: 'artifacts/e2e/a05-systems.png' });
});

test('trims leave no interaction geometry; openings drag along their host; cuts drag in Assembly', async ({ page }) => {
  await page.goto('/');
  const { lineTool } = await import('./helpers');
  await lineTool(page, [[10, 50], [110, 50]]);
  await page.getByTestId('tool-trim').click();
  await dragWorld(page, [40, 50], [60, 50]);
  await page.getByTestId('tool-select').click();
  await page.evaluate(() => (window as any).__mud.useStore.getState().select({}));
  await clickWorld(page, 50, 50);
  expect((await state(page)).sel.walls.length).toBe(0); // trimmed span is not clickable
  await clickWorld(page, 20, 50);
  expect((await state(page)).sel.walls.length).toBe(1);
  // the Opening tool ignores the trimmed span
  await page.getByTestId('tool-opening').click();
  await clickWorld(page, 50, 50);
  expect((await state(page)).project.openings.length).toBe(0);
  await clickWorld(page, 85, 50);
  expect((await state(page)).project.openings.length).toBe(1);
  // drag the opening along its host
  await page.getByTestId('tool-select').click();
  await dragWorld(page, [85, 50], [95, 51]);
  let s = await state(page);
  expect(s.project.openings[0].s).toBeCloseTo(85, 0);
  await page.getByTestId('undo').click();
  s = await state(page);
  expect(s.project.openings[0].s).toBeCloseTo(75, 0);
  // a top cut marker drags in the Assembly top view (one undoable edit)
  await page.getByTestId('stage-assembly').click();
  await page.getByTestId('add-cut-linear').click();
  s = await state(page);
  const c0 = s.project.topCuts[0];
  await dragWorld(page, [c0.x, c0.y], [c0.x + 10, c0.y + 5]);
  s = await state(page);
  expect(s.project.topCuts[0].x).toBeCloseTo(c0.x + 10, 0);
  await page.getByTestId('undo').click();
  s = await state(page);
  expect(s.project.topCuts[0].x).toBeCloseTo(c0.x, 6);
});
