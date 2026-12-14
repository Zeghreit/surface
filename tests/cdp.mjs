// Tiny CDP client + headless Chrome launcher for Surface's smoke tests.
// No dependencies: Node 24 has WebSocket and fetch built in.
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

export async function waitHttp(url, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
      last = new Error('HTTP ' + r.status);
    } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout waiting for ${url}: ${last}`);
}

export async function launchChrome(chromePath, profileDir) {
  fs.mkdirSync(profileDir, { recursive: true });
  const port = await freePort();
  const proc = spawn(chromePath, [
    '--headless=new', '--no-sandbox', '--disable-gpu',
    `--remote-debugging-port=${port}`, '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`, '--window-size=1440,900',
    '--no-first-run', '--no-default-browser-check', '--disable-sync',
    '--disable-background-networking', '--disable-component-update',
    '--disable-default-apps', '--disable-extensions', '--mute-audio',
    'about:blank',
  ], { stdio: 'ignore' });
  await waitHttp(`http://127.0.0.1:${port}/json/version`);
  return { proc, port };
}

export class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (e) => reject(new Error('CDP websocket error'));
      this.ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result);
        } else if (msg.method) {
          const cbs = this.listeners.get(msg.method);
          if (cbs) for (const cb of cbs) cb(msg.params);
        }
      };
    });
  }
  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(cb);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, timeout = 30000) {
    const r = await Promise.race([
      this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('eval timeout: ' + expression.slice(0, 80))), timeout)),
    ]);
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('JS exception: ' + (d.exception?.description || d.text || JSON.stringify(d)));
    }
    return r.result ? r.result.value : undefined;
  }
  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

export async function openPage(port, url, { width = 1440, height = 900 } = {}) {
  let target;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    if (res.ok) target = await res.json();
  } catch { /* fall through */ }
  if (!target) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === 'page');
  }
  if (!target) throw new Error('No Chrome page target');
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('DOM.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url });
  // Poll the app's ready flag (works even if the load event fires before wiring).
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    try {
      if (await cdp.eval('Boolean(window.__surfaceReady)')) break;
    } catch { /* context may not exist yet */ }
    await sleep(150);
  }
  return cdp;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function setFiles(cdp, selector, files) {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error('selector not found: ' + selector);
  await cdp.send('DOM.setFileInputFiles', { nodeId, files });
}

export async function mouseMove(cdp, x, y, buttons = 0) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: buttons ? 'left' : 'none', buttons });
}
export async function mouseDown(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
}
export async function mouseUp(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}
export async function clickAt(cdp, x, y) {
  await mouseMove(cdp, x, y);
  await mouseDown(cdp, x, y);
  await mouseUp(cdp, x, y);
}
export async function dragPath(cdp, points, steps = 8) {
  await mouseMove(cdp, points[0][0], points[0][1]);
  await mouseDown(cdp, points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    for (let s = 1; s <= steps; s++) {
      await mouseMove(cdp, x0 + (x1 - x0) * s / steps, y0 + (y1 - y0) * s / steps, 1);
    }
  }
  const last = points[points.length - 1];
  await mouseUp(cdp, last[0], last[1]);
}

export async function key(cdp, key, code, { modifiers = 0, vk = 0 } = {}) {
  const base = { key, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: key.length === 1 ? key : undefined });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

export async function screenshot(cdp, filePath) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
}
