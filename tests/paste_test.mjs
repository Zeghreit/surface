// Clipboard image paste checks: real event variants + explicit Paste from clipboard button.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  freePort, waitHttp, launchChrome, openPage, sleep, setFiles, clickAt, key, screenshot,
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'surface_paste_'));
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
    const waitFor = async (expr, timeout = 10000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try { if (await cdp.eval(`Boolean(${expr})`)) return; } catch { /* retry */ }
        await sleep(120);
      }
      throw new Error('waitFor timeout: ' + expr);
    };
    const layerNames = () => st('Surface.state.layers.map(l => l.name)');

    check('paste API exposed', await st("typeof Surface.pasteFromClipboard === 'function' && typeof Surface.pasteImageFiles === 'function'"));
    check('paste UI present: Layers button + menu item', await st("Boolean(document.getElementById('btnPasteImage')) && Boolean(document.querySelector('#menu [data-action=\"pasteImage\"]'))"));

    // keydown must not swallow Ctrl+V as the V/Move tool hotkey
    const hotkey = await ev(`(() => {
      const before = Surface.state.tool;
      const ctrlV = new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', ctrlKey: true, bubbles: true, cancelable: true });
      window.dispatchEvent(ctrlV);
      const afterCtrlV = Surface.state.tool;
      const ctrlB = new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, bubbles: true, cancelable: true });
      window.dispatchEvent(ctrlB);
      const afterCtrlB = Surface.state.tool;
      const plainV = new KeyboardEvent('keydown', { key: 'v', code: 'KeyV', bubbles: true, cancelable: true });
      window.dispatchEvent(plainV);
      const afterPlainV = Surface.state.tool;
      const plainB = new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', bubbles: true, cancelable: true });
      window.dispatchEvent(plainB);
      return { before, afterCtrlV, afterCtrlB, afterPlainV, afterPlainB: Surface.state.tool, ctrlVPrevented: ctrlV.defaultPrevented, ctrlBPrevented: ctrlB.defaultPrevented };
    })()`);
    check('keyboard: Ctrl+V reaches the browser (not swallowed by V/Move)', hotkey.ctrlVPrevented === false && hotkey.afterCtrlV === hotkey.before, JSON.stringify(hotkey));
    check('keyboard: Ctrl+B does not trigger B/Brush; plain V/B hotkeys still work',
      hotkey.ctrlBPrevented === false && hotkey.afterCtrlB === hotkey.before && hotkey.afterPlainV === 'move' && hotkey.afterPlainB === 'brush', JSON.stringify(hotkey));

    const png = pngBytes(140, 90, [230, 80, 40]);
    const pngB64 = png.toString('base64');
    const pasteFile = async (expr) => ev(`(() => { ${expr} })()`);

    // 1. real-ish paste event: File with empty MIME type (some apps omit type or send name only)
    let before = (await layerNames()).length;
    await pasteFile(`
      const bin = atob(${JSON.stringify(pngB64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'clip.png', { type: '' });
      const dt = new DataTransfer(); dt.items.add(file);
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return true;
    `);
    await waitFor(`Surface.state.layers.length === ${before + 1}`);
    await sleep(150);
    check('paste: image File with empty MIME is inserted as a layer', (await layerNames()).length === before + 1 && (await layerNames())[before].startsWith('Pasted · 140×90'), (await layerNames()).join('|'));

    // 2. paste event that only carries HTML with an <img src="data:..."> (copied web image, no file)
    before = (await layerNames()).length;
    const html = `<meta charset="utf-8"><img src="data:image/png;base64,${pngB64}">`;
    await ev(`(() => {
      const dt = new DataTransfer();
      dt.setData('text/html', ${JSON.stringify(html)});
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      const notCanceled = window.dispatchEvent(ev);
      return { notCanceled, prevented: ev.defaultPrevented };
    })()`);
    await waitFor(`Surface.state.layers.length === ${before + 1}`);
    await sleep(150);
    check('paste: HTML-only clip with data:image <img> becomes a layer', (await layerNames()).length === before + 1, (await layerNames()).join('|'));

    // 3. explicit button fallback via navigator.clipboard.read()
    await ev(`(() => {
      const bin = atob(${JSON.stringify(pngB64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      window.__fakeClipBlob = new Blob([bytes], { type: 'image/png' });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          read: async () => [{
            types: ['text/html', 'image/png'],
            getType: async (t) => (t === 'image/png' ? window.__fakeClipBlob : new Blob([''], { type: t })),
          }],
        },
      });
      return true;
    })()`);
    before = (await layerNames()).length;
    await ev("document.getElementById('btnPasteImage').click()");
    await waitFor(`Surface.state.layers.length === ${before + 1}`);
    await sleep(150);
    check('paste button: navigator.clipboard.read image inserts a layer', (await layerNames()).length === before + 1 && (await layerNames())[before].startsWith('Pasted · 140×90'), (await layerNames()).join('|'));

    // 4. paste into a text field with an image-only clipboard still inserts a layer (no text to paste)
    before = (await layerNames()).length;
    await ev(`(() => {
      const bin = atob(${JSON.stringify(pngB64)});
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], 'clip.png', { type: 'image/png' });
      const dt = new DataTransfer(); dt.items.add(file);
      const ta = document.getElementById('bananaPrompt');
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      ta.dispatchEvent(ev);
      return true;
    })()`);
    await waitFor(`Surface.state.layers.length === ${before + 1}`);
    await sleep(120);
    check('paste: image-only clipboard in a text field becomes a layer', (await layerNames()).length === before + 1, (await layerNames()).join('|'));

    // 5. plain-text paste into a text field must not insert a layer
    before = (await layerNames()).length;
    const textPaste = await ev(`(() => {
      const dt = new DataTransfer(); dt.setData('text/plain', 'hello');
      const ta = document.getElementById('bananaPrompt');
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      ta.dispatchEvent(ev);
      return ev.defaultPrevented;
    })()`);
    await sleep(200);
    check('paste: text clipboard in a text field is left to the field', (await layerNames()).length === before && textPaste === false);

    // 6. toast on no image (explicit button with an image-less clipboard)
    await ev(`Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { read: async () => [{ types: ['text/plain'], getType: async () => new Blob(['x'], { type: 'text/plain' }) }] },
    })`);
    await ev("document.getElementById('btnPasteImage').click()");
    await sleep(180);
    check('paste button: image-less clipboard reports a toast', (await ev("document.getElementById('toast').textContent")).includes('No image in the clipboard'), await ev("document.getElementById('toast').textContent"));

    await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_paste.png'));
    check('console: no errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join('; '));
  } catch (e) {
    failures.push('exception: ' + (e && e.stack ? e.stack : String(e)));
    console.error('EXCEPTION', e);
    try { if (cdp) await screenshot(cdp, path.join(ROOT, 'artifacts', 'surface_paste_fail.png')); } catch { /* ignore */ }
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
