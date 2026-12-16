// Stylus pressure sensitivity checks (pen vs mouse/touch, toggle).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, waitHttp, launchChrome, openPage, sleep, screenshot } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PY = process.env.PYTHON || 'py';

async function main() {
  const port = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surface_pressure_'));
  const logFd = fs.openSync(path.join(tmp, 'server.log'), 'w');
  const server = spawn(PY, ['server.py', '--port', String(port), '--mock-banana', '--no-browser'], {
    cwd: ROOT, stdio: ['ignore', logFd, logFd],
  });
  let chromeProc = null;
  let cdp = null;
  const failures = [];
  const consoleErrors = [];
  let passed = 0;
  const check = (name, cond, detail = '') => {
    if (cond) { passed++; console.log('ok   ' + name); }
    else { failures.push(name + (detail ? ': ' + detail : '')); console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
  };
  try {
    await waitHttp(`http://127.0.0.1:${port}/api/health`);
    const base = `http://127.0.0.1:${port}`;
    const chrome = await launchChrome(CHROME, path.join(tmp, 'chrome-profile'));
    chromeProc = chrome.proc;
    cdp = await openPage(chrome.port, `${base}/`);
    cdp.on('Runtime.exceptionThrown', (ev) => {
      consoleErrors.push(ev.exceptionDetails?.exception?.description || ev.exceptionDetails?.text || 'exception');
    });
    cdp.on('Runtime.consoleAPICalled', (ev) => {
      if (ev.type === 'error') consoleErrors.push(ev.args.map((a) => a.value ?? a.description ?? '').join(' '));
    });
    await cdp.send('Page.reload');
    for (let i = 0; i < 100; i++) {
      try { if (await cdp.eval('Boolean(window.__surfaceReady)')) break; } catch { /* loading */ }
      await sleep(150);
    }
    await sleep(250);
    const ev = (expr) => cdp.eval(expr);
    const st = (expr) => cdp.eval(`(${expr})`);
    const docToClient = async (x, y) => cdp.eval(`(() => { const r = document.getElementById('doc').getBoundingClientRect(); return [r.left + ${x} * r.width / Surface.state.w, r.top + ${y} * r.height / Surface.state.h]; })()`);
    const clickSel = async (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('missing ' + ${JSON.stringify(sel)}); el.click(); })()`);
    const clearLayer = async () => {
      await ev(`(() => { const l = Surface.state.layers[Surface.state.active]; l.canvas.getContext('2d').clearRect(0, 0, l.canvas.width, l.canvas.height); Surface.renderAll(); Surface.renderNow(); return true; })()`);
      await sleep(80);
    };
    const drawStroke = async (x0, x1, y, pointerType, p0, p1) => {
      const a = await docToClient(x0, y);
      const b = await docToClient(x1, y);
      const res = await ev(`(() => {
        const stage = document.getElementById('stage');
        const mk = (type, x, yy, pressure, buttons) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 77, pointerType: ${JSON.stringify(pointerType)},
          pressure, buttons, button: 0, clientX: x, clientY: yy, isPrimary: true
        });
        stage.dispatchEvent(mk('pointerdown', ${a[0]}, ${a[1]}, ${p0}, 1));
        for (let i = 1; i <= 8; i++) {
          const t = i / 8;
          stage.dispatchEvent(mk('pointermove', ${a[0]} + (${b[0]} - ${a[0]}) * t, ${a[1]}, ${p0} + (${p1} - ${p0}) * t, 1));
        }
        const pressureReadout = document.getElementById('statPressure').textContent;
        stage.dispatchEvent(mk('pointerup', ${b[0]}, ${b[1]}, ${p1}, 0));
        return { pressureReadout };
      })()`);
      await sleep(150);
      return res;
    };
    const columnThickness = (x) => st(`(() => {
      const c = Surface.state.layers[Surface.state.active].canvas;
      const d = c.getContext('2d').getImageData(${Math.round(x)}, 40, 1, 240).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
      return n;
    })()`);

    await ev("(() => { Surface.setTool('brush'); Surface.state.brush.size = 48; Surface.state.brush.hardness = 1; Surface.state.brush.opacity = 1; Surface.state.fg = '#ffffff'; if (document.getElementById('brushSize')) { document.getElementById('brushSize').value = 48; document.getElementById('brushSizeVal').textContent = '48'; } return true; })()");
    check('pressure: pen pressure enabled by default and toggle present', await st("Surface.state.brush.pressureEnabled === true && Boolean(document.getElementById('brushPressure')) && document.getElementById('brushPressure').checked === true"));

    // Mouse and touch must ignore pressure.
    await drawStroke(200, 340, 160, 'mouse', 0.1, 0.95);
    const mouseStart = await columnThickness(200);
    const mouseEnd = await columnThickness(340);
    await clearLayer();
    await drawStroke(200, 340, 160, 'touch', 0.1, 0.95);
    const touchStart = await columnThickness(200);
    const touchEnd = await columnThickness(340);
    await clearLayer();
    check('pressure: mouse and touch strokes keep the chosen size', Math.abs(mouseEnd - mouseStart) <= 3 && Math.abs(touchEnd - touchStart) <= 3 && mouseStart >= 40 && touchStart >= 40, JSON.stringify({ mouseStart, mouseEnd, touchStart, touchEnd }));

    // Pen: light pressure -> thin start, heavy pressure -> thick end.
    const pen = await drawStroke(200, 340, 160, 'pen', 0.1, 0.95);
    const penStart = await columnThickness(200);
    const penEnd = await columnThickness(340);
    check('pressure: pen pressure changes stroke width along the stroke', penStart < 24 && penEnd > 38 && penEnd > penStart * 1.8, JSON.stringify({ penStart, penEnd }));
    check('pressure: status bar shows live pen pressure while drawing', pen.pressureReadout !== '–' && pen.pressureReadout.endsWith('%'), pen.pressureReadout);
    check('pressure: pressure readout resets after pointerup', await st("document.getElementById('statPressure').textContent === '–'"));
    await clearLayer();

    // Pen with pressure disabled -> uniform chosen size.
    await clickSel('#brushPressure');
    await sleep(120);
    check('pressure: checkbox turns pressure off in state', await st("Surface.state.brush.pressureEnabled === false && document.getElementById('brushPressure').checked === false"));
    await drawStroke(200, 340, 160, 'pen', 0.1, 0.95);
    const offStart = await columnThickness(200);
    const offEnd = await columnThickness(340);
    check('pressure: disabled pressure keeps uniform stroke width', Math.abs(offEnd - offStart) <= 3 && offStart >= 40, JSON.stringify({ offStart, offEnd }));
    await clearLayer();

    // Re-enable and check eraser pressure too.
    await clickSel('#brushPressure');
    await sleep(100);
    await ev("(() => { Surface.setTool('brush'); Surface.state.fg = '#ffffff'; Surface.state.brush.size = 60; Surface.state.brush.hardness = 1; Surface.state.brush.opacity = 1; return true; })()");
    const a = await docToClient(200, 220);
    const b = await docToClient(360, 220);
    await ev(`(() => {
      const stage = document.getElementById('stage');
      const mk = (type, x, yy, pressure, buttons) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 78, pointerType: 'mouse', pressure: 0.5, buttons, button: 0, clientX: x, clientY: yy, isPrimary: true });
      stage.dispatchEvent(mk('pointerdown', ${a[0]}, ${a[1]}, 0.5, 1));
      stage.dispatchEvent(mk('pointermove', ${b[0]}, ${b[1]}, 0.5, 1));
      stage.dispatchEvent(mk('pointerup', ${b[0]}, ${b[1]}, 0.5, 0));
      return true;
    })()`);
    await sleep(150);
    await ev("Surface.setTool('eraser'); Surface.state.brush.size = 48; true");
    await drawStroke(200, 340, 220, 'pen', 0.1, 0.95);
    const eraseCol = (x) => st(`(() => {
      const c = Surface.state.layers[Surface.state.active].canvas;
      const d = c.getContext('2d').getImageData(${Math.round(x)}, 150, 1, 160).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
      return n;
    })()`);
    const erStart = await eraseCol(200);
    const erEnd = await eraseCol(340);
    check('pressure: eraser also responds to pen pressure (more pixels left by a light eraser pass)',
      erStart > 30 && erEnd < 30 && erStart > erEnd * 1.5, JSON.stringify({ erStart, erEnd }));

    await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_pressure.png'));
    check('console: no errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join('; '));
  } catch (e) {
    failures.push('exception: ' + (e && e.stack ? e.stack : String(e)));
    console.error('EXCEPTION', e);
    try { if (cdp) await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_pressure_fail.png')); } catch { /* ignore */ }
  } finally {
    try { if (cdp) cdp.close(); } catch { /* ignore */ }
    try { if (chromeProc) chromeProc.kill(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    try { fs.closeSync(logFd); } catch { /* ignore */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.log(' - ' + f);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
