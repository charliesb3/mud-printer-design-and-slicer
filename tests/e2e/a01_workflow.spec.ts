import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { lineTool, state, waitGenerated, setNum } from './helpers';

const CTRL = '/Users/charliebritton/projects/mudprintersoftware/pi-interface';
const PY = `${CTRL}/.venv/bin/python`;

test('A1 straight wall: full Designer → Assembly → Systems → Simulation → Export → Save/Open', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('project-name').fill('A1 wall');
  // Designer: one 60 in wall
  await lineTool(page, [
    [30, 60],
    [90, 60],
  ]);
  let s = await state(page);
  expect(s.project.walls.length).toBe(1);
  const w = s.project.walls[0];
  expect(w.shape.nodes).toEqual([{ x: 30, y: 60 }, { x: 90, y: 60 }]);
  expect(w.thickness).toBe(10);
  expect(w.kind).toBe('thick');
  expect(w.alignment).toBe('center');
  await page.screenshot({ path: 'artifacts/e2e/a01-design.png' });

  // Assembly: 24 in tall (default section) — verify readouts
  await page.getByTestId('stage-assembly').click();
  await setNum(page, 'section-0-height', 24);
  await expect(page.getByTestId('total-height')).toHaveText('24.00 in');
  await expect(page.getByTestId('layer-count')).toHaveText('48');

  // Wall Systems: Hollow is the default; generate
  await page.getByTestId('stage-systems').click();
  await page.getByTestId('generate').click();
  await waitGenerated(page);
  await expect(page.getByTestId('chip-construction')).toHaveText(/current/);
  await expect(page.getByTestId('final-ok')).toBeVisible();
  await page.screenshot({ path: 'artifacts/e2e/a01-systems.png' });

  // Simulation
  await page.getByTestId('stage-simulate').click();
  await expect(page.getByTestId('plan-status')).toHaveText(/current/);
  await page.getByTestId('play').click();
  await page.waitForTimeout(800);
  await page.getByTestId('play').click();
  const ctx = await page.getByTestId('sim-context').innerText();
  expect(ctx).toMatch(/Lift/);
  await page.screenshot({ path: 'artifacts/e2e/a01-sim.png' });

  // Export
  await page.getByTestId('stage-export').click();
  await expect(page.getByTestId('job-executable')).toHaveText('Executable');
  await page.getByTestId('fidelity').click();
  await expect(page.getByTestId('fidelity-report')).toContainText('✓ identical');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-mudjob').click()]);
  fs.mkdirSync('artifacts/e2e', { recursive: true });
  const jobPath = 'artifacts/e2e/a01.mudjob';
  await dl.saveAs(jobPath);
  const out = execFileSync(PY, ['scripts/controller_check.py', CTRL, jobPath]).toString();
  const res = JSON.parse(out.trim().split('\n')[0]);
  expect(res.accepted).toBe(true);
  expect(res.executable).toBe(true);
  expect(res.lifts).toBe(2);
  expect(res.classified).toBe(true);

  // Save → New → Open
  const genHash = (await state(page)).gen.hash;
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save').click()]);
  const designPath = 'artifacts/e2e/a01.muddesign';
  await dl2.saveAs(designPath);
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('new').click();
  s = await state(page);
  expect(s.project.walls.length).toBe(0);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open').click()]);
  await chooser.setFiles(designPath);
  await page.waitForFunction(() => (window as any).__mud.useStore.getState().project.walls.length === 1);
  s = await state(page);
  expect(s.project.walls[0].id).toBe(w.id);
  expect(s.project.walls[0].shape).toEqual(w.shape);
  // derived state is not falsely current
  await expect(page.getByTestId('chip-construction')).toHaveText(/none/);
  // reopened project regenerates the same intent
  await page.getByTestId('stage-systems').click();
  await page.getByTestId('generate').click();
  await waitGenerated(page);
  expect((await state(page)).gen.hash).toBe(genHash);
});
