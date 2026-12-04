// CUBIC BÉZIER CURVE in the Designer (2026-10-21): the REAL page in headless
// Chrome with real mouse events on the Designer canvas.
//   Curve tool: click start → click end → click START handle → click END
//   handle → a CubicBezierPath (live preview between); selecting it exposes
//   both endpoints + both handles; each handle drags independently, the
//   endpoints stay fixed; an older QuadBezierPath shows its exact cubic
//   handles and is elevated (no visible change) when one is dragged.
// usage: node cubic_curve_ui.js <page url> <devtools port>
const [, , URL_, PORT = '9333'] = process.argv;
(async () => {
  const page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(ok => ws.addEventListener('open', ok));
  let seq = 0; const pending = {};
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pending[m.id]) { pending[m.id](m); delete pending[m.id]; } });
  const send = (method, params = {}) => new Promise(ok => { const id = ++seq; pending[id] = ok; ws.send(JSON.stringify({ id, method, params })); });
  const ev = async e => { const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true, timeout: 600000 });
    if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 800)); return r.result.result.value; };
  const out = [];
  const check = (c, m) => { out.push((c ? 'ok  ' : 'FAIL ') + m); if (!c) { console.log(out.join('\n')); process.exit(1); } };
  const sleep = ms => new Promise(ok => setTimeout(ok, ms));
  // world point → page coordinates of the Designer canvas
  const at = async (x, y) => ev(`(() => { const r = canvas.getBoundingClientRect(); const [cx, cy] = worldToCanvas(${x}, ${y});
                                          return [r.left + cx, r.top + cy]; })()`);
  const move = async (x, y) => { const [px, py] = await at(x, y); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'none' }); };
  const click = async (x, y) => { const [px, py] = await at(x, y);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'none' });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'left', clickCount: 1 }); await sleep(30); };
  const drag = async (a, b) => { const [ax, ay] = await at(...a), [bx, by] = await at(...b);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ax, y: ay, button: 'none' });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ax, y: ay, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ax + (bx - ax) * i / 8, y: ay + (by - ay) * i / 8, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: bx, y: by, button: 'left', clickCount: 1 }); await sleep(30); };
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.enable'); await send('Page.navigate', { url: URL_ }); await new Promise(ok => setTimeout(ok, 3000));
  await ev(`new Promise(ok => { const w = () => (typeof setTool === 'function' && typeof finishCurve === 'function') ? ok() : setTimeout(w, 100); w(); })`);
  await ev(`(() => { setWorkspace('designer'); layer.source_paths = []; selectedId = null;
    view.z = 1; view.px = 0; view.py = 0; repaint(); })()`);          // (the whole world in view)

  // ---- CREATE: four real clicks (start, end, start handle, end handle) ----
  await ev(`setTool("curve")`);
  await click(100, 200);
  await click(340, 200);
  check(await ev(`drawPts.length === 2 && /START handle/.test(document.getElementById("hint").textContent)`),
        'after the two endpoints the tool asks for the START handle');
  await move(170, 300);
  const prev = await ev(`(() => { let curve = null; const f = ctx.bezierCurveTo; ctx.bezierCurveTo = function (...a) { curve = a; return f.apply(this, a); };
    repaint(); ctx.bezierCurveTo = f; return curve; })()`);
  check(Array.isArray(prev), 'a LIVE cubic preview is drawn while placing the start handle');
  await click(170, 300);
  await move(270, 100);
  await click(270, 100);
  const made = await ev(`(() => { const p = layer.source_paths[layer.source_paths.length - 1];
    return { n: layer.source_paths.length, type: p.type, start: p.start, end: p.end, c1: p.control1, c2: p.control2, pts: p.points.length, tool }; })()`);
  const near = (a, b, t = 0.6) => Math.hypot(a[0] - b[0], a[1] - b[1]) < t;
  check(made.n === 1 && made.type === 'CubicBezierPath' && near(made.start, [100, 200]) && near(made.end, [340, 200]) &&
        near(made.c1, [170, 300]) && near(made.c2, [270, 100]) && made.pts === 128,
        `four clicks place ONE cubic: start, end, start handle, end handle (${JSON.stringify(made)})`);
  const shape = await ev(`(() => { const p = layer.source_paths[0]; const s = p.points.map(q => q[1] - 200);
    return { up: Math.max(...s), down: -Math.min(...s) }; })()`);
  check(shape.up > 20 && shape.down > 20, `it is a genuine S (bows ${shape.up.toFixed(1)} up and ${shape.down.toFixed(1)} down)`);

  // ---- EDIT: both endpoints + both handles; each handle independent ----
  await ev(`(() => { setTool('edit'); selectedId = layer.source_paths[0].id; repaint(); })()`);
  const hs = await ev(`getHandles(layer.source_paths[0]).map(h => h.key).join(',')`);
  check(hs === 'start,end,control1,control2', `selecting it exposes both endpoints and both handles (${hs})`);
  const guides = await ev(`(() => { const segs = []; const f = ctx.lineTo; ctx.setLineDash = ctx.setLineDash || (() => {});
    ctx.lineTo = function (x, y) { segs.push([x, y]); return f.call(this, x, y); }; repaint(); ctx.lineTo = f;
    const c = (w) => worldToCanvas(...w); const p = layer.source_paths[0];
    const hit = w => segs.some(([x, y]) => Math.hypot(x - c(w)[0], y - c(w)[1]) < 0.5);
    return hit(p.control1) && hit(p.control2); })()`);
  check(guides, 'thin guide lines run from each endpoint to its handle (selected only)');
  const before = await ev(`JSON.stringify(layer.source_paths[0])`);
  const b0 = JSON.parse(before);
  await drag(b0.control1, [b0.control1[0] - 40, b0.control1[1] + 60]);
  let p1 = await ev(`(() => { const p = layer.source_paths[0]; return { s: p.start, e: p.end, c1: p.control1, c2: p.control2, pts: p.points }; })()`);
  check(near(p1.c1, [b0.control1[0] - 40, b0.control1[1] + 60], 1.5) && JSON.stringify(p1.c2) === JSON.stringify(b0.control2) &&
        JSON.stringify(p1.s) === JSON.stringify(b0.start) && JSON.stringify(p1.e) === JSON.stringify(b0.end),
        'dragging the START handle moves only it — end handle and both endpoints unchanged');
  const dd = p1.pts.map((q, i) => Math.hypot(q[0] - b0.points[i][0], q[1] - b0.points[i][1]));
  check(dd[16] > 3 * dd[111], `…and reshapes how the curve LEAVES the start (moved ${dd[16].toFixed(2)} near the start vs ${dd[111].toFixed(2)} near the end)`);
  const mid = JSON.parse(await ev(`JSON.stringify(layer.source_paths[0])`));
  await drag(mid.control2, [mid.control2[0] + 50, mid.control2[1] - 30]);
  const p2 = await ev(`(() => { const p = layer.source_paths[0]; return { s: p.start, e: p.end, c1: p.control1, c2: p.control2, pts: p.points }; })()`);
  check(near(p2.c2, [mid.control2[0] + 50, mid.control2[1] - 30], 1.5) && JSON.stringify(p2.c1) === JSON.stringify(mid.control1) &&
        JSON.stringify(p2.s) === JSON.stringify(mid.start) && JSON.stringify(p2.e) === JSON.stringify(mid.end),
        'dragging the END handle moves only it — start handle and both endpoints unchanged');
  const de = p2.pts.map((q, i) => Math.hypot(q[0] - mid.points[i][0], q[1] - mid.points[i][1]));
  check(de[111] > 3 * de[16], 'and reshapes how the curve APPROACHES the end');
  await ev(`undo()`);
  check(await ev(`JSON.stringify(layer.source_paths[0].control2) === JSON.stringify(${JSON.stringify(mid.control2)})`), 'a handle drag is ONE undo step');
  const unsel = await ev(`(() => { selectedId = null; const segs = []; const f = ctx.lineTo;
    ctx.lineTo = function (x, y) { segs.push([x, y]); return f.call(this, x, y); }; repaint(); ctx.lineTo = f;
    const p = layer.source_paths[0], c = w => worldToCanvas(...w);
    return segs.some(([x, y]) => Math.hypot(x - c(p.control1)[0], y - c(p.control1)[1]) < 0.5 ||
                                 Math.hypot(x - c(p.control2)[0], y - c(p.control2)[1]) < 0.5); })()`);
  check(!unsel, 'unselected: no handle graphics (guides only while selected)');

  // ---- an OLDER quadratic curve: exact cubic handles; elevated on edit, nothing moves ----
  await ev(`(() => { layer.source_paths.push({ id: 'oldq', type: 'QuadBezierPath', label: 'Curve 9', closed: false, role: 'free', visible: true,
      start: [60, 60], end: [340, 80], control: [200, 200] }); _computePrimitivePoints(layer.source_paths[1]); historyCheckpoint();
      selectedId = 'oldq'; setTool('edit'); repaint(); })()`);
  const q0 = JSON.parse(await ev(`JSON.stringify(layer.source_paths[1])`));
  const qh = await ev(`getHandles(layer.source_paths[1]).map(h => [h.key, h.wx, h.wy])`);
  check(qh.map(h => h[0]).join(',') === 'start,end,control1,control2', 'an older quadratic shows the same two handles');
  // pressing its start handle: elevated, the curve unchanged
  const h1 = qh.find(h => h[0] === 'control1');
  { const [px, py] = await at(h1[1], h1[2]);                // press + release on the handle, no motion
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'left', clickCount: 1 }); await sleep(30); }
  const q1 = await ev(`(() => { const p = layer.source_paths[1]; return { type: p.type, pts: p.points, c: p.control }; })()`);
  const dq = Math.max(...q1.pts.map((q, i) => Math.hypot(q[0] - q0.points[i][0], q[1] - q0.points[i][1])));
  check(q1.type === 'CubicBezierPath' && q1.c === undefined && dq < 1e-9,
        `editing its handle elevates it EXACTLY to a cubic (largest sample change ${dq.toExponential(1)} in)`);
  await drag([h1[1], h1[2]], [h1[1] - 30, h1[2] - 150]);
  const q2 = await ev(`(() => { const p = layer.source_paths[1]; const s = p.points.map(q => (q[1] - 60) - (q[0] - 60) * 20 / 280); return { up: Math.max(...s), down: -Math.min(...s) }; })()`);
  check(q2.down > 5 && q2.up > 5, 'and can then become an S');

  console.log(out.join('\n'));
  console.log('CUBIC CURVE UI PASSED');
  process.exit(0);
})().catch(e => { console.log(String(e && e.stack || e)); process.exit(1); });
