// Surface end-to-end smoke test (Node 24 + system Chrome, no npm packages).
// Starts server.py with the mock Banana bridge, drives headless Chrome via CDP.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  freePort, waitHttp, launchChrome, openPage, sleep, setFiles,
  mouseMove, mouseDown, mouseUp, clickAt, dragPath, key, screenshot,
} from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PY = process.env.PYTHON || 'py';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, c]);
}
function pngBytes(w, h, [r, g, b]) {
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const off = y * (w * 3 + 1);
    rows[off] = 0;
    for (let x = 0; x < w; x++) {
      rows[off + 1 + x * 3] = r;
      rows[off + 2 + x * 3] = g;
      rows[off + 3 + x * 3] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function main() {
  const port = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surface_test_'));
  const logPath = path.join(tmp, 'server.log');
  const logFd = fs.openSync(logPath, 'w');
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
    const chrome = await launchChrome(CHROME, path.join(tmp, 'chrome-profile'));
    chromeProc = chrome.proc;
    cdp = await openPage(chrome.port, `http://127.0.0.1:${port}/`);
    cdp.on('Runtime.exceptionThrown', (ev) => {
      consoleErrors.push(ev.exceptionDetails?.exception?.description || ev.exceptionDetails?.text || 'exception');
    });
    cdp.on('Runtime.consoleAPICalled', (ev) => {
      if (ev.type === 'error') consoleErrors.push(ev.args.map((a) => a.value ?? a.description ?? '').join(' '));
    });
    await cdp.send('Page.reload');
    // wait ready after reload
    for (let i = 0; i < 100; i++) {
      try { if (await cdp.eval('Boolean(window.__surfaceReady)')) break; } catch { /* context loading */ }
      await sleep(150);
    }
    await sleep(400);

    const ev = (expr) => cdp.eval(expr);
    const st = (expr) => cdp.eval(`(${expr})`);
    const waitFor = async (expr, timeout = 12000) => {
      const end = Date.now() + timeout;
      let last;
      while (Date.now() < end) {
        try { if (await cdp.eval(`Boolean(${expr})`)) return; } catch (e) { last = e; }
        await sleep(120);
      }
      throw new Error('waitFor timeout: ' + expr + (last ? ' — ' + last.message : ''));
    };
    const clickSel = async (sel, index = 0) => {
      await cdp.eval(`(() => { const els = document.querySelectorAll(${JSON.stringify(sel)}); if (!els[${index}]) throw new Error('missing selector ' + ${JSON.stringify(sel)}); els[${index}].click(); })()`);
    };
    const setColor = async (sel, value, events = ['input', 'change']) => {
      await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('missing ' + ${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; for (const ev of ${JSON.stringify(events)}) el.dispatchEvent(new Event(ev, { bubbles: true })); })()`);
      await sleep(80);
    };
    const setValue = async (sel, value, events = ['input']) => {
      await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; for (const ev of ${JSON.stringify(events)}) el.dispatchEvent(new Event(ev, { bubbles: true })); })()`);
      await sleep(60);
    };
    const docToClient = async (x, y) => cdp.eval(`(() => { const r = document.getElementById('doc').getBoundingClientRect(); return [r.left + ${x} * r.width / Surface.state.w, r.top + ${y} * r.height / Surface.state.h]; })()`);
    const drag = async (points, steps = 8) => {
      const pts = [];
      for (const [x, y] of points) pts.push(await docToClient(x, y));
      await dragPath(cdp, pts, steps);
      await sleep(120);
    };
    const pixel = (x, y, canvas = 'view') => cdp.eval(`(() => { const c = document.getElementById(${JSON.stringify(canvas)}); const d = c.getContext('2d').getImageData(${Math.round(x)}, ${Math.round(y)}, 1, 1).data; return [d[0], d[1], d[2], d[3]]; })()`);
    const pixelEq = (p, rgb) => p[0] === rgb[0] && p[1] === rgb[1] && p[2] === rgb[2];

    // 1. boot
    check('boot: blank 1280x800 document', await st('Surface.state.w === 1280 && Surface.state.h === 800 && Surface.state.layers.length === 1'));
    check('boot: paint mode accent', await st("document.documentElement.dataset.group === 'paint'"));
    check('boot: canvas background pixel', pixelEq(await pixel(10, 10), [27, 31, 37]), String(await pixel(10, 10)));
    const healthText = await ev("document.getElementById('bananaStatusText').textContent");
    check('banana: mock bridge ready', healthText.includes('Mock'), healthText);

    // 2. canvas colour
    await setColor('#canvasColorTop', '#eef1f4');
    check('canvas colour: state', await st("Surface.state.bgColor === '#eef1f4'"));
    check('canvas colour: pixel', pixelEq(await pixel(10, 10), [238, 241, 244]), String(await pixel(10, 10)));
    check('canvas colour: history', await st('Surface.state.history.index >= 1'));

    // 3. brush
    await setColor('#fgColor', '#ff5230', ['input']);
    await drag([[160, 160], [320, 200], [480, 180]]);
    check('brush: stroke composite pixel', pixelEq(await pixel(320, 192), [255, 82, 48]), String(await pixel(320, 192)));
    check('brush: stroke alpha on layer', await st("(() => { const d = Surface.state.layers[0].canvas.getContext('2d').getImageData(320, 192, 1, 1).data; return d[3] > 0; })()"));

    // 4. layers
    await clickSel('#btnAddLayer');
    await sleep(150);
    check('layers: add creates active top layer', await st('Surface.state.layers.length === 2 && Surface.state.active === 1'));
    await setColor('#fgColor', '#46e1ff', ['input']);
    await drag([[520, 420], [680, 460]]);
    check('layers: top stroke visible', pixelEq(await pixel(600, 440), [70, 225, 255]), String(await pixel(600, 440)));
    check('layers: bottom layer unaffected', await st("(() => { const d = Surface.state.layers[0].canvas.getContext('2d').getImageData(600, 440, 1, 1).data; return d[3] === 0; })()"));
    await clickSel('.layer-row.active .eye');
    await sleep(150);
    check('layers: hide changes composite', pixelEq(await pixel(600, 440), [238, 241, 244]), String(await pixel(600, 440)));
    await clickSel('.layer-row .eye', 0);
    await sleep(150);
    check('layers: show restores composite', pixelEq(await pixel(600, 440), [70, 225, 255]), String(await pixel(600, 440)));
    await setValue('#layerOpacity', '50', ['input', 'change']);
    await sleep(120);
    check('layers: opacity control', await st("Math.abs(Surface.state.layers[Surface.state.active].opacity - 0.5) < 0.001"));
    await setValue('#layerOpacity', '100', ['input', 'change']);
    await sleep(100);
    await setValue('#layerBlend', 'multiply', ['input', 'change']);
    await sleep(100);
    check('layers: blend control', await st("Surface.state.layers[Surface.state.active].blend === 'multiply'"));
    await setValue('#layerBlend', 'source-over', ['input', 'change']);
    await sleep(100);

    // 5. rectangle shape
    await clickSel("[data-tool='rect']");
    await setColor('#fgColor', '#d9ff3d', ['input']);
    await setValue('#brushSize', '6', ['input']);
    await drag([[800, 120], [980, 260]]);
    check('shape: rectangle drawn', pixelEq(await pixel(890, 190), [217, 255, 61]), String(await pixel(890, 190)));

    // 6. bucket fill on new layer
    await clickSel("[data-tool='bucket']");
    await clickSel('#btnAddLayer');
    await sleep(150);
    await setColor('#fgColor', '#b48cff', ['input']);
    let c = await docToClient(100, 600);
    await clickAt(cdp, c[0], c[1]);
    await sleep(250);
    check('bucket: fills transparent layer', pixelEq(await pixel(100, 600), [180, 140, 255]), String(await pixel(100, 600)));

    // 7. gradient
    await clickSel("[data-tool='gradient']");
    await setColor('#fgColor', '#000000', ['input']);
    await setColor('#bgColor', '#ffffff', ['input']);
    await drag([[60, 60], [60, 200]]);
    check('gradient: applied to active layer', pixelEq(await pixel(60, 60), [0, 0, 0]) && (await pixel(60, 190))[0] > 150,
      `${await pixel(60, 60)} / ${await pixel(60, 190)}`);

    // 8. eyedropper samples a composite pixel (the gradient's black start)
    await clickSel("[data-tool='eyedropper']");
    c = await docToClient(60, 60);
    await clickAt(cdp, c[0], c[1]);
    await sleep(100);
    check('eyedropper: samples composite colour', await st("Surface.state.fg === '#000000'"), await st('Surface.state.fg'));

    // 9. selection + delete + deselect + move
    await clickSel("[data-tool='marquee']");
    await drag([[150, 140], [500, 230]]);
    check('selection: marquee creates selection', await st('Surface.state.selection && Surface.state.selection.w > 0'));
    await key(cdp, 'Delete', 'Delete', { vk: 46 });
    await sleep(150);
    check('selection: Delete clears selected pixels', await st("(() => { const l = Surface.state.layers[Surface.state.active]; const s = Surface.state.selection; const d = l.canvas.getContext('2d').getImageData(Math.round(s.x + s.w / 2), Math.round(s.y + s.h / 2), 1, 1).data; return d[3] === 0; })()"));
    await key(cdp, 'd', 'KeyD', { modifiers: 2, vk: 68 });
    await sleep(150);
    check('selection: Ctrl+D deselects', await st('Surface.state.selection === null'));
    await clickSel("[data-tool='move']");
    const beforeMoveIdx = await st('Surface.state.history.index');
    await drag([[450, 400], [500, 440]]);
    check('move: layer moved and committed', await st(`Surface.state.history.index > ${beforeMoveIdx}`));

    // 10. text tool
    await clickSel("[data-tool='text']");
    await clickSel('#btnAddLayer');
    await sleep(150);
    await setColor('#fgColor', '#eef1f4', ['input']);
    c = await docToClient(120, 320);
    await clickAt(cdp, c[0], c[1]);
    await waitFor("document.getElementById('textBar').classList.contains('show')");
    await setValue('#textInput', 'Surface');
    await setValue('#textSize', '72');
    await clickSel('#textApply');
    await sleep(200);
    check('text: bar hides after apply', await st("!document.getElementById('textBar').classList.contains('show')"));
    check('text: pixels drawn on layer', await st("(() => { const l = Surface.state.layers[Surface.state.active]; const d = l.canvas.getContext('2d').getImageData(120, 320, 500, 110).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true; return false; })()"));

    // 11. adjustments
    await clickSel("[data-tab='adjust']");
    await sleep(100);
    const idxBefore = await st('Surface.state.history.index');
    await clickSel('#adjInvert');
    await sleep(150);
    check('adjust: invert commits history', await st(`Surface.state.history.index > ${idxBefore}`));
    await clickSel('#btnUndo');
    await sleep(150);
    await setValue('#adjBrightness', '20', ['input']);
    await sleep(100);
    await clickSel('#adjApply');
    await sleep(150);
    check('adjust: apply resets slider', await st('Surface.state.adjustments.brightness === 100'));
    await clickSel('#btnUndo');
    await sleep(150);
    const wBefore = await st('Surface.state.w');
    await clickSel('#imgRot90');
    await sleep(150);
    check('image: rotate 90 swaps dimensions', await st('Surface.state.w === 800 && Surface.state.h === 1280'), `${await st('Surface.state.w')}x${await st('Surface.state.h')}`);
    await clickSel('#btnUndo');
    await sleep(200);
    check('image: undo rotates back', await st(`Surface.state.w === ${wBefore}`));

    // 12. crop
    await clickSel("[data-tool='crop']");
    await sleep(80);
    await drag([[100, 100], [600, 500]]);
    await waitFor("document.getElementById('cropBar').classList.contains('show')");
    await clickSel('#cropApply');
    await sleep(200);
    check('crop: document resized', await st('Surface.state.w === 500 && Surface.state.h === 400'), `${await st('Surface.state.w')}x${await st('Surface.state.h')}`);
    await clickSel('#btnUndo');
    await sleep(200);
    check('crop: undo restores size', await st('Surface.state.w === 1280 && Surface.state.h === 800'));

    // 13. banana edit
    await clickSel("[data-tab='banana']");
    await sleep(100);
    const layersBefore = await st('Surface.state.layers.length');
    await setValue('#bananaPrompt', 'make it dusk with warm neon');
    await clickSel('#bananaRun');
    await waitFor(`Surface.state.layers.length === ${layersBefore + 1}`, 15000);
    await sleep(300);
    const msg = await ev("document.getElementById('bananaMsg').textContent");
    check('banana: result lands as new layer', await st(`Surface.state.layers.length === ${layersBefore + 1}`), msg);
    check('banana: new layer has pixels', await st("(() => { const l = Surface.state.layers[Surface.state.active]; const d = l.canvas.getContext('2d').getImageData(0, 0, l.canvas.width, l.canvas.height).data; for (let i = 3; i < d.length; i += 4 * 101) if (d[i] > 0) return true; return false; })()"));
    check('banana: status message', msg.toLowerCase().includes('added as a new layer') || msg.toLowerCase().includes('generated'), msg);
    await clickSel('#btnUndo');
    await sleep(250);
    check('banana: undo removes layer', await st(`Surface.state.layers.length === ${layersBefore}`));
    await clickSel('#btnRedo');
    await sleep(250);
    check('banana: redo restores layer', await st(`Surface.state.layers.length === ${layersBefore + 1}`));

    // 14. export
    check('export: flatten produces PNG', await st("Surface.flattenToCanvas().toDataURL('image/png').length > 1000"));
    await clickSel('#btnSave');
    await sleep(100);
    check('export: dialog opens', await st("!document.getElementById('modal-export').hidden"));
    await clickSel('#exportFormat [data-format="jpg"]');
    await sleep(80);
    check('export: JPG shows quality slider', await st("!document.getElementById('qualityField').hidden"));
    await clickSel('#exportCancel');
    await sleep(80);

    // 15. open image (confirm replace) and open project
    const proj = await ev("JSON.stringify({app:'surface',version:'0.1.0',w:Surface.state.w,h:Surface.state.h,bgColor:Surface.state.bgColor,active:Surface.state.active,layers:Surface.state.layers.map(l=>({name:l.name,visible:l.visible,opacity:l.opacity,blend:l.blend,data:l.canvas.toDataURL('image/png')}))})");
    const projPath = path.join(tmp, 'proj.surface.json');
    fs.writeFileSync(projPath, proj, 'utf8');
    const imgPath = path.join(tmp, 'test.png');
    fs.writeFileSync(imgPath, pngBytes(320, 240, [20, 120, 200]));
    await setFiles(cdp, '#fileOpen', [imgPath]);
    await waitFor("document.querySelector(\".modal [data-act='ok']\") !== null", 5000);
    await ev("document.querySelector(\".modal [data-act='ok']\").click()");
    await waitFor('Surface.state.w === 320 && Surface.state.h === 240', 8000);
    await sleep(250);
    check('open image: takes image size', await st('Surface.state.w === 320 && Surface.state.h === 240'));
    check('open image: layer named from file', await st("Surface.state.layers[0].name === 'test'"), await st('Surface.state.layers[0].name'));
    check('open image: pixel matches source', pixelEq(await pixel(10, 10), [20, 120, 200]), String(await pixel(10, 10)));
    await setFiles(cdp, '#fileProject', [projPath]);
    await waitFor('Surface.state.w === 1280 && Surface.state.layers.length >= 2', 8000);
    check('open project: restores document', await st('Surface.state.w === 1280 && Surface.state.layers.length >= 2'));

    // 15b. paste image from OS clipboard -> new layer (natural size, centered)
    const pastePng = pngBytes(200, 120, [220, 60, 180]).toString('base64');
    const layersBeforePaste = await st('Surface.state.layers.length');
    await ev(`(() => {
      const bin = atob(${JSON.stringify(pastePng)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'clip.png', { type: 'image/png' });
      const dt = new DataTransfer(); dt.items.add(file);
      const paste = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      window.dispatchEvent(paste);
    })()`);
    await waitFor(`Surface.state.layers.length === ${layersBeforePaste + 1}`, 8000);
    await sleep(200);
    check('paste image: adds a new active layer', await st(`Surface.state.layers.length === ${layersBeforePaste + 1} && Surface.state.layers[Surface.state.active].name.startsWith('Pasted · 200×120')`), await st('Surface.state.layers[Surface.state.active].name'));
    check('paste image: centered at natural size', pixelEq(await pixel(640, 400), [220, 60, 180]) && await st("Surface.state.layers[Surface.state.active].canvas.getContext('2d').getImageData(540, 340, 1, 1).data[3] > 0 && Surface.state.layers[Surface.state.active].canvas.getContext('2d').getImageData(10, 10, 1, 1).data[3] === 0"), String(await pixel(640, 400)));
    await clickSel('#btnUndo');
    await sleep(200);
    check('paste image: undo removes pasted layer', await st(`Surface.state.layers.length === ${layersBeforePaste}`));
    const idxBeforeInternalPaste = await st('Surface.state.history.index');
    await ev("(() => { Surface.state.selection = { x: 0, y: 0, w: 64, h: 64 }; Surface.copySelection(); const paste = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }); window.dispatchEvent(paste); })()");
    await waitFor(`Surface.state.history.index > ${idxBeforeInternalPaste}`, 4000);
    check('paste fallback: internal selection still pastes when OS clipboard has no image', await st(`Surface.state.history.index > ${idxBeforeInternalPaste}`));
    await clickSel('#btnUndo');
    await sleep(150);

    // 16. new canvas dialog + Banana generate on blank
    await clickSel('#btnMenu');
    await clickSel("#menu [data-action='new']");
    await sleep(100);
    await setValue('#newW', '640');
    await setValue('#newH', '400');
    await setColor('#newColor', '#101820', ['input', 'change']);
    await clickSel('#newCreate');
    await sleep(200);
    check('new canvas: creates blank doc', await st('Surface.state.w === 640 && Surface.state.h === 400 && Surface.state.layers.length === 1'));
    await clickSel("[data-tab='banana']");
    await ev("(() => { const el = document.getElementById('bananaAttach'); el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await sleep(100);
    check('banana: button switches to Generate', (await ev("document.getElementById('bananaRunText').textContent")) === 'Generate with Banana', await ev("document.getElementById('bananaRunText').textContent"));
    await setValue('#bananaPrompt', 'a tiny cactus');
    await clickSel('#bananaRun');
    await waitFor("Surface.state.w === 256 && Surface.state.layers.length === 1 && Surface.state.layers[0].name === 'Banana'", 15000);
    check('banana: generate on blank adopts image size', await st('Surface.state.w === 256 && Surface.state.h === 256'));

    // screenshots
    await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_smoke.png'));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await sleep(300);
    await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_mobile.png'));
    check('mobile: topbar fits viewport', await st("(() => { const t = document.getElementById('topbar'); return t.scrollWidth <= t.clientWidth + 1; })()"));

    check('console: no errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join('; '));
  } catch (e) {
    failures.push('exception: ' + (e && e.stack ? e.stack : String(e)));
    console.error('EXCEPTION', e);
    try { if (cdp) await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_fail.png')); } catch { /* ignore */ }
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
