// Ad-hoc browser driver: node scripts/shot.mjs out.png [script.js]
// script.js exports default async (page) => {...} run before the screenshot.
import { chromium } from '@playwright/test';
import path from 'node:path';
const [out, script] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto('http://localhost:5177/');
await page.waitForSelector('[data-testid=plan-canvas]');
if (script) {
  const mod = await import(path.resolve(script));
  await mod.default(page);
}
await page.waitForTimeout(300);
await page.screenshot({ path: out });
if (errors.length) console.log('ERRORS:\n' + errors.join('\n'));
await browser.close();
