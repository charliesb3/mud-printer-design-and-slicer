// CURVED-HOST OPENING PICKING (2026-10-21): the REAL page in headless Chrome
// (DevTools protocol, real mouse events on the Assembly canvas). One wall
// concept: "+ Self-supporting opening" → hover ANY wall (straight line,
// circle, ellipse, Bézier curve) → it highlights → click → the opening is
// created on that host. No straight / curved category anywhere in the UI.
// usage: node curved_opening_picking.js <page url> <devtools port>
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
  const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
  const out = [];
  const check = (c, m) => { out.push((c ? 'ok  ' : 'FAIL ') + m); if (!c) { console.log(out.join('\n')); process.exit(1); } };
  await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.enable'); await send('Page.navigate', { url: URL_ }); await new Promise(ok => setTimeout(ok, 3000));
  await ev(`new Promise(ok => { const w = () => (typeof addPrimitive === 'function' && typeof asmProfileBegin === 'function') ? ok() : setTimeout(w, 100); w(); })`);
  // ---- the Designer: four free-standing walls, drawn with the real tools ----
  const ids = await ev(`(async () => {
    setWorkspace('designer');
    addPrimitive('LinePath'); const L = layer.source_paths[layer.source_paths.length - 1];
    L.start = [0, 0]; L.end = [160, 0]; _computePrimitivePoints(L);
    addPrimitive('CirclePath'); const C = layer.source_paths[layer.source_paths.length - 1];
    C.cx = 320; C.cy = 60; _computePrimitivePoints(C);
    addPrimitive('EllipsePath'); const E = layer.source_paths[layer.source_paths.length - 1];
    E.cx = 560; E.cy = 60; E.rx = 90; E.ry = 50; _computePrimitivePoints(E);
    drawPts = [[0, 260], [220, 260], [70, 360], [150, 160]]; finishCurve();     // the Curve tool: a cubic S
    const B = layer.source_paths[layer.source_paths.length - 1];
    layer.source_paths.push({ id: 'oldq', type: 'QuadBezierPath', label: 'Curve 9', closed: false, role: 'free', visible: true,
                              start: [320, 260], end: [560, 260], control: [440, 380] });   // an older (quadratic) curve
    _computePrimitivePoints(layer.source_paths[layer.source_paths.length - 1]);
    setWallProps([L.id, C.id, E.id, B.id, 'oldq'], { thickness: 10 });
    historyCheckpoint();
    setWorkspace('assembly');
    asm.state.sections = [{ design_id: asm.state.sections[0].design_id, height: 48, transform: { profile: 'linear', shift: [0, 0], scale_in: 0 } }];
    asm.state.layer_height = 1; asm.state.max_overhang = 1;
    await asmResolve();
    return { line: L.id, circle: C.id, ellipse: E.id, curve: B.id, quad: 'oldq', types: [L.type, C.type, E.type, B.type, 'QuadBezierPath'] };
  })()`);
  check(ids.types.join() === 'LinePath,CirclePath,EllipsePath,CubicBezierPath,QuadBezierPath',
        'walls drawn: line, circle, ellipse, cubic S curve, an older quadratic curve (' + ids.types.join(', ') + ')');
  const pickOne = async (name, key) => {
    // choose the operation (the real button), then look at the canvas
    await ev(`(() => { asmProfileDone && asm.profSel && asmProfileDone(); asm.elevation = null;
      Object.assign(asm.view, { yaw: 0.6, pitch: 0.5, zoom: 1, px: 0, py: 0 }); asmProfileBegin('opening'); asmDrawPreview(); })()`);
    const txt = await ev(`(() => { const t = []; const g = document.getElementById('asm-canvas').getContext('2d'); return [...document.querySelectorAll('#asm-profiles *')].map(n => n.childElementCount ? '' : (n.textContent || '')).join(' | '); })()`);
    check(!/straight|curved/i.test(txt), `${name}: the Profiles column names no wall category ("${txt.slice(0, 120)}…")`);
    // a point on this wall at mid-height, as the canvas draws it → page coordinates
    const pt = await ev(`(() => {
      const t = _asmProfileTargets()[${JSON.stringify(key)}]; if (!t) return null;
      const L = asm.lastProj, top = _asmStackTop(), r = document.getElementById('asm-canvas').getBoundingClientRect();
      const best = [0.3, 0.4, 0.6, 0.7].map(f => L.P(..._asmWallPoint(t, f * t.length, top / 2)))
        .find(([x, y]) => x > 20 && y > 20 && x < r.width - 20 && y < r.height - 20);
      const hi = L.P(..._asmWallPoint(t, 0.35 * t.length, top));
      return best ? { x: r.left + best[0], y: r.top + best[1], hx: hi[0], hy: hi[1] } : null; })()`);
    check(!!pt, `${name}: it is an eligible wall, on screen`);
    await mouse('mouseMoved', pt.x, pt.y);
    await new Promise(ok => setTimeout(ok, 100));
    const hov = await ev(`asm.profHover`);
    check(hov === key, `${name}: hovering it HIGHLIGHTS it (profHover = ${hov})`);
    const white = await ev(`(() => { const g = document.getElementById('asm-canvas').getContext('2d');
      const d = g.getImageData(Math.round(${pt.hx}) - 3, Math.round(${pt.hy}) - 3, 7, 7).data;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 240 && d[i + 1] > 240 && d[i + 2] > 240) return true; return false; })()`);
    check(white, `${name}: drawn in the hover colour along the wall`);
    const n0 = await ev(`asm.state.profiles.length`);
    await mouse('mousePressed', pt.x, pt.y); await mouse('mouseReleased', pt.x, pt.y);
    await ev(`new Promise(ok => { const t0 = Date.now(); const w = () => (asm.state.profiles.length > ${n0} && asm.resolved && !asm.resolving) || Date.now() - t0 > 60000 ? ok() : setTimeout(w, 100); w(); })`);
    await ev(`new Promise(ok => setTimeout(ok, 500))`);
    const res = await ev(`(() => { const p = asm.state.profiles[asm.state.profiles.length - 1];
      const r = (asm.resolved.profiles || []).find(x => x.id === p.id);
      return { n: asm.state.profiles.length, wall: p.wall, kind: p.kind, valid: r && r.valid, errors: r && r.errors, layers: r ? r.layers.length : 0,
               pick: !!asm.profPick, edit: asm.profSel === p.id }; })()`);
    check(res.n === n0 + 1 && res.kind === 'opening' && res.wall.source === key && res.wall.edge == null && !res.pick && res.edit,
          `${name}: clicking it creates the self-supporting opening ON IT and enters editing`);
    check(res.valid && res.layers > 0, `${name}: the opening resolves self-supporting (${res.layers} cut layers${res.errors && res.errors.length ? ' — ' + res.errors.join('; ') : ''})`);
  };
  // the canvas prompt: one wall concept
  await ev(`(() => { asmProfileBegin('opening'); asmDrawPreview(); })()`);
  const prompt = await ev(`(() => { const msgs = []; const g = document.getElementById('asm-canvas').getContext('2d');
    const f = g.fillText; g.fillText = function (s, ...a) { msgs.push(String(s)); return f.call(this, s, ...a); }; asmDrawPreview(); g.fillText = f;
    return msgs.find(s => /SELF-SUPPORTING OPENING/.test(s)) || ''; })()`);
  check(/click a wall/.test(prompt) && !/straight|curved/i.test(prompt), `the canvas prompt says "click a wall" ("${prompt}")`);
  await ev(`asmProfileCancelPick()`);
  await pickOne('straight line', ids.line);
  await pickOne('circle', ids.circle);
  await pickOne('ellipse', ids.ellipse);
  await pickOne('cubic Bézier S curve', ids.curve);
  await pickOne('older quadratic curve', ids.quad);
  console.log(out.join('\n'));
  console.log('CURVED OPENING PICKING PASSED');
  process.exit(0);
})().catch(e => { console.log(String(e && e.stack || e)); process.exit(1); });
