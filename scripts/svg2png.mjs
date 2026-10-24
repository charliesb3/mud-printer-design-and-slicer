// Rasterize SVG files to PNG with Playwright Chromium: node scripts/svg2png.mjs a.svg [b.svg ...]
import { chromium } from '@playwright/test';
import fs from 'node:fs';
const files = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const f of files) {
  const svg = fs.readFileSync(f, 'utf8');
  const m = svg.match(/width="(\d+)" height="(\d+)"/);
  const w = m ? +m[1] : 1000, h = m ? +m[2] : 800;
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><body style="margin:0;background:#fff">${svg}</body></html>`);
  await page.screenshot({ path: f.replace(/\.svg$/, '.png') });
}
await browser.close();
