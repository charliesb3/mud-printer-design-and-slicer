// node scripts/montage.mjs out.png cols a.svg b.svg ...  — grid of SVGs rendered by Chromium
import { chromium } from '@playwright/test';
import fs from 'node:fs';
const [outPng, colsStr, ...files] = process.argv.slice(2);
const cols = +colsStr || 4;
const cell = 330;
const html = `<html><body style="margin:0;background:#fff;display:grid;grid-template-columns:repeat(${cols},${cell}px);gap:4px">` +
  files.map((f) => `<div style="width:${cell}px;height:${cell}px;border:1px solid #ccc;overflow:hidden"><div style="font:11px sans-serif">${f.split('/').pop()}</div>` +
    fs.readFileSync(f, 'utf8').replace(/<svg ([^>]*)width="(\d+)" height="(\d+)"/, (m, a, w, h) => `<svg ${a} viewBox="0 0 ${w} ${h}" width="${cell}" height="${cell - 16}"`) + '</div>').join('') + '</body></html>';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: cols * (cell + 4), height: 400 } });
await page.setContent(html);
await page.screenshot({ path: outPng, fullPage: true });
await browser.close();
