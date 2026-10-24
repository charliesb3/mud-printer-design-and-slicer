import type { Page } from '@playwright/test';

export async function world(page: Page, x: number, y: number) {
  return page.evaluate(([x, y]) => (window as any).__mudView.toClient(x, y), [x, y]);
}

export async function clickWorld(page: Page, x: number, y: number, opts: { shift?: boolean } = {}) {
  const p = await world(page, x, y);
  if (opts.shift) await page.keyboard.down('Shift');
  await page.mouse.click(p.x, p.y);
  if (opts.shift) await page.keyboard.up('Shift');
}

export async function dragWorld(page: Page, a: [number, number], b: [number, number], steps = 8) {
  const p = await world(page, a[0], a[1]);
  const q = await world(page, b[0], b[1]);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(q.x, q.y, { steps });
  await page.mouse.up();
}

export async function state(page: Page) {
  return page.evaluate(() => {
    const s = (window as any).__mud.useStore.getState();
    return JSON.parse(JSON.stringify({ project: s.project, sel: s.sel, stage: s.stage, activeState: s.activeState, gen: { status: s.gen.status, hash: s.gen.result?.hash, findings: s.gen.result?.findings?.length }, planHash: s.plan?.hash }));
  });
}

export async function lineTool(page: Page, pts: [number, number][]) {
  await page.getByTestId('tool-line').click();
  for (const [x, y] of pts) await clickWorld(page, x, y);
  await page.keyboard.press('Escape');
}

export async function setNum(page: Page, testid: string, value: number | string) {
  const inp = page.getByTestId(testid);
  await inp.fill(String(value));
  await inp.press('Enter');
}

export async function waitGenerated(page: Page) {
  await page.waitForFunction(() => {
    const s = (window as any).__mud.useStore.getState();
    return s.gen.status === 'done' || s.gen.status === 'error';
  }, null, { timeout: 120000 });
}
