import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { world, waitGenerated } from './helpers';

test('responsiveness on a realistic house', async ({ page }) => {
  await page.goto('/');
  const text = fs.readFileSync('tests/e2e/house.muddesign', 'utf8');
  await page.evaluate((t) => {
    const m = (window as any).__mud;
    m.useStore.getState().setProject(m.parseProject(t));
    window.dispatchEvent(new Event('mud-fit'));
  }, text);
  await page.waitForTimeout(300);
  // drag a wall: pointer moves stay fast
  await page.getByTestId('tool-select').click();
  const a = await world(page, 60, 30);
  const b = await world(page, 64, 30);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  const t0 = Date.now();
  for (let i = 1; i <= 30; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 30, a.y);
  const dragMs = (Date.now() - t0) / 30;
  await page.mouse.up();
  // assembly: preliminary analysis + 3D
  const t1 = Date.now();
  await page.getByTestId('stage-assembly').click();
  await expect(page.getByTestId('layer-count')).toHaveText('80');
  const asmMs = Date.now() - t1;
  await page.getByTestId('view-3d').click();
  await page.waitForTimeout(500);
  const t2 = Date.now();
  await page.getByTestId('layer-slider').focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight');
  const sliderMs = (Date.now() - t2) / 10;
  // generation runs in a worker: the UI stays interactive meanwhile
  await page.getByTestId('stage-systems').click();
  await page.getByTestId('view-plan').click();
  await page.getByTestId('generate').click();
  const t3 = Date.now();
  await page.getByTestId('layer-slider').focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  const duringGenMs = (Date.now() - t3) / 5;
  await waitGenerated(page);
  const genMs = await page.evaluate(() => (window as any).__mud.useStore.getState().gen.result.ms);
  console.log(JSON.stringify({ dragMs, asmMs, sliderMs, duringGenMs, genMs }));
  fs.writeFileSync('artifacts/e2e/perf.json', JSON.stringify({ dragMs, asmMs, sliderMs, duringGenMs, genMs }, null, 1));
  expect(dragMs).toBeLessThan(60);
  expect(sliderMs).toBeLessThan(200);
  expect(duringGenMs).toBeLessThan(200);
  await page.screenshot({ path: 'artifacts/e2e/house-systems.png' });
});
