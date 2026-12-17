// Surface Marks mode + split_by_masks smoke test (Node 24 + Chrome via CDP, no npm).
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surface_marks_'));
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
  const stem = 'marks_demo_' + Date.now();
  const outDir = path.join(ROOT, 'out', 'split', stem);

  try {
    await waitHttp(`http://127.0.0.1:${port}/api/health`);
    const base = `http://127.0.0.1:${port}`;
    const conceptBuf = pngBytes(400, 300, [40, 50, 70]);
    const conceptFile = path.join(tmp, 'concept_sidecar.png');
    fs.writeFileSync(conceptFile, conceptBuf);
    // --- Python sidecar HTTP endpoints (independent of the browser iframe) ---
    const sidecarMarks = {
      version: 1, image: 'concept_sidecar.png', width: 400, height: 300,
      groups: [{ id: 'g1', color: '#39ff14', label: 'head', points: [[0.25, 0.3333]] }],
    };
    let res = await fetch(base + '/api/marks/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: conceptFile, marks: sidecarMarks }),
    });
    let data = await res.json();
    const expectedSidecar = path.join(fs.realpathSync(path.dirname(conceptFile)), 'concept_sidecar.marks.json');
    check('api/marks/save writes sidecar next to image', res.ok && data.ok && fs.existsSync(data.path) &&
      fs.realpathSync.native(data.path).toLowerCase() === fs.realpathSync.native(expectedSidecar).toLowerCase(),
      JSON.stringify({ status: res.status, data, expectedSidecar }));
    res = await fetch(base + '/api/marks/load?image=' + encodeURIComponent(conceptFile));
    data = await res.json();
    check('api/marks/load returns canonical marks', res.ok && data.ok && data.marks.groups[0].label === 'head' && data.marks.groups[0].points[0][0] === 0.25, JSON.stringify(data));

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
    await sleep(300);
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
      await cdp.eval(`(() => { const els = document.querySelectorAll(${JSON.stringify(sel)}); if (!els[${index}]) throw new Error('missing ' + ${JSON.stringify(sel)}); els[${index}].click(); })()`);
    };
    const setValue = async (sel, value, events = ['input', 'change']) => {
      await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('missing ' + ${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; for (const e of ${JSON.stringify(events)}) el.dispatchEvent(new Event(e, { bubbles: true })); })()`);
      await sleep(90);
    };
    const docToClient = async (x, y) => cdp.eval(`(() => { const r = document.getElementById('doc').getBoundingClientRect(); return [r.left + ${x} * r.width / Surface.state.w, r.top + ${y} * r.height / Surface.state.h]; })()`);
    const drag = async (points, steps = 8) => {
      const pts = [];
      for (const [x, y] of points) pts.push(await docToClient(x, y));
      await dragPath(cdp, pts, steps);
      await sleep(160);
    };
    const clickDoc = async (x, y) => {
      const c = await docToClient(x, y);
      await clickAt(cdp, c[0], c[1]);
      await sleep(120);
    };
    const pixel = (canvas, x, y) => cdp.eval(`(() => { const d = document.getElementById(${JSON.stringify(canvas)}).getContext('2d').getImageData(${Math.round(x)}, ${Math.round(y)}, 1, 1).data; return [d[0], d[1], d[2], d[3]]; })()`);
    const pixelEq = (p, rgb) => p[0] === rgb[0] && p[1] === rgb[1] && p[2] === rgb[2];

    const dataUrl = 'data:image/png;base64,' + conceptBuf.toString('base64');
    await ev(`(async () => { await Surface.openImageFromSrc(${JSON.stringify(dataUrl)}, ${JSON.stringify(stem + '.png')}); return true; })()`);
    await waitFor('Surface.state.w === 400 && Surface.state.h === 300');
    await sleep(200);
    await ev(`(() => {
      window.__markEvents = [];
      window.__markUnsub = Surface.onMarksChange((m) => window.__markEvents.push({ source: 'cb', marks: m }));
      window.addEventListener('surface:marks-change', (e) => window.__markEvents.push({ source: 'event', marks: e.detail }));
      return true;
    })()`);

    // Marks mode + palette
    await clickSel("[data-tool='marks']");
    await sleep(150);
    check('marks: tool activates Marks slab and panel', await st("Surface.state.tool === 'marks' && document.getElementById('panel-marks').classList.contains('active') && document.getElementById('toolSlab').textContent === 'Marks'"));
    const palette = await ev("Array.from(document.querySelectorAll('#markPalette .mark-swatch')).map(b => b.dataset.color)");
    const wantColors = ['#39ff14', '#00e5ff', '#ff4dd8', '#ffe14d', '#ff5a2a', '#ff2e2e', '#4d7cff', '#ffffff', '#b06cff', '#a0ffc8'];
    check('marks: palette has 10 colours + skip swatch', palette.length === 11 && wantColors.every((c) => palette.includes(c)) && palette.includes('#000000'), palette.join(','));
    check('marks: skip swatch is circle-with-X kind=skip', await st("(() => { const b = document.querySelector('#markPalette .mark-skip'); return !!b && b.dataset.kind === 'skip' && !!b.querySelector('svg circle') && !!b.querySelector('svg path'); })()"));

    // place two points green
    await clickSel('.mark-swatch[data-color="#39ff14"]');
    await clickDoc(100, 100);
    await clickDoc(150, 120);
    let m = await st('Surface.getMarks()');
    check('marks: two green points create one group', m && m.groups.length === 1 && m.groups[0].color === '#39ff14' && m.groups[0].points.length === 2, JSON.stringify(m));
    check('marks: normalized coordinates + image width/height', m && m.version === 1 && m.width === 400 && m.height === 300 &&
      Math.abs(m.groups[0].points[0][0] - 0.25) < 0.01 && Math.abs(m.groups[0].points[0][1] - 0.3333) < 0.01, JSON.stringify(m && m.groups[0].points));
    check('marks: change listeners + CustomEvent fired', await st("window.__markEvents.length >= 2 && window.__markEvents.some(e => e.source === 'cb') && window.__markEvents.some(e => e.source === 'event')"));

    // second colour creates second group
    await clickSel('.mark-swatch[data-color="#00e5ff"]');
    await clickDoc(300, 200);
    m = await st('Surface.getMarks()');
    check('marks: second colour creates second group', m && m.groups.length === 2 && m.groups[1].color === '#00e5ff' && m.groups[1].points.length === 1, JSON.stringify(m));

    // rename active/row labels
    await ev("document.querySelector('.mark-group-row[data-id=\"g1\"]').click()");
    await sleep(80);
    await setValue('#markLabelInput', 'head');
    await setValue('.mark-group-row[data-id="g2"] .mark-label', 'torso');
    m = await st('Surface.getMarks()');
    check('marks: labels rename (active + row)', m.groups[0].label === 'head' && m.groups[1].label === 'torso', JSON.stringify(m.groups.map((g) => g.label)));

    // overlay marker drawn on preview, not on image/export
    const pv = await pixel('preview', 100, 100);
    check('marks: marker is drawn on overlay (preview canvas)', pv[3] > 0 && pv[0] === 57 && pv[1] === 255 && pv[2] === 20, String(pv));
    const basePix = await st("(() => { const c = Surface.flattenToCanvas(true); const d = c.getContext('2d').getImageData(100, 100, 1, 1).data; return [d[0],d[1],d[2],d[3]]; })()");
    check('marks: markers are NOT in flattened export', pixelEq(basePix, [40, 50, 70]), String(basePix));

    // drag first point
    const beforeDrag = await st('Surface.getMarks().groups[0].points[0]');
    await drag([[100, 100], [130, 110]], 8);
    const afterDrag = await st('Surface.getMarks().groups[0].points[0]');
    check('marks: drag moves point', Math.abs(afterDrag[0] - 130 / 400) < 0.015 && Math.abs(afterDrag[1] - 110 / 300) < 0.02 && (afterDrag[0] !== beforeDrag[0] || afterDrag[1] !== beforeDrag[1]), JSON.stringify(afterDrag));
    const dragExport = await st("(() => { const d = Surface.flattenToCanvas(true).getContext('2d').getImageData(130, 110, 1, 1).data; return [d[0],d[1],d[2]]; })()");
    check('marks: moved marker still absent from export', pixelEq(dragExport, [40, 50, 70]), String(dragExport));
    const dragEventCount = await st('window.__markEvents.length');
    check('marks: drag emits marks change', dragEventCount > 3, String(dragEventCount));

    // add third point then right-click delete
    await clickDoc(200, 200);
    m = await st('Surface.getMarks()');
    check('marks: third point added to active group', m.groups[0].points.length === 3, String(m.groups[0].points.length));
    const rc = await docToClient(200, 200);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rc[0], y: rc[1], button: 'none', buttons: 0 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc[0], y: rc[1], button: 'right', buttons: 2, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc[0], y: rc[1], button: 'right', buttons: 0, clickCount: 1 });
    await sleep(200);
    m = await st('Surface.getMarks()');
    check('marks: right-click deletes point', m.groups[0].points.length === 2, String(m.groups[0].points.length));

    // select point + Delete + undo/redo
    await clickDoc(150, 120);
    await key(cdp, 'Delete', 'Delete', { vk: 46 });
    await sleep(180);
    m = await st('Surface.getMarks()');
    check('marks: Delete removes selected point', m.groups[0].points.length === 1, String(m.groups[0].points.length));
    await clickSel('#btnUndo');
    await sleep(180);
    check('marks: undo restores deleted point', await st('Surface.getMarks().groups[0].points.length === 2'));
    await clickSel('#btnRedo');
    await sleep(180);
    check('marks: redo removes point again', await st('Surface.getMarks().groups[0].points.length === 1'));
    await clickSel('#btnUndo');
    await sleep(180);

    // show/hide markers
    await clickSel('#marksShowToggle');
    await sleep(180);
    check('marks: hide markers clears overlay + state', await st('Surface.state.marksVisible === false') && (await pixel('preview', 130, 110))[3] === 0);
    await clickSel('#marksShowToggle');
    await sleep(180);
    check('marks: show markers restores overlay', await st('Surface.state.marksVisible === true') && (await pixel('preview', 130, 110))[3] > 0);

    // loupe
    const lc = await docToClient(140, 115);
    await mouseMove(cdp, lc[0], lc[1]);
    await sleep(180);
    check('marks: loupe visible on hover', await st("!document.getElementById('loupe').hidden"));
    const loupePix = await st("(() => { const c = document.getElementById('loupe'); const d = c.getContext('2d').getImageData(0,0,c.width,c.height).data; for (let i=0;i<d.length;i+=4) if (d[i]+d[i+1]+d[i+2] > 30) return true; return false; })()");
    check('marks: loupe has content', boolBool(loupePix));

    // API setMarks / clearMarks / events; import/export JSON
    const saved = await st('Surface.getMarks()');
    await ev("window.Surface.clearMarks()");
    await sleep(150);
    check('api: clearMarks returns null and emits null', await st("Surface.getMarks() === null && window.__markEvents[window.__markEvents.length - 1].marks === null"));
    await ev(`window.Surface.setMarks(${JSON.stringify(saved)})`);
    await sleep(150);
    m = await st('Surface.getMarks()');
    check('api: setMarks restores canonical marks', m && m.groups.length === 2 && m.groups[0].label === 'head' && m.groups[1].label === 'torso', JSON.stringify(m && m.groups.map((g) => g.label)));
    const canonicalKeys = await st("Object.keys(Surface.getMarks()).sort().join(',')");
    check('api: canonical keys version,image,width,height,groups', canonicalKeys === 'groups,height,image,version,width', canonicalKeys);
    await ev("(() => { window.__markUnsub(); return true; })()");
    const evCountBefore = await st('window.__markEvents.length');
    const cbBefore = await st("window.__markEvents.filter(e => e.source === 'cb').length");
    await ev(`window.Surface.setMarks(${JSON.stringify(saved)})`);
    await sleep(100);
    const cbAfter = await st("window.__markEvents.filter(e => e.source === 'cb').length");
    check('api: onMarksChange unsubscribe stops callback', cbAfter === cbBefore, `${cbBefore} -> ${cbAfter}`);

    // export dialog offers sidecar without burning markers
    await clickSel('#btnSave');
    await sleep(100);
    check('export: marks sidecar checkbox shown when marks exist', await st("!document.getElementById('exportMarksRow').hidden && !document.getElementById('exportMarks').checked === false"));
    check('export: sidecar file name follows image name', (await ev("document.getElementById('exportMarksName').textContent")).endsWith('.marks.json'));
    await clickSel('#exportCancel');
    await sleep(80);

    // split dialog dry-run then mock generation
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    await clickSel('#marksSplitBtn2');
    await waitFor("!document.getElementById('modal-split').hidden && document.querySelectorAll('#splitPlan .split-part:not(.split-mask)').length === 2 && Boolean(document.querySelector('#splitPlan .split-mask'))", 12000);
    check('split UI: plan shows one part per group (dry run) and a pending color-mask row', await st("document.querySelectorAll('#splitPlan .split-part:not(.split-mask)').length === 2 && document.querySelectorAll('#splitPlan .split-mask.pending').length === 1 && document.getElementById('splitMsg').textContent.includes('planned')"));
    check('split UI: dry run created no files before confirmation', !fs.existsSync(outDir));
    const planText = await ev("Array.from(document.querySelectorAll('#splitPlan .split-part:not(.split-mask) pre')).map(p=>p.textContent).join('\\n')");
    const setupText = await ev("Array.from(document.querySelectorAll('#splitPlan .split-mask pre')).map(p=>p.textContent).join('\\n')");
    check('split UI: only the one-shot Slicer mask prompt is shown; parts have no follow-up prompt', setupText.trim() === 'Make color mask of parts marked by dots.' && planText.trim() === '', planText.slice(0, 80));
    check('split UI: Generate button enabled after plan', await st("!document.getElementById('splitGenerate').disabled"));
    await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_split_dialog.png'));
    // One-shot request: keep only head in the first reply so torso gets Retry.
    await ev(`(() => {
      window.__origFetch = window.fetch;
      window.__splitBodies = [];
      window.__splitFirst = true;
      window.fetch = async function (...args) {
        const url = String(args[0]);
        const opts = args[1];
        if (url.includes('api/split_by_masks') && opts && typeof opts.body === 'string') {
          let body = null;
          try { body = JSON.parse(opts.body); } catch (err) { body = null; }
          if (body) window.__splitBodies.push({ part_ids: body.part_ids, phase: body.phase, follow_up: body.follow_up, command: body.command, task_id: body.task_id, mask_bbox: body.mask_bbox });
          if (window.__splitFirst) {
            window.__splitFirst = false;
            const resp = await window.__origFetch.apply(this, args);
            let data = null;
            try { data = await resp.clone().json(); } catch (err) { data = null; }
            if (data && Array.isArray(data.parts)) {
              data.parts = data.parts.filter((p) => p.id === 'g1');
              data.ok = false;
              data.errors = ['simulated part failure'];
              return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            return resp;
          }
        }
        return window.__origFetch.apply(this, args);
      };
      return true;
    })()`);
    await clickSel('#splitGenerate');
    await waitFor("document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .thumb img').length === 1 && Boolean(document.querySelector('#splitPlan .split-part:not(.split-mask).error .split-retry')) && document.querySelector('#splitPlan .split-mask.done') && document.getElementById('splitMsg').textContent.includes('failed')", 20000);
    await sleep(150);
    check('split UI: failed part gets its own Retry button, first part kept and color mask shown', await st("document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .thumb img').length === 1 && document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .split-retry').length === 1 && document.querySelector('#splitPlan .split-part:not(.split-mask).error').textContent.includes('simulated part failure') && document.getElementById('splitGenerate').textContent === 'Retry failed parts' && Boolean(document.querySelector('#splitPlan .split-mask.done .thumb img'))"));
    const bodies1 = await st('window.__splitBodies');
    check('split UI: one-shot request sends all pending part ids with no go on/next prompts', bodies1.length === 1 && bodies1[0].part_ids.length === 2 && bodies1[0].part_ids[0] === 'g1' && bodies1[0].part_ids[1] === 'g2' && bodies1[0].phase === undefined && bodies1[0].follow_up === undefined && bodies1[0].command === undefined && bodies1[0].mask_bbox === undefined && !!bodies1[0].task_id, JSON.stringify(bodies1));
    check('split UI: part Retry button is enabled after the run', await st("!document.querySelector('#splitPlan .split-part:not(.split-mask) .split-retry').disabled"));
    await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_split_retry.png'));
    await clickSel('#splitPlan .split-part .split-retry');
    await waitFor("document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .thumb img').length === 2 && document.getElementById('splitMsg').textContent.includes('Generated') && document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .split-retry').length === 0 && document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .split-redo').length === 2", 20000);
    await sleep(200);
    const bodies2 = await st('window.__splitBodies');
    check('split UI: per-part Retry is another one-shot request for only that part', bodies2.length === 2 && bodies2[1].part_ids.length === 1 && bodies2[1].part_ids[0] === 'g2' && bodies2[1].phase === undefined && bodies2[1].follow_up === undefined && bodies2[1].command === undefined && bodies2[1].mask_bbox === undefined && bodies2[1].task_id !== bodies1[0].task_id, JSON.stringify(bodies2.map(b => ({ part_ids: b.part_ids, phase: b.phase, follow_up: b.follow_up, command: b.command }))));
    check('split UI: mock generation produced two files', fs.existsSync(path.join(outDir, `${stem}_head_01.png`)) && fs.readdirSync(outDir).some((n) => n.startsWith(`${stem}_torso_`) && n.endsWith('.png')), fs.readdirSync(outDir).join(','));
    check('split UI: generated parts have a Redo button', await st("document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .split-redo').length === 2 && document.querySelector('#splitPlan .split-part:not(.split-mask) .split-redo').textContent === 'Redo'"));
    // Redo a generated part: another one-shot request for only that part, new _02 file.
    await clickSel('#splitPlan .split-part:not(.split-mask) .split-redo');
    await waitFor("window.__splitBodies && window.__splitBodies.length >= 3 && !document.getElementById('splitGenerate').classList.contains('busy') && document.getElementById('splitMsg').textContent.includes('Generated')", 20000);
    await sleep(250);
    const bodies3 = await st('window.__splitBodies');
    check('split UI: Redo is one one-shot request for only g1 and writes _02',
      bodies3.length >= 3 && bodies3[2].part_ids.length === 1 && bodies3[2].part_ids[0] === 'g1' && bodies3[2].phase === undefined && bodies3[2].follow_up === undefined && bodies3[2].command === undefined && bodies3[2].task_id !== bodies2[1].task_id && fs.existsSync(path.join(outDir, `${stem}_head_02.png`)),
      JSON.stringify(bodies3.map(b => ({ part_ids: b.part_ids, phase: b.phase, follow_up: b.follow_up })).slice(2)));
    check('split UI: Redo keeps both part thumbnails and enables Redo again', await st("document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .thumb img').length === 2 && document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .split-redo').length === 2 && !document.querySelector('#splitPlan .split-part:not(.split-mask) .split-redo').disabled"));

    // Double-click opens the part's Gemini chat; Update reloads the edited image.
    const refreshDataUrl = 'data:image/png;base64,' + Buffer.from(pngBytes(8, 8, [255, 0, 0])).toString('base64');
    await st(`(() => {
      const url = 'https://gemini.google.com/app/mock_chat';
      window.__origHeadSrc = splitPlanData.parts.find((p) => p.id === 'g1').images_data[0];
      splitPlanData.gemini_url = url;
      splitPlanData.parts.forEach((p) => { p.gemini_url = url; });
      renderSplitPlan(splitPlanData);
      window.__opened = [];
      window.__origOpen = window.open;
      window.open = (u) => { window.__opened.push(String(u)); return {}; };
      window.__refreshCalls = [];
      window.__refreshFetch = window.fetch;
      window.fetch = async function (...args) {
        const url = String(args[0]);
        const opts = args[1];
        if (url.includes('api/split_part_refresh')) {
          const body = opts && typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
          window.__refreshCalls.push(body);
          return new Response(JSON.stringify({ ok: true, image: ${JSON.stringify(refreshDataUrl)}, path: body.path, url: 'https://gemini.google.com/app/mock_chat' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return window.__refreshFetch.apply(this, args);
      };
      return true;
    })()`);
    await st("(() => { const t = document.querySelector('#splitPlan .split-part:not(.split-mask) .thumb'); t.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true; })()");
    check('split UI: double-clicking a generated part opens its Gemini chat', await st("window.__opened.length === 1 && window.__opened[0] === 'https://gemini.google.com/app/mock_chat'"), JSON.stringify(await st('window.__opened')));
    await clickSel('#splitPlan .split-part:not(.split-mask) .split-update');
    await waitFor(`document.querySelector('#splitPlan .split-part:not(.split-mask) .thumb img').getAttribute('src') === ${JSON.stringify(refreshDataUrl)}`, 15000);
    await sleep(150);
    const refreshCalls = await st('window.__refreshCalls');
    check('split UI: Update asks for the part chat/path and reloads the edited image',
      refreshCalls.length === 1 && refreshCalls[0].url === 'https://gemini.google.com/app/mock_chat' && String(refreshCalls[0].path).endsWith('_head_02.png') &&
      await st(`splitPlanData.parts.find((p) => p.id === 'g1').images_data[0] === ${JSON.stringify(refreshDataUrl)}`),
      JSON.stringify(refreshCalls));
    await st("(() => { const p = splitPlanData.parts.find((p) => p.id === 'g1'); p.images_data = [window.__origHeadSrc]; renderSplitPlan(splitPlanData); return true; })()");
    await st("(() => { window.fetch = window.__refreshFetch; window.open = window.__origOpen; return true; })()");

    // Minimize keeps generated parts; closing and reopening does not lose them.
    const bodiesBeforeMin = (await st('window.__splitBodies')).length;
    await clickSel('#splitMinimize');
    await waitFor("document.getElementById('modal-split').hidden && !document.getElementById('splitMini').hidden");
    check('split UI: Minimize keeps generated parts in the mini bar', await st("document.getElementById('splitMiniText').textContent.includes('2/2 part(s)')"));
    await clickSel('#splitMiniRestore');
    await waitFor("!document.getElementById('modal-split').hidden && document.getElementById('splitMini').hidden");
    check('split UI: Restore brings generated parts back without re-planning', await st("document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .thumb img').length === 2 && window.__splitBodies.length === " + bodiesBeforeMin));
    await clickSel('#splitCancel');
    await waitFor("document.getElementById('modal-split').hidden");
    await clickSel('#marksSplitBtn2');
    await waitFor("!document.getElementById('modal-split').hidden && document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .thumb img').length === 2");
    check('split UI: closing and reopening Split keeps generated parts', await st("window.__splitBodies.length === " + bodiesBeforeMin));

    // Edit a generated part inside Surface; Save writes the part file, restores source and plan.
    const headFile = path.join(outDir, `${stem}_head_01.png`);
    const headBefore = fs.readFileSync(headFile);
    await clickSel('#splitPlan .split-part:not(.split-mask) .split-edit');
    await waitFor("!document.getElementById('partEditBar').hidden && document.getElementById('modal-split').hidden");
    check('split UI: Edit opens the generated part with a part-edit bar', await st("document.getElementById('partEditText').textContent.includes('Editing generated part')"));
    const beforePartPix = await st("(() => { const c = Surface.flattenToCanvas(true); const d = c.getContext('2d').getImageData(80, 70, 1, 1).data; return [d[0],d[1],d[2],d[3]]; })()");
    await clickSel("[data-tool='brush']");
    await drag([[40, 40], [140, 90]], 6);
    const afterPartPix = await st("(() => { const c = Surface.flattenToCanvas(true); const d = c.getContext('2d').getImageData(80, 70, 1, 1).data; return [d[0],d[1],d[2],d[3]]; })()");
    check('split UI: generated part is editable in Surface', JSON.stringify(beforePartPix) !== JSON.stringify(afterPartPix), JSON.stringify({ beforePartPix, afterPartPix }));
    await clickSel('#partEditSave');
    await waitFor("document.getElementById('partEditBar').hidden && !document.getElementById('modal-split').hidden");
    await sleep(200);
    const sourceRestored = await st("Surface.state.w === 400 && Surface.state.h === 300 && Surface.getMarks().groups.length === 2 && document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .thumb img').length === 2");
    check('split UI: Save part writes the edited file and restores source + generated parts',
      fs.readFileSync(headFile) !== headBefore && sourceRestored);
    check('split UI: source canvas unchanged after part edit',
      pixelEq(await st("(() => { const c = Surface.flattenToCanvas(true); const d = c.getContext('2d').getImageData(130, 110, 1, 1).data; return [d[0],d[1],d[2]]; })()"), [40, 50, 70]));

    await ev("(() => { if (window.__origFetch) { window.fetch = window.__origFetch; window.__origFetch = null; } return true; })()");
    const genPix = await st("(() => { const c = Surface.flattenToCanvas(true); const d = c.getContext('2d').getImageData(130, 110, 1, 1).data; return [d[0],d[1],d[2]]; })()");
    check('split UI: canvas/export unchanged after split', pixelEq(genPix, [40, 50, 70]), String(genPix));

    // Cancel actually hits /api/split_cancel with the active task id and stops the queue.
    await clickSel('#splitRefresh');
    await waitFor("document.querySelectorAll('#splitPlan .split-part:not(.split-mask) .split-retry').length === 0 && document.getElementById('splitGenerate').textContent === 'Generate parts' && !document.getElementById('splitGenerate').disabled", 12000);
    await ev(`(() => {
      window.__cancelSeen = null;
      window.__cancelHeld = true;
      const prev = window.fetch;
      window.__prevFetchBeforeCancel = prev;
      window.fetch = async function (...args) {
        const url = String(args[0]);
        const opts = args[1] || {};
        if (url.includes('api/split_cancel')) {
          window.__cancelSeen = JSON.parse(opts.body || '{}');
          return new Response(JSON.stringify({ ok: true, cancelled: true, task_id: window.__cancelSeen.task_id }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('api/split_by_masks') && typeof opts.body === 'string') {
          let b = null;
          try { b = JSON.parse(opts.body); } catch (err) { b = null; }
          if (b && Array.isArray(b.part_ids) && window.__cancelHeld) {
            window.__cancelHeld = false;
            window.__cancelTaskId = b.task_id;
            return new Promise((resolve, reject) => {
              if (opts.signal) {
                opts.signal.addEventListener('abort', () => {
                  const e = new Error('Aborted'); e.name = 'AbortError'; reject(e);
                });
              }
            });
          }
        }
        return prev.apply(this, args);
      };
      return true;
    })()`);
    await clickSel('#splitGenerate');
    await waitFor("document.getElementById('splitMsg').textContent.includes('Generating color mask and all parts') && Boolean(window.__cancelTaskId)", 8000);
    await clickSel('#splitCancel');
    await waitFor("document.getElementById('splitMsg').textContent.includes('Cancelled')", 8000);
    await sleep(150);
    const cancelSeen = await st('window.__cancelSeen');
    const cancelTaskId = await st('window.__cancelTaskId');
    check('split UI: Cancel calls /api/split_cancel with the active task id', cancelSeen && cancelSeen.task_id === cancelTaskId && cancelTaskId.startsWith('split_'), JSON.stringify({ cancelSeen, cancelTaskId }));
    check('split UI: cancelled run marks the pending parts cancelled and does not start another request', await st("document.getElementById('splitMsg').textContent.includes('Cancelled') && document.querySelectorAll('#splitPlan .split-part.cancelled').length === 2 && document.getElementById('splitGenerate').textContent !== 'All parts generated'"));
    await ev("(() => { if (window.__prevFetchBeforeCancel) { window.fetch = window.__prevFetchBeforeCancel; window.__prevFetchBeforeCancel = null; } return true; })()");
    await clickSel('#splitCancel');
    await sleep(100);

    // Skip marker: circle with X on the preview, preserved in marks JSON.
    await ev(`window.Surface.setMarks(${JSON.stringify({
      version: 1, image: 'edited.png', width: 400, height: 300,
      groups: [
        { id: 'g1', color: '#39ff14', label: 'head', points: [[0.25, 0.3333]] },
        { id: 'g2', color: '#00e5ff', label: 'torso', points: [[0.5, 0.6667]] },
        { id: 'g3', kind: 'skip', color: '#000000', label: 'skip', points: [[0.6, 0.75]] },
      ],
    })})`);
    await sleep(160);
    m = await st('Surface.getMarks()');
    check('marks: skip group preserves kind skip and black sentinel colour', m && m.groups.length === 3 && m.groups[2].kind === 'skip' && m.groups[2].color === '#000000', JSON.stringify(m && m.groups && m.groups[2]));
    const skipPix = await pixel('preview', 240, 225);
    check('marks: skip marker is visible as circle-with-X on preview', skipPix[3] > 0 && skipPix[0] > 150 && skipPix[1] > 150 && skipPix[2] > 150, String(skipPix));

    // edited-image opened via openImageFromSrc (Hub flow) + setMarks
    const editedBuf = pngBytes(256, 256, [80, 90, 100]);
    const editedUrl = 'data:image/png;base64,' + editedBuf.toString('base64');
    await ev(`(async () => { await Surface.openImageFromSrc(${JSON.stringify(editedUrl)}, 'edited.png'); return true; })()`);
    await waitFor('Surface.state.w === 256 && Surface.state.h === 256 && Surface.getMarks() === null');
    await ev(`window.Surface.setMarks(${JSON.stringify({ version: 1, image: 'edited.png', width: 256, height: 256, groups: [{ id: 'g1', color: '#ff4dd8', label: '', points: [[0.5, 0.5]] }] })})`);
    await sleep(150);
    check('edited-image: openImageFromSrc resets marks and setMarks works', await st("Surface.state.w === 256 && Surface.getMarks().groups[0].color === '#ff4dd8' && Surface.getMarks().groups[0].label === ''"));
    await clickSel("[data-tool='marks']");
    await sleep(100);
    await clickDoc(200, 180);
    check('edited-image: marks mode places points on opened image', await st("Surface.getMarks().groups[0].points.length === 2"));
    check('edited-image: flattenToCanvas(true) still works with marks', await st("Surface.flattenToCanvas(true).width === 256"));

    await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_marks.png'));
    check('console: no errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join('; '));
  } catch (e) {
    failures.push('exception: ' + (e && e.stack ? e.stack : String(e)));
    console.error('EXCEPTION', e);
    try { if (cdp) await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_marks_fail.png')); } catch { /* ignore */ }
  } finally {
    try { if (cdp) cdp.close(); } catch { /* ignore */ }
    try { if (chromeProc) chromeProc.kill(); } catch { /* ignore */ }
    try { server.kill(); } catch { /* ignore */ }
    try { fs.closeSync(logFd); } catch { /* ignore */ }
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.log(' - ' + f);
  process.exit(failures.length ? 1 : 0);
}
function boolBool(v) { return !!v; }
main().catch((e) => { console.error(e); process.exit(2); });
