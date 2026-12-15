'use strict';

/* Surface — image editor plugin for Kubik.
   No build step, no dependencies. Layers are offscreen canvases; the document
   keeps its background colour behind them and history is snapshot based. */

const VERSION = '0.1.0';
const TOOL_NAMES = {
  brush: 'Brush', eraser: 'Eraser', bucket: 'Bucket', gradient: 'Gradient',
  line: 'Line', rect: 'Rect', ellipse: 'Ellipse', text: 'Text',
  move: 'Move', marquee: 'Marquee', eyedropper: 'Pick', crop: 'Crop',
  hand: 'Pan', zoom: 'Zoom'
};
const TOOL_GROUPS = {
  brush: 'paint', eraser: 'paint', bucket: 'paint', gradient: 'paint',
  line: 'paint', rect: 'paint', ellipse: 'paint', text: 'edit',
  move: 'select', marquee: 'select', eyedropper: 'select', hand: 'select', zoom: 'select',
  crop: 'transform'
};
const TOOL_KEYS = {
  b: 'brush', e: 'eraser', g: 'bucket', d: 'gradient', l: 'line',
  u: 'rect', o: 'ellipse', t: 'text', v: 'move', m: 'marquee',
  i: 'eyedropper', c: 'crop', h: 'hand', z: 'zoom'
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round2 = (v) => Math.round(v * 100) / 100;

function defaultAdj() { return { brightness: 100, contrast: 100, saturation: 100, hue: 0, blur: 0 }; }
function hasAdjust() {
  const a = state.adjustments;
  return a.brightness !== 100 || a.contrast !== 100 || a.saturation !== 100 || a.hue !== 0 || a.blur !== 0;
}
function adjustFilter() {
  const a = state.adjustments;
  const parts = [];
  if (a.brightness !== 100) parts.push(`brightness(${a.brightness}%)`);
  if (a.contrast !== 100) parts.push(`contrast(${a.contrast}%)`);
  if (a.saturation !== 100) parts.push(`saturate(${a.saturation}%)`);
  if (a.hue !== 0) parts.push(`hue-rotate(${a.hue}deg)`);
  if (a.blur !== 0) parts.push(`blur(${a.blur}px)`);
  return parts.length ? parts.join(' ') : 'none';
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return { r: 0, g: 0, b: 0 };
  let s = m[1];
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  const n = parseInt(s, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}
function cloneCanvas(src) {
  const c = makeCanvas(src.width, src.height);
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image failed to load'));
    img.src = src;
  });
}

const state = {
  version: VERSION,
  w: 1280,
  h: 800,
  bgColor: '#1b1f25',
  layers: [],
  active: 0,
  nextId: 1,
  tool: 'brush',
  fg: '#eef1f4',
  bg: '#ff5230',
  brush: { size: 28, hardness: 0.8, opacity: 1 },
  bucket: { tolerance: 24 },
  shape: { mode: 'fill' },
  selection: null,
  crop: null,
  transient: null,
  adjustments: defaultAdj(),
  view: { zoom: 1, panX: 0, panY: 0 },
  fitMode: true,
  history: { stack: [], index: -1, bytes: 0 },
  dirty: false,
  pristine: true,
  busy: false,
  health: null,
  bridge: ''
};

let gesture = null;
let pinch = null;
let pointers = new Map();
let spaceDown = false;
let hover = null;
let textPoint = null;
let clipboard = null;
let bananaBusy = false;
let toastTimer = null;
let overlayScheduled = false;
let renderScheduled = false;
const els = {};

function cacheEls() {
  const ids = [
    'app', 'topbar', 'btnMenu', 'menu', 'ver', 'toolSlab', 'docRead', 'btnUndo', 'btnRedo',
    'btnOpen', 'btnSave', 'btnPanels', 'btnHelp', 'tools', 'center', 'options', 'stage',
    'doc', 'view', 'preview', 'emptyHint', 'cropBar', 'cropDims', 'cropApply', 'cropCancel',
    'textBar', 'textInput', 'textSize', 'textFont', 'textApply', 'textCancel', 'toast',
    'statusbar', 'statSize', 'statLayer', 'statPos', 'zoomOut', 'zoomIn', 'zoomLabel', 'zoomFit',
    'panels', 'panel-layers', 'panel-adjust', 'panel-banana', 'layerList',
    'btnAddLayer', 'btnDupLayer', 'btnDelLayer', 'btnLayerUp', 'btnLayerDown', 'btnMergeDown',
    'layerOpacity', 'layerOpacityVal', 'layerBlend', 'canvasColor', 'canvasColorTop',
    'canvasSwatches', 'fgColor', 'bgColor', 'swapColors', 'brushSize', 'brushSizeVal',
    'brushOpacity', 'brushOpacityVal', 'brushHardness', 'brushHardnessVal', 'bucketTol',
    'bucketTolVal', 'shapeMode', 'selInfo', 'btnDeselect', 'adjBrightness', 'adjContrast',
    'adjSaturation', 'adjHue', 'adjBlur', 'adjBrightnessVal', 'adjContrastVal',
    'adjSaturationVal', 'adjHueVal', 'adjBlurVal', 'adjReset', 'adjApply', 'adjInvert',
    'adjGray', 'imgFlipH', 'imgFlipV', 'imgRot90', 'bananaDot', 'bananaStatusText',
    'bananaPrompt', 'bananaAttach', 'bananaRun', 'bananaRunText', 'bananaMsg', 'bananaBridge',
    'modal-new', 'newW', 'newH', 'newColor', 'newCancel', 'newCreate',
    'modal-export', 'exportName', 'exportFormat', 'qualityField', 'exportQuality',
    'exportQualityVal', 'exportCancel', 'exportDo', 'modal-help', 'helpClose',
    'fileOpen', 'fileLayer', 'fileProject'
  ];
  for (const id of ids) els[id] = document.getElementById(id);
}

/* ------------------------------------------------------------------ layers --- */

function ctxOf(layer) { return layer.canvas.getContext('2d'); }
function activeLayer() { return state.layers[state.active] || null; }

function makeLayer(name) {
  return {
    id: state.nextId++, name: name || 'Layer',
    canvas: makeCanvas(state.w, state.h),
    visible: true, opacity: 1, blend: 'source-over'
  };
}

function resizeDocCanvases() {
  els.view.width = state.w;
  els.view.height = state.h;
  els.preview.width = state.w;
  els.preview.height = state.h;
  els.doc.style.width = state.w + 'px';
  els.doc.style.height = state.h + 'px';
}

function drawLayersTo(ctx, includeAdjust = true) {
  for (let i = 0; i < state.layers.length; i++) {
    const l = state.layers[i];
    if (!l.visible) continue;
    ctx.globalAlpha = clamp(l.opacity, 0, 1);
    ctx.globalCompositeOperation = l.blend || 'source-over';
    ctx.filter = (includeAdjust && i === state.active && hasAdjust()) ? adjustFilter() : 'none';
    ctx.drawImage(l.canvas, 0, 0, state.w, state.h);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = 'none';
}

function flattenToCanvas(includeAdjust = true) {
  const c = makeCanvas(state.w, state.h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = state.bgColor;
  ctx.fillRect(0, 0, state.w, state.h);
  drawLayersTo(ctx, includeAdjust);
  return c;
}

function renderDoc() {
  const ctx = els.view.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, state.w, state.h);
  ctx.imageSmoothingEnabled = true;
  ctx.fillStyle = state.bgColor;
  ctx.fillRect(0, 0, state.w, state.h);
  drawLayersTo(ctx, true);
}

function renderAll() {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(() => {
    renderScheduled = false;
    renderDoc();
    drawOverlay();
    updateSelectionUI();
  });
}
function renderNow() {
  renderDoc();
  drawOverlay();
  updateSelectionUI();
}
function scheduleOverlay() {
  if (overlayScheduled) return;
  overlayScheduled = true;
  requestAnimationFrame(() => {
    overlayScheduled = false;
    drawOverlay();
  });
}

function drawOverlay() {
  const p = els.preview.getContext('2d');
  p.setTransform(1, 0, 0, 1, 0, 0);
  p.clearRect(0, 0, state.w, state.h);
  const z = state.view.zoom || 1;

  if (state.selection && state.selection.w > 0 && state.selection.h > 0) {
    const s = state.selection;
    p.save();
    p.lineWidth = 1 / z;
    p.setLineDash([6 / z, 4 / z]);
    p.strokeStyle = '#0b0d10';
    p.strokeRect(s.x + 0.5 / z, s.y + 0.5 / z, s.w, s.h);
    p.lineDashOffset = 5 / z;
    p.strokeStyle = '#ffffff';
    p.strokeRect(s.x + 0.5 / z, s.y + 0.5 / z, s.w, s.h);
    p.restore();
  }

  if (state.crop && state.crop.w > 0 && state.crop.h > 0) {
    const c = state.crop;
    p.save();
    p.fillStyle = 'rgba(11,13,16,.58)';
    p.fillRect(0, 0, state.w, c.y);
    p.fillRect(0, c.y + c.h, state.w, Math.max(0, state.h - (c.y + c.h)));
    p.fillRect(0, c.y, c.x, c.h);
    p.fillRect(c.x + c.w, c.y, Math.max(0, state.w - (c.x + c.w)), c.h);
    p.lineWidth = 1.5 / z;
    p.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent-mode').trim() || '#46e1ff';
    p.strokeRect(c.x, c.y, c.w, c.h);
    p.lineWidth = 1 / z;
    p.strokeStyle = 'rgba(255,255,255,.35)';
    for (let i = 1; i < 3; i++) {
      p.beginPath();
      p.moveTo(c.x + c.w * i / 3, c.y);
      p.lineTo(c.x + c.w * i / 3, c.y + c.h);
      p.moveTo(c.x, c.y + c.h * i / 3);
      p.lineTo(c.x + c.w, c.y + c.h * i / 3);
      p.stroke();
    }
    p.restore();
  }

  if (state.transient) {
    p.save();
    try { state.transient(p); } catch (err) { /* ignore transient draw errors */ }
    p.restore();
  }

  if (hover && !gesture && (state.tool === 'brush' || state.tool === 'eraser')) {
    const r = Math.max(0.5, state.brush.size / 2);
    p.save();
    p.beginPath();
    p.arc(hover.x, hover.y, r, 0, Math.PI * 2);
    p.lineWidth = 2.5 / z;
    p.strokeStyle = 'rgba(0,0,0,.55)';
    p.stroke();
    p.lineWidth = 1 / z;
    p.strokeStyle = state.tool === 'eraser' ? '#ff5230' : '#ffffff';
    p.stroke();
    p.restore();
  }
}

/* ----------------------------------------------------------------- history --- */

function captureState() {
  return {
    w: state.w, h: state.h, bgColor: state.bgColor, active: state.active,
    adjustments: { ...state.adjustments },
    layers: state.layers.map((l) => ({
      id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
      blend: l.blend, canvas: cloneCanvas(l.canvas)
    }))
  };
}
function snapBytes(snap) {
  return snap.layers.reduce((a, l) => a + l.canvas.width * l.canvas.height * 4, 0);
}
function initHistory() {
  state.history = { stack: [captureState()], index: 0, bytes: 0 };
  state.history.bytes = snapBytes(state.history.stack[0]);
  updateHistoryUI();
}
function commitHistory() {
  const snap = captureState();
  const h = state.history;
  h.stack = h.stack.slice(0, h.index + 1);
  h.stack.push(snap);
  h.index = h.stack.length - 1;
  let total = h.stack.reduce((a, s) => a + snapBytes(s), 0);
  while ((h.stack.length > 24 || total > 190 * 1024 * 1024) && h.stack.length > 1) {
    const removed = h.stack.shift();
    total -= snapBytes(removed);
    h.index--;
  }
  h.bytes = total;
  state.dirty = true;
  state.pristine = false;
  updateEmptyHint();
  updateHistoryUI();
  renderLayersPanel();
  syncLayerProps();
}
function restoreSnapshot(snap) {
  state.w = snap.w;
  state.h = snap.h;
  state.bgColor = snap.bgColor;
  state.active = clamp(snap.active, 0, Math.max(0, snap.layers.length - 1));
  state.adjustments = { ...snap.adjustments };
  state.layers = snap.layers.map((l) => ({
    id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
    blend: l.blend, canvas: cloneCanvas(l.canvas)
  }));
  state.selection = clampSelection(state.selection);
  state.crop = null;
  state.transient = null;
  showCropBar(false);
  hideTextBar();
  resizeDocCanvases();
  updateCanvasColorInputs();
  updateAdjustUI();
  updateDocInfo();
  renderAll(); renderNow();
  renderLayersPanel();
  syncLayerProps();
}
function undo() {
  if (state.history.index <= 0) return;
  state.history.index--;
  restoreSnapshot(state.history.stack[state.history.index]);
  state.dirty = true;
  updateHistoryUI();
  toast('Undo');
}
function redo() {
  if (state.history.index >= state.history.stack.length - 1) return;
  state.history.index++;
  restoreSnapshot(state.history.stack[state.history.index]);
  state.dirty = true;
  updateHistoryUI();
  toast('Redo');
}
function updateHistoryUI() {
  els.btnUndo.disabled = state.history.index <= 0;
  els.btnRedo.disabled = state.history.index >= state.history.stack.length - 1;
}
function clampSelection(sel) {
  if (!sel) return null;
  const x = clamp(sel.x, 0, state.w);
  const y = clamp(sel.y, 0, state.h);
  const w = clamp(sel.w, 0, state.w - x);
  const h = clamp(sel.h, 0, state.h - y);
  return (w > 0 && h > 0) ? { x, y, w, h } : null;
}

/* -------------------------------------------------------------- document io --- */

function drawImageIntoLayer(layer, img, mode = 'contain') {
  const c = ctxOf(layer);
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  if (mode === 'native') {
    c.drawImage(img, 0, 0);
    return;
  }
  const dw = state.w, dh = state.h;
  let scale;
  if (mode === 'cover') scale = Math.max(dw / iw, dh / ih);
  else scale = Math.min(dw / iw, dh / ih);
  const w = iw * scale, h = ih * scale;
  const x = (dw - w) / 2, y = (dh - h) / 2;
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.drawImage(img, x, y, w, h);
}

function newDocument(w, h, bg, image, layerName, pristine) {
  state.w = Math.max(1, Math.round(w));
  state.h = Math.max(1, Math.round(h));
  state.bgColor = bg || '#1b1f25';
  state.selection = null;
  state.crop = null;
  state.transient = null;
  state.adjustments = defaultAdj();
  state.layers = [];
  state.active = 0;
  state.nextId = 1;
  const layer = makeLayer(layerName || 'Layer 1');
  if (image) drawImageIntoLayer(layer, image, 'native');
  state.layers.push(layer);
  state.pristine = !!pristine;
  state.dirty = false;
  gesture = null;
  pinch = null;
  pointers.clear();
  hover = null;
  textPoint = null;
  resizeDocCanvases();
  initHistory();
  updateCanvasColorInputs();
  updateAdjustUI();
  showCropBar(false);
  hideTextBar();
  fitView();
  updateDocInfo();
  updateEmptyHint();
  renderNow();
  renderLayersPanel();
  syncLayerProps();
  updateHistoryUI();
}

function addLayerFromImage(img, name, mode = 'contain') {
  const layer = makeLayer(name || 'Image');
  drawImageIntoLayer(layer, img, mode);
  const at = state.active + 1;
  state.layers.splice(at, 0, layer);
  state.active = at;
  renderAll();
  commitHistory();
  renderNow();
  return layer;
}

async function openImageFile(file) {
  if (!file) return;
  if (file.type === 'application/json' || /\.json$/i.test(file.name)) {
    await openProjectFile(file);
    return;
  }
  if (state.dirty && !(await uiConfirm('Replace document?', 'Unsaved changes to the current canvas will be lost.'))) return;
  const url = URL.createObjectURL(file);
  let img;
  try {
    img = await loadImage(url);
  } catch (err) {
    URL.revokeObjectURL(url);
    toast('Could not open that image');
    return;
  }
  URL.revokeObjectURL(url);
  const bg = state.bgColor || '#1b1f25';
  newDocument(img.naturalWidth, img.naturalHeight, bg, img, file.name.replace(/\.[^.]+$/, '') || 'Image', false);
  state.dirty = false;
  updateHistoryUI();
  toast(`Opened ${file.name} · ${img.naturalWidth}×${img.naturalHeight}`);
}

async function addImageLayerFile(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  let img;
  try {
    img = await loadImage(url);
  } catch (err) {
    URL.revokeObjectURL(url);
    toast('Could not open that image');
    return;
  }
  URL.revokeObjectURL(url);
  addLayerFromImage(img, file.name.replace(/\.[^.]+$/, '') || 'Image', 'contain');
  toast(`Added layer · ${file.name}`);
}

function addPastedImageLayer(img) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return null;
  const layer = makeLayer(`Pasted · ${iw}×${ih}`);
  const ctx = ctxOf(layer);
  const scale = Math.min(1, state.w / iw, state.h / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = (state.w - dw) / 2;
  const dy = (state.h - dh) / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, dx, dy, dw, dh);
  const at = state.active + 1;
  state.layers.splice(at, 0, layer);
  state.active = at;
  state.pristine = false;
  updateEmptyHint();
  renderAll(); renderNow();
  commitHistory();
  toast(`Pasted image as a new layer · ${iw}×${ih}`);
  return layer;
}

async function pasteImageFiles(files) {
  let added = 0;
  for (const file of files) {
    const url = URL.createObjectURL(file);
    let img;
    try {
      img = await loadImage(url);
    } catch (err) {
      URL.revokeObjectURL(url);
      toast('Could not paste that image');
      continue;
    }
    URL.revokeObjectURL(url);
    if (addPastedImageLayer(img)) added++;
  }
  return added;
}

async function openImageFromSrc(src, name = 'Image') {
  const img = await loadImage(src);
  newDocument(img.naturalWidth, img.naturalHeight, state.bgColor || '#1b1f25', img, name, false);
  state.dirty = false;
  updateHistoryUI();
  return img;
}

function saveProject() {
  const data = {
    app: 'surface', version: VERSION, w: state.w, h: state.h,
    bgColor: state.bgColor, active: state.active,
    layers: state.layers.map((l) => ({
      name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend,
      data: l.canvas.toDataURL('image/png')
    }))
  };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  downloadBlob(blob, 'surface-project.surface.json');
  toast('Project saved');
}

async function openProjectFile(file) {
  if (!file) return;
  if (state.dirty && !(await uiConfirm('Open project?', 'Unsaved changes to the current canvas will be lost.'))) return;
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (err) {
    toast('Not a Surface project');
    return;
  }
  if (!data || data.app !== 'surface' || !Array.isArray(data.layers)) {
    toast('Not a Surface project');
    return;
  }
  try {
    const imgs = await Promise.all(data.layers.map((l) => loadImage(l.data)));
    const w = Math.max(1, Math.round(data.w || 1280));
    const h = Math.max(1, Math.round(data.h || 800));
    state.w = w; state.h = h; state.bgColor = data.bgColor || '#1b1f25';
    state.adjustments = defaultAdj();
    state.selection = null; state.crop = null; state.transient = null;
    state.nextId = 1;
    state.layers = data.layers.map((l, i) => {
      const layer = makeLayer(l.name || `Layer ${i + 1}`);
      ctxOf(layer).drawImage(imgs[i], 0, 0, w, h);
      layer.visible = l.visible !== false;
      layer.opacity = typeof l.opacity === 'number' ? clamp(l.opacity, 0, 1) : 1;
      layer.blend = l.blend || 'source-over';
      return layer;
    });
    if (!state.layers.length) state.layers = [makeLayer('Layer 1')];
    state.active = clamp(data.active || 0, 0, state.layers.length - 1);
    state.pristine = false; state.dirty = false;
    resizeDocCanvases();
    initHistory();
    updateCanvasColorInputs(); updateAdjustUI(); showCropBar(false); hideTextBar();
    fitView(); updateDocInfo(); updateEmptyHint(); renderNow();
    renderLayersPanel(); syncLayerProps(); updateHistoryUI();
    toast('Project opened');
  } catch (err) {
    toast('Project failed to open');
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* --------------------------------------------------------------- views/pan --- */

function applyView() {
  els.doc.style.transform = `translate(${state.view.panX}px, ${state.view.panY}px) scale(${state.view.zoom})`;
  els.zoomLabel.textContent = Math.round(state.view.zoom * 100) + '%';
}
function fitView() {
  const r = els.stage.getBoundingClientRect();
  const pad = 40;
  const z = Math.min((r.width - pad * 2) / state.w, (r.height - pad * 2) / state.h, 6);
  state.view.zoom = clamp(z, 0.02, 16);
  state.view.panX = (r.width - state.w * state.view.zoom) / 2;
  state.view.panY = (r.height - state.h * state.view.zoom) / 2;
  state.fitMode = true;
  applyView();
  scheduleOverlay();
}
function zoomAt(clientX, clientY, factor) {
  const r = els.stage.getBoundingClientRect();
  const px = clientX - r.left, py = clientY - r.top;
  const old = state.view.zoom;
  const nz = clamp(old * factor, 0.02, 32);
  const dx = (px - state.view.panX) / old;
  const dy = (py - state.view.panY) / old;
  state.view.zoom = nz;
  state.view.panX = px - dx * nz;
  state.view.panY = py - dy * nz;
  state.fitMode = false;
  applyView();
  scheduleOverlay();
}
function toDoc(clientX, clientY) {
  const r = els.doc.getBoundingClientRect();
  return {
    x: (clientX - r.left) * state.w / Math.max(1, r.width),
    y: (clientY - r.top) * state.h / Math.max(1, r.height)
  };
}
function inDoc(p) {
  return p.x >= 0 && p.y >= 0 && p.x <= state.w && p.y <= state.h;
}
function normRect(a, b) {
  const x1 = clamp(Math.min(a.x, b.x), 0, state.w);
  const x2 = clamp(Math.max(a.x, b.x), 0, state.w);
  const y1 = clamp(Math.min(a.y, b.y), 0, state.h);
  const y2 = clamp(Math.max(a.y, b.y), 0, state.h);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/* --------------------------------------------------------------- tools/ui --- */

function setTool(tool) {
  if (!TOOL_NAMES[tool]) return;
  state.tool = tool;
  document.documentElement.dataset.group = TOOL_GROUPS[tool] || 'select';
  document.documentElement.dataset.tool = tool;
  els.toolSlab.textContent = TOOL_NAMES[tool];
  $$('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  updateOptions();
  updateCursor();
  hover = null;
  if (tool !== 'text') hideTextBar();
  if (tool !== 'crop') showCropBar(false);
  if (tool === 'crop' && state.crop) showCropBar(true);
  scheduleOverlay();
}

function updateOptions() {
  $$('#options [data-tools]').forEach((el) => {
    const list = el.dataset.tools.split(/\s+/);
    el.hidden = !(list.includes('*') || list.includes(state.tool));
  });
}
function updateCursor() {
  let c = 'crosshair';
  if (state.tool === 'move') c = 'move';
  else if (state.tool === 'hand') c = 'grab';
  else if (state.tool === 'zoom') c = 'zoom-in';
  else if (state.tool === 'text') c = 'text';
  els.stage.style.cursor = c;
}

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2200);
}

function updateSelectionUI() {
  if (!els.selInfo) return;
  const s = state.selection;
  els.selInfo.textContent = (s && s.w > 0 && s.h > 0)
    ? `${Math.round(s.w)}×${Math.round(s.h)} selected` : 'No selection';
  els.btnDeselect.disabled = !(s && s.w > 0 && s.h > 0);
}
function updateDocInfo() {
  els.statSize.textContent = `${state.w}×${state.h}`;
  els.statLayer.textContent = (activeLayer() && activeLayer().name) || '—';
  els.docRead.textContent = `Untitled · ${state.w}×${state.h}`;
  els.ver.textContent = VERSION;
}
function updateEmptyHint() {
  els.emptyHint.hidden = !state.pristine;
}
function updateHistoryButtons() { updateHistoryUI(); }

function updateCanvasColorInputs() {
  els.canvasColor.value = state.bgColor;
  els.canvasColorTop.value = state.bgColor;
  els.newColor.value = state.bgColor;
}
function setCanvasColor(color, commit) {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return;
  state.bgColor = color;
  els.canvasColor.value = color;
  els.canvasColorTop.value = color;
  state.pristine = false;
  updateEmptyHint();
  renderAll();
  if (commit) commitHistory();
}

function syncLayerProps() {
  const l = activeLayer();
  if (!l) return;
  els.layerOpacity.value = Math.round(l.opacity * 100);
  els.layerOpacityVal.textContent = Math.round(l.opacity * 100) + '%';
  els.layerBlend.value = l.blend || 'source-over';
  els.statLayer.textContent = l.name;
}

function renameLayerByIndex(index) {
  const l = state.layers[index];
  if (!l) return;
  const name = window.prompt('Layer name', l.name);
  if (name && name.trim() && name.trim() !== l.name) {
    l.name = name.trim();
    renderLayersPanel();
    syncLayerProps();
    commitHistory();
  }
}

function renderLayersPanel() {
  if (!els.layerList) return;
  els.layerList.innerHTML = '';
  for (let i = state.layers.length - 1; i >= 0; i--) {
    const l = state.layers[i];
    const row = document.createElement('div');
    row.className = 'layer-row' + (i === state.active ? ' active' : '');
    row.dataset.id = String(l.id);

    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'eye' + (l.visible ? ' on' : '');
    eye.title = l.visible ? 'Hide layer' : 'Show layer';
    eye.innerHTML = `<svg><use href="#i-${l.visible ? 'eye' : 'eye-off'}"/></svg>`;
    eye.addEventListener('click', (ev) => {
      ev.stopPropagation();
      l.visible = !l.visible;
      renderAll();
      renderLayersPanel();
      commitHistory();
    });

    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    const tc = document.createElement('canvas');
    tc.width = 40; tc.height = 40;
    const tctx = tc.getContext('2d');
    tctx.imageSmoothingEnabled = true;
    tctx.drawImage(l.canvas, 0, 0, 40, 40);
    thumb.appendChild(tc);

    const info = document.createElement('div');
    info.className = 'layer-info';
    const nameEl = document.createElement('div');
    nameEl.className = 'layer-name';
    nameEl.textContent = l.name;
    const metaEl = document.createElement('div');
    metaEl.className = 'layer-meta';
    metaEl.textContent = `${Math.round(l.opacity * 100)}% · ${blendLabel(l.blend)}`;
    info.append(nameEl, metaEl);

    row.append(eye, thumb, info);
    row.addEventListener('click', () => {
      if (state.active !== i) {
        state.active = i;
        syncLayerProps();
        updateDocInfo();
        renderLayersPanel();
        renderAll();
      }
    });
    row.addEventListener('dblclick', () => renameLayerByIndex(i));
    els.layerList.appendChild(row);
  }
}
function blendLabel(v) {
  const map = {
    'source-over': 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay',
    darken: 'Darken', lighten: 'Lighten', 'color-dodge': 'Dodge', 'color-burn': 'Burn',
    'soft-light': 'Soft', 'hard-light': 'Hard', difference: 'Difference', exclusion: 'Exclusion',
    hue: 'Hue', saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity'
  };
  return map[v] || v;
}

function addLayer() {
  const layer = makeLayer('Layer ' + (state.layers.length + 1));
  const at = state.active + 1;
  state.layers.splice(at, 0, layer);
  state.active = at;
  state.pristine = false;
  updateEmptyHint();
  renderAll(); renderNow();
  commitHistory();
  toast('New layer');
}
function duplicateLayer() {
  const l = activeLayer();
  if (!l) return;
  const copy = makeLayer(l.name + ' copy');
  ctxOf(copy).drawImage(l.canvas, 0, 0);
  copy.visible = l.visible; copy.opacity = l.opacity; copy.blend = l.blend;
  const at = state.active + 1;
  state.layers.splice(at, 0, copy);
  state.active = at;
  renderAll(); renderNow();
  commitHistory();
  toast('Layer duplicated');
}
function deleteLayer() {
  if (state.layers.length <= 1) { toast('Need at least one layer'); return; }
  state.layers.splice(state.active, 1);
  state.active = clamp(state.active, 0, state.layers.length - 1);
  renderAll(); renderNow();
  commitHistory();
  toast('Layer deleted');
}
function moveLayer(dir) {
  const i = state.active;
  const j = i + dir;
  if (j < 0 || j >= state.layers.length) return;
  const tmp = state.layers[i];
  state.layers[i] = state.layers[j];
  state.layers[j] = tmp;
  state.active = j;
  renderAll(); renderNow();
  commitHistory();
}
function mergeDown() {
  if (state.active <= 0) { toast('No layer below'); return; }
  const upper = state.layers[state.active];
  const lower = state.layers[state.active - 1];
  const ctx = ctxOf(lower);
  ctx.save();
  ctx.globalAlpha = clamp(upper.opacity, 0, 1);
  ctx.globalCompositeOperation = upper.blend || 'source-over';
  if (upper.visible) ctx.drawImage(upper.canvas, 0, 0);
  ctx.restore();
  state.layers.splice(state.active, 1);
  state.active = state.active - 1;
  state.adjustments = defaultAdj();
  updateAdjustUI();
  renderAll(); renderNow();
  commitHistory();
  toast('Merged down');
}
function flattenImage() {
  const c = makeCanvas(state.w, state.h);
  const ctx = c.getContext('2d');
  drawLayersTo(ctx, true);
  const layer = makeLayer('Flattened');
  ctxOf(layer).drawImage(c, 0, 0);
  state.layers = [layer];
  state.active = 0;
  state.adjustments = defaultAdj();
  state.selection = null;
  updateAdjustUI();
  renderAll(); renderNow();
  commitHistory();
  toast('Flattened');
}

/* --------------------------------------------------------------- painting --- */

function selectionClip(ctx) {
  const s = state.selection;
  if (s && s.w > 0 && s.h > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(s.x, s.y, s.w, s.h);
    ctx.clip();
    return true;
  }
  return false;
}

function stamp(g, x, y) {
  const ctx = g.bctx;
  const r = Math.max(0.5, g.size / 2);
  const color = g.eraser ? '#000000' : g.color;
  if (g.hardness >= 0.999) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const rgb = hexToRgb(color);
  const grad = ctx.createRadialGradient(x, y, r * g.hardness, x, y, r);
  grad.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},1)`);
  grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function strokeTo(g, p) {
  const dx = p.x - g.last.x, dy = p.y - g.last.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= 0.0001) return;
  const step = Math.max(1, g.size * 0.15);
  const n = Math.max(1, Math.ceil(dist / step));
  for (let i = 1; i <= n; i++) {
    stamp(g, g.last.x + dx * i / n, g.last.y + dy * i / n);
  }
  g.last = p;
  g.moved = true;
}
function applyStrokeBuffer(g) {
  const ctx = ctxOf(g.layer);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.filter = 'none';
  ctx.clearRect(0, 0, state.w, state.h);
  ctx.drawImage(g.base, 0, 0);
  const clipped = selectionClip(ctx);
  ctx.globalAlpha = g.opacity;
  ctx.globalCompositeOperation = g.eraser ? 'destination-out' : 'source-over';
  ctx.drawImage(g.buffer, 0, 0);
  if (clipped) ctx.restore();
  ctx.restore();
}

function beginStroke(e, p) {
  const layer = activeLayer();
  if (!layer) return;
  const g = {
    type: state.tool, pointerId: e.pointerId, layer,
    base: cloneCanvas(layer.canvas),
    buffer: makeCanvas(state.w, state.h),
    last: p, moved: false, eraser: state.tool === 'eraser',
    size: state.brush.size, hardness: state.brush.hardness,
    opacity: state.brush.opacity, color: state.fg
  };
  g.bctx = g.buffer.getContext('2d');
  gesture = g;
  stamp(g, p.x, p.y);
  applyStrokeBuffer(g);
  renderAll();
}

function shapePoints(tool, a, b, constrain) {
  let x0 = a.x, y0 = a.y, x1 = b.x, y1 = b.y;
  if (constrain) {
    const dx = x1 - x0, dy = y1 - y0;
    if (tool === 'line') {
      const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(dx, dy);
      x1 = x0 + Math.cos(ang) * len;
      y1 = y0 + Math.sin(ang) * len;
    } else {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      x1 = x0 + (dx < 0 ? -side : side);
      y1 = y0 + (dy < 0 ? -side : side);
    }
  }
  return { x0, y0, x1, y1 };
}
function drawShape(ctx, tool, a, b, color, lineWidth, mode, constrain) {
  const { x0, y0, x1, y1 } = shapePoints(tool, a, b, constrain);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(0.5, lineWidth);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (tool === 'line') {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  } else {
    const rx = Math.min(x0, x1), ry = Math.min(y0, y1);
    const rw = Math.abs(x1 - x0), rh = Math.abs(y1 - y0);
    if (tool === 'rect') {
      if (mode === 'fill') ctx.fillRect(rx, ry, rw, rh);
      else ctx.strokeRect(rx, ry, rw, rh);
    } else if (tool === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(rx + rw / 2, ry + rh / 2, Math.max(0, rw / 2), Math.max(0, rh / 2), 0, 0, Math.PI * 2);
      if (mode === 'fill') ctx.fill(); else ctx.stroke();
    }
  }
  ctx.restore();
}

function drawGradient(ctx, a, b, colorA, colorB) {
  if (Math.hypot(b.x - a.x, b.y - a.y) < 0.01) return;
  const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  g.addColorStop(0, colorA);
  g.addColorStop(1, colorB);
  ctx.save();
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, state.w, state.h);
  ctx.restore();
}

function bucketFill(p) {
  const layer = activeLayer();
  if (!layer) return;
  const ctx = ctxOf(layer);
  const w = state.w, h = state.h;
  const sx = Math.floor(clamp(p.x, 0, w - 1));
  const sy = Math.floor(clamp(p.y, 0, h - 1));
  const s = state.selection;
  const minX = s ? Math.floor(clamp(s.x, 0, w)) : 0;
  const maxX = s ? Math.floor(clamp(s.x + s.w, 0, w)) - 1 : w - 1;
  const minY = s ? Math.floor(clamp(s.y, 0, h)) : 0;
  const maxY = s ? Math.floor(clamp(s.y + s.h, 0, h)) - 1 : h - 1;
  if (sx < minX || sx > maxX || sy < minY || sy > maxY) return;
  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;
  const start = (sy * w + sx) * 4;
  const t0 = data[start], t1 = data[start + 1], t2 = data[start + 2], t3 = data[start + 3];
  const fg = hexToRgb(state.fg);
  const fa = Math.round(255 * state.brush.opacity);
  if (t0 === fg.r && t1 === fg.g && t2 === fg.b && t3 === fa) return;
  const tol = state.bucket.tolerance * 2.55;
  const matches = (i) => {
    if (data[i + 3] === 0 && t3 === 0) return true;
    return Math.max(Math.abs(data[i] - t0), Math.abs(data[i + 1] - t1),
      Math.abs(data[i + 2] - t2), Math.abs(data[i + 3] - t3)) <= tol;
  };
  const visited = new Uint8Array(w * h);
  const stack = [[sx, sy]];
  while (stack.length) {
    const [cx, cy] = stack.pop();
    const row = cy * w;
    if (visited[row + cx] || !matches((row + cx) * 4)) continue;
    let x1 = cx;
    while (x1 > minX) {
      const idx = row + x1 - 1;
      if (visited[idx] || !matches(idx * 4)) break;
      x1--;
    }
    let x2 = cx;
    while (x2 < maxX) {
      const idx = row + x2 + 1;
      if (visited[idx] || !matches(idx * 4)) break;
      x2++;
    }
    for (let x = x1; x <= x2; x++) {
      const i = (row + x) * 4;
      data[i] = fg.r; data[i + 1] = fg.g; data[i + 2] = fg.b; data[i + 3] = fa;
      visited[row + x] = 1;
    }
    for (const dy of [-1, 1]) {
      const ny = cy + dy;
      if (ny < minY || ny > maxY) continue;
      const nr = ny * w;
      let inSpan = false;
      for (let x = x1; x <= x2; x++) {
        const idx = nr + x;
        const ok = !visited[idx] && matches(idx * 4);
        if (ok && !inSpan) { stack.push([x, ny]); inSpan = true; }
        else if (!ok) inSpan = false;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

function sampleColor(p) {
  const x = clamp(Math.floor(p.x), 0, state.w - 1);
  const y = clamp(Math.floor(p.y), 0, state.h - 1);
  const d = els.view.getContext('2d').getImageData(x, y, 1, 1).data;
  return rgbToHex(d[0], d[1], d[2]);
}

/* --------------------------------------------------------- text & selection --- */

function showTextBar(on) {
  els.textBar.classList.toggle('show', !!on);
  if (on) {
    setTimeout(() => { els.textInput.focus(); els.textInput.select(); }, 0);
  }
}
function hideTextBar() {
  els.textBar.classList.remove('show');
  textPoint = null;
}
function applyText() {
  if (!textPoint) { hideTextBar(); return; }
  const text = els.textInput.value;
  if (!text.trim()) { hideTextBar(); return; }
  const size = clamp(parseFloat(els.textSize.value) || 64, 4, 2000);
  const font = els.textFont.value || 'Archivo, sans-serif';
  const layer = activeLayer();
  if (layer) {
    const ctx = ctxOf(layer);
    ctx.save();
    const clipped = selectionClip(ctx);
    ctx.globalAlpha = state.brush.opacity;
    ctx.fillStyle = state.fg;
    ctx.textBaseline = 'top';
    ctx.font = `${size}px ${font}`;
    const lines = text.split(/\r?\n/);
    const lh = size * 1.2;
    lines.forEach((line, i) => ctx.fillText(line, textPoint.x, textPoint.y + i * lh));
    if (clipped) ctx.restore();
    ctx.restore();
  }
  hideTextBar();
  renderAll(); renderNow();
  commitHistory();
}

function selectAll() {
  state.selection = { x: 0, y: 0, w: state.w, h: state.h };
  renderAll(); renderNow();
}
function deselect() {
  if (!state.selection) return;
  state.selection = null;
  renderAll(); renderNow();
}
function clearSelectionPixels() {
  const layer = activeLayer();
  if (!layer) return;
  const ctx = ctxOf(layer);
  if (state.selection) {
    const s = state.selection;
    ctx.clearRect(s.x, s.y, s.w, s.h);
  } else {
    ctx.clearRect(0, 0, state.w, state.h);
  }
  renderAll(); renderNow();
  commitHistory();
}
function copySelection() {
  const layer = activeLayer();
  const s = state.selection;
  if (!layer || !s) { toast('Select a region first'); return false; }
  const c = makeCanvas(s.w, s.h);
  c.getContext('2d').drawImage(layer.canvas, s.x, s.y, s.w, s.h, 0, 0, c.width, c.height);
  clipboard = { canvas: c, x: Math.round(s.x), y: Math.round(s.y) };
  toast('Copied');
  return true;
}
function cutSelection() {
  if (!copySelection()) return;
  const s = state.selection;
  if (!s) return;
  ctxOf(activeLayer()).clearRect(s.x, s.y, s.w, s.h);
  renderAll(); renderNow();
  commitHistory();
}
function pasteClipboard() {
  if (!clipboard) { toast('Clipboard is empty'); return; }
  const layer = activeLayer();
  if (!layer) return;
  const ctx = ctxOf(layer);
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(clipboard.canvas, clipboard.x, clipboard.y);
  ctx.restore();
  state.selection = clampSelection({
    x: clipboard.x, y: clipboard.y, w: clipboard.canvas.width, h: clipboard.canvas.height
  });
  renderAll(); renderNow();
  commitHistory();
  toast('Pasted');
}

/* --------------------------------------------------------------- crop --- */

function showCropBar(on) {
  els.cropBar.classList.toggle('show', !!on);
  if (on && state.crop) {
    els.cropDims.textContent = `${Math.round(state.crop.w)}×${Math.round(state.crop.h)}`;
  }
}
function applyCrop() {
  const c = state.crop;
  if (!c || c.w < 1 || c.h < 1) return;
  const nw = Math.max(1, Math.round(c.w));
  const nh = Math.max(1, Math.round(c.h));
  const ox = Math.round(c.x), oy = Math.round(c.y);
  state.layers = state.layers.map((l) => {
    const nc = makeCanvas(nw, nh);
    nc.getContext('2d').drawImage(l.canvas, -ox, -oy);
    return { ...l, canvas: nc };
  });
  state.w = nw; state.h = nh;
  state.selection = null;
  state.crop = null;
  state.adjustments = defaultAdj();
  state.pristine = false;
  resizeDocCanvases();
  showCropBar(false);
  updateAdjustUI();
  updateDocInfo();
  updateEmptyHint();
  fitView();
  renderNow();
  commitHistory();
  toast(`Cropped · ${nw}×${nh}`);
}
function cancelCrop() {
  state.crop = null;
  showCropBar(false);
  renderAll(); renderNow();
}

/* ----------------------------------------------------------- adjustments --- */

function updateAdjustUI() {
  const a = state.adjustments;
  const pairs = [
    ['adjBrightness', 'adjBrightnessVal', a.brightness],
    ['adjContrast', 'adjContrastVal', a.contrast],
    ['adjSaturation', 'adjSaturationVal', a.saturation],
    ['adjHue', 'adjHueVal', a.hue],
    ['adjBlur', 'adjBlurVal', a.blur]
  ];
  for (const [id, vid, val] of pairs) {
    if (els[id]) els[id].value = val;
    if (els[vid]) els[vid].textContent = String(Math.round(val));
  }
}
function onAdjustInput() {
  const a = state.adjustments;
  a.brightness = parseFloat(els.adjBrightness.value);
  a.contrast = parseFloat(els.adjContrast.value);
  a.saturation = parseFloat(els.adjSaturation.value);
  a.hue = parseFloat(els.adjHue.value);
  a.blur = parseFloat(els.adjBlur.value);
  els.adjBrightnessVal.textContent = String(Math.round(a.brightness));
  els.adjContrastVal.textContent = String(Math.round(a.contrast));
  els.adjSaturationVal.textContent = String(Math.round(a.saturation));
  els.adjHueVal.textContent = String(Math.round(a.hue));
  els.adjBlurVal.textContent = String(Math.round(a.blur));
  renderAll();
}
function bakeAdjustments(resetUi = true) {
  if (!hasAdjust()) return false;
  const layer = activeLayer();
  if (!layer) return false;
  const filtered = makeCanvas(state.w, state.h);
  const fctx = filtered.getContext('2d');
  fctx.filter = adjustFilter();
  fctx.drawImage(layer.canvas, 0, 0);
  fctx.filter = 'none';
  if (state.selection) {
    const out = cloneCanvas(layer.canvas);
    const octx = out.getContext('2d');
    octx.save();
    octx.beginPath();
    octx.rect(state.selection.x, state.selection.y, state.selection.w, state.selection.h);
    octx.clip();
    octx.drawImage(filtered, 0, 0);
    octx.restore();
    layer.canvas = out;
  } else {
    layer.canvas = filtered;
  }
  if (resetUi) {
    state.adjustments = defaultAdj();
    updateAdjustUI();
  }
  renderAll();
  return true;
}
function applyAdjustments() {
  if (!hasAdjust()) { toast('No adjustments'); return; }
  bakeAdjustments(true);
  renderNow();
  commitHistory();
  toast('Adjustments applied');
}
function quickFilter(filterStr, label) {
  const layer = activeLayer();
  if (!layer) return;
  const filtered = makeCanvas(state.w, state.h);
  const fctx = filtered.getContext('2d');
  fctx.filter = filterStr;
  fctx.drawImage(layer.canvas, 0, 0);
  fctx.filter = 'none';
  if (state.selection) {
    const out = cloneCanvas(layer.canvas);
    const octx = out.getContext('2d');
    octx.save();
    octx.beginPath();
    octx.rect(state.selection.x, state.selection.y, state.selection.w, state.selection.h);
    octx.clip();
    octx.drawImage(filtered, 0, 0);
    octx.restore();
    layer.canvas = out;
  } else {
    layer.canvas = filtered;
  }
  renderAll(); renderNow();
  commitHistory();
  toast(label);
}
function flipImage(axis) {
  state.layers = state.layers.map((l) => {
    const nc = makeCanvas(state.w, state.h);
    const c = nc.getContext('2d');
    if (axis === 'h') { c.translate(state.w, 0); c.scale(-1, 1); }
    else { c.translate(0, state.h); c.scale(1, -1); }
    c.drawImage(l.canvas, 0, 0);
    return { ...l, canvas: nc };
  });
  state.pristine = false;
  renderAll(); renderNow();
  commitHistory();
  toast(axis === 'h' ? 'Flipped horizontally' : 'Flipped vertically');
}
function rotateImage() {
  const nw = state.h, nh = state.w;
  state.layers = state.layers.map((l) => {
    const nc = makeCanvas(nw, nh);
    const c = nc.getContext('2d');
    c.translate(nw, 0);
    c.rotate(Math.PI / 2);
    c.drawImage(l.canvas, 0, 0);
    return { ...l, canvas: nc };
  });
  state.w = nw; state.h = nh;
  state.selection = null;
  state.crop = null;
  state.adjustments = defaultAdj();
  state.pristine = false;
  resizeDocCanvases();
  showCropBar(false);
  updateAdjustUI();
  updateDocInfo();
  updateEmptyHint();
  fitView();
  renderNow();
  commitHistory();
  toast('Rotated 90°');
}

/* --------------------------------------------------------------- gestures --- */

function updatePos(p) {
  if (p && inDoc(p)) els.statPos.textContent = `${Math.floor(p.x)}, ${Math.floor(p.y)}`;
  else els.statPos.textContent = '–';
}

function beginPan(e) {
  gesture = {
    type: 'pan', pointerId: e.pointerId,
    startX: e.clientX, startY: e.clientY,
    panX: state.view.panX, panY: state.view.panY
  };
  state.fitMode = false;
  els.stage.style.cursor = 'grabbing';
}

function cancelGesture() {
  if (!gesture) return;
  const g = gesture;
  if ((g.type === 'brush' || g.type === 'eraser' || g.type === 'move') && g.layer && g.base) {
    const ctx = ctxOf(g.layer);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, state.w, state.h);
    ctx.drawImage(g.base, 0, 0);
  }
  if (g.type === 'move' && g.sel) state.selection = g.sel;
  state.transient = null;
  gesture = null;
  hover = null;
  renderAll(); renderNow();
}

function onPointerDown(e) {
  if (e.button === 2) return;
  if (els.menu && !els.menu.hidden) closeMenu();
  if (window.matchMedia('(max-width: 860px)').matches) els.panels.classList.remove('open');

  if (e.pointerType === 'touch') {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      if (gesture) cancelGesture();
      startPinch();
      return;
    }
  }
  if (gesture || pinch) return;
  try { els.stage.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const p = toDoc(e.clientX, e.clientY);
  updatePos(p);

  if (e.button === 1 || spaceDown || state.tool === 'hand') { beginPan(e); return; }
  if (state.tool === 'zoom') {
    zoomAt(e.clientX, e.clientY, e.altKey ? 1 / 1.25 : 1.25);
    return;
  }
  if (!inDoc(p)) return;

  switch (state.tool) {
    case 'brush':
    case 'eraser':
      beginStroke(e, p);
      break;
    case 'bucket':
      bucketFill(p);
      renderAll(); renderNow();
      commitHistory();
      break;
    case 'gradient': {
      gesture = { type: 'gradient', pointerId: e.pointerId, start: p, current: p, moved: false };
      state.transient = (ctx) => {
        if (state.selection) { ctx.save(); ctx.beginPath(); ctx.rect(state.selection.x, state.selection.y, state.selection.w, state.selection.h); ctx.clip(); }
        drawGradient(ctx, gesture.start, gesture.current, state.fg, state.bg);
        if (state.selection) ctx.restore();
      };
      scheduleOverlay();
      break;
    }
    case 'line':
    case 'rect':
    case 'ellipse': {
      gesture = {
        type: state.tool, pointerId: e.pointerId, start: p, current: p,
        constrain: e.shiftKey, moved: false
      };
      state.transient = (ctx) => {
        drawShape(ctx, state.tool, gesture.start, gesture.current, state.fg, state.brush.size, state.shape.mode, gesture.constrain);
      };
      scheduleOverlay();
      break;
    }
    case 'text':
      textPoint = p;
      showTextBar(true);
      break;
    case 'eyedropper': {
      const c = sampleColor(p);
      state.fg = c;
      els.fgColor.value = c;
      gesture = { type: 'eyedropper', pointerId: e.pointerId };
      toast('Picked ' + c);
      break;
    }
    case 'marquee': {
      gesture = { type: 'marquee', pointerId: e.pointerId, start: p, current: p, moved: false };
      state.selection = null;
      scheduleOverlay();
      break;
    }
    case 'move': {
      const layer = activeLayer();
      if (!layer) break;
      if (state.selection) {
        const s = state.selection;
        if (!(p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h)) {
          toast('Click inside selection, or deselect');
          break;
        }
        const base = cloneCanvas(layer.canvas);
        const temp = makeCanvas(s.w, s.h);
        temp.getContext('2d').drawImage(base, s.x, s.y, s.w, s.h, 0, 0, s.w, s.h);
        const without = cloneCanvas(base);
        without.getContext('2d').clearRect(s.x, s.y, s.w, s.h);
        gesture = {
          type: 'move', pointerId: e.pointerId, layer, base, without, temp,
          sel: { ...s }, start: p, dx: 0, dy: 0, moved: false
        };
      } else {
        gesture = {
          type: 'move', pointerId: e.pointerId, layer, base: cloneCanvas(layer.canvas),
          sel: null, start: p, dx: 0, dy: 0, moved: false
        };
      }
      break;
    }
    case 'crop': {
      gesture = { type: 'crop', pointerId: e.pointerId, start: p, current: p };
      state.crop = { x: p.x, y: p.y, w: 0, h: 0 };
      showCropBar(false);
      scheduleOverlay();
      break;
    }
    default:
      break;
  }
}

function startPinch() {
  const pts = Array.from(pointers.values());
  if (pts.length < 2) return;
  const rect = els.stage.getBoundingClientRect();
  const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
  const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
  pinch = {
    dist, mid, zoom: state.view.zoom, panX: state.view.panX, panY: state.view.panY,
    docX: (mid.x - rect.left - state.view.panX) / state.view.zoom,
    docY: (mid.y - rect.top - state.view.panY) / state.view.zoom,
    rect
  };
  state.fitMode = false;
}
function updatePinch() {
  if (!pinch) return;
  const pts = Array.from(pointers.values());
  if (pts.length < 2) return;
  const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
  const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
  const z = clamp(pinch.zoom * dist / pinch.dist, 0.02, 32);
  state.view.zoom = z;
  state.view.panX = mid.x - pinch.rect.left - pinch.docX * z;
  state.view.panY = mid.y - pinch.rect.top - pinch.docY * z;
  applyView();
  scheduleOverlay();
}

function onPointerMove(e) {
  if (e.pointerType === 'touch' && pointers.has(e.pointerId)) {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  if (pinch) { updatePinch(); return; }
  const p = toDoc(e.clientX, e.clientY);
  updatePos(p);
  if (!gesture) {
    const wasHover = hover;
    hover = (inDoc(p) && (state.tool === 'brush' || state.tool === 'eraser')) ? p : null;
    if (hover || wasHover) scheduleOverlay();
    return;
  }
  if (e.pointerId !== gesture.pointerId) return;
  const g = gesture;
  switch (g.type) {
    case 'pan': {
      state.view.panX = g.panX + (e.clientX - g.startX);
      state.view.panY = g.panY + (e.clientY - g.startY);
      applyView();
      scheduleOverlay();
      break;
    }
    case 'brush':
    case 'eraser': {
      const ceList = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
      if (ceList && ceList.length) {
        for (const ce of ceList) strokeTo(g, toDoc(ce.clientX, ce.clientY));
      } else {
        strokeTo(g, p);
      }
      applyStrokeBuffer(g);
      renderAll();
      break;
    }
    case 'gradient': {
      g.current = p;
      g.moved = true;
      scheduleOverlay();
      break;
    }
    case 'line':
    case 'rect':
    case 'ellipse': {
      g.current = p;
      g.constrain = e.shiftKey;
      g.moved = true;
      scheduleOverlay();
      break;
    }
    case 'marquee': {
      g.current = p;
      g.moved = true;
      state.selection = normRect(g.start, p);
      scheduleOverlay();
      break;
    }
    case 'crop': {
      g.current = p;
      state.crop = normRect(g.start, p);
      showCropBar(state.crop.w > 1 && state.crop.h > 1);
      scheduleOverlay();
      break;
    }
    case 'move': {
      const dx = Math.round(p.x - g.start.x);
      const dy = Math.round(p.y - g.start.y);
      g.dx = dx; g.dy = dy;
      if (dx !== 0 || dy !== 0) g.moved = true;
      const ctx = ctxOf(g.layer);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, state.w, state.h);
      if (g.sel) {
        ctx.drawImage(g.without, 0, 0);
        ctx.drawImage(g.temp, g.sel.x + dx, g.sel.y + dy);
        state.selection = { x: g.sel.x + dx, y: g.sel.y + dy, w: g.sel.w, h: g.sel.h };
      } else {
        ctx.drawImage(g.base, dx, dy);
      }
      ctx.restore();
      renderAll();
      break;
    }
    case 'eyedropper': {
      if (inDoc(p)) {
        const c = sampleColor(p);
        state.fg = c;
        els.fgColor.value = c;
      }
      break;
    }
    default:
      break;
  }
}

function onPointerUp(e) {
  if (e.pointerType === 'touch') {
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) { pinch = null; gesture = null; }
      return;
    }
  }
  if (!gesture || e.pointerId !== gesture.pointerId) return;
  const g = gesture;
  const p = toDoc(e.clientX, e.clientY);
  switch (g.type) {
    case 'brush':
    case 'eraser': {
      applyStrokeBuffer(g);
      gesture = null;
      renderAll(); renderNow();
      commitHistory();
      break;
    }
    case 'shape': break;
    case 'line':
    case 'rect':
    case 'ellipse': {
      const layer = activeLayer();
      state.transient = null;
      gesture = null;
      if (layer && g.moved) {
        const ctx = ctxOf(layer);
        ctx.save();
        ctx.globalAlpha = state.brush.opacity;
        const clipped = selectionClip(ctx);
        drawShape(ctx, g.type, g.start, p, state.fg, state.brush.size, state.shape.mode, e.shiftKey);
        if (clipped) ctx.restore();
        ctx.restore();
        renderAll(); renderNow();
        commitHistory();
      } else {
        renderAll(); renderNow();
      }
      break;
    }
    case 'gradient': {
      const layer = activeLayer();
      state.transient = null;
      gesture = null;
      if (layer && g.moved && Math.hypot(p.x - g.start.x, p.y - g.start.y) > 0.5) {
        const ctx = ctxOf(layer);
        ctx.save();
        ctx.globalAlpha = state.brush.opacity;
        const clipped = selectionClip(ctx);
        drawGradient(ctx, g.start, p, state.fg, state.bg);
        if (clipped) ctx.restore();
        ctx.restore();
        renderAll(); renderNow();
        commitHistory();
      } else {
        renderAll(); renderNow();
      }
      break;
    }
    case 'marquee': {
      gesture = null;
      if (!g.moved || !state.selection || state.selection.w < 2 || state.selection.h < 2) {
        state.selection = null;
      }
      renderAll(); renderNow();
      break;
    }
    case 'crop': {
      gesture = null;
      if (!state.crop || state.crop.w < 2 || state.crop.h < 2) {
        state.crop = null;
        showCropBar(false);
      } else {
        showCropBar(true);
      }
      renderAll(); renderNow();
      break;
    }
    case 'move': {
      gesture = null;
      if (g.moved) {
        renderAll(); renderNow();
        commitHistory();
      } else {
        renderAll(); renderNow();
      }
      break;
    }
    case 'pan': {
      gesture = null;
      updateCursor();
      break;
    }
    case 'eyedropper': {
      gesture = null;
      break;
    }
    default:
      gesture = null;
      break;
  }
}

function onPointerCancel(e) {
  if (e.pointerType === 'touch') pointers.delete(e.pointerId);
  if (pinch) { pinch = null; gesture = null; return; }
  if (gesture && gesture.pointerId === e.pointerId) {
    cancelGesture();
  }
}

/* -------------------------------------------------------------- export/pdf --- */

let exportFormat = 'png';
function openExportDialog() {
  els.exportName.value = 'surface';
  els.exportFormat.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.format === exportFormat));
  els.qualityField.hidden = exportFormat === 'png';
  els.modalExportOpen = true;
  els['modal-export'].hidden = false;
}
function closeExportDialog() { els['modal-export'].hidden = true; }
function doExport() {
  const fmt = exportFormat;
  const name = (els.exportName.value.trim() || 'surface').replace(/[\\/:*?"<>|]+/g, '_') || 'surface';
  const quality = clamp(parseFloat(els.exportQuality.value) || 92, 10, 100) / 100;
  const c = flattenToCanvas(true);
  let mime = 'image/png';
  let ext = 'png';
  if (fmt === 'jpg') { mime = 'image/jpeg'; ext = 'jpg'; }
  else if (fmt === 'webp') { mime = 'image/webp'; ext = 'webp'; }
  const done = (blob) => {
    if (!blob) { toast('Export failed'); return; }
    downloadBlob(blob, `${name}.${ext}`);
    closeExportDialog();
    toast(`Exported ${name}.${ext}`);
  };
  if (fmt === 'png') c.toBlob(done, 'image/png');
  else c.toBlob(done, mime, quality);
}

/* ------------------------------------------------------------- UI helpers --- */

function openMenu() { els.menu.hidden = false; }
function closeMenu() { els.menu.hidden = true; }
function switchPanel(tab) {
  $$('.panel-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  $$('.panel-body').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + tab));
}
function closeModals() {
  $$('.modal').forEach((m) => { m.hidden = true; });
}
function uiConfirm(title, message) {
  return new Promise((resolve) => {
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<div class="dialog" role="dialog" aria-modal="true">
      <h2></h2><div class="note"></div>
      <div class="dialog-actions">
        <button class="btn" data-act="cancel" type="button">Cancel</button>
        <button class="btn signal" data-act="ok" type="button">Continue</button>
      </div></div>`;
    $('h2', modal).textContent = title;
    $('.note', modal).textContent = message;
    const cleanup = (val) => { modal.remove(); resolve(val); };
    modal.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-act]');
      if (b) cleanup(b.dataset.act === 'ok');
      else if (ev.target === modal) cleanup(false);
    });
    document.body.appendChild(modal);
    $('[data-act="ok"]', modal).focus();
  });
}

/* ------------------------------------------------------------------ banana --- */

const MOCK_EDIT = null;
function setBananaUI() {
  const health = state.health;
  const dot = els.bananaDot;
  if (bananaBusy) {
    dot.className = 'dot busy';
    els.bananaStatusText.textContent = 'Nano Banana working…';
    els.bananaRun.disabled = true;
    els.bananaRun.classList.add('busy');
    els.bananaRunText.textContent = 'Working…';
    return;
  }
  els.bananaRun.classList.remove('busy');
  els.bananaRunText.textContent = els.bananaAttach.checked ? 'Edit with Banana' : 'Generate with Banana';
  if (!health) {
    dot.className = 'dot';
    els.bananaStatusText.textContent = 'Checking bridge…';
    els.bananaRun.disabled = true;
    return;
  }
  if (health.ready) {
    dot.className = 'dot ok';
    els.bananaStatusText.textContent = health.label || (health.mode === 'mock' ? 'Mock bridge' : 'Gemini · Nano Banana');
    els.bananaRun.disabled = false;
  } else {
    dot.className = 'dot err';
    els.bananaStatusText.textContent = health.label || 'Bridge offline';
    els.bananaRun.disabled = true;
  }
}
function normalizeBridge(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  if (!s.endsWith('/')) s += '/';
  return s;
}
function bridgeUrl(path) {
  return (state.bridge || '') + path;
}
async function fetchBananaHealth(base) {
  const res = await fetch(base + 'api/health', { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  if (!data || !data.banana) throw new Error('not a Surface bridge');
  return data.banana;
}
async function checkBanana() {
  state.health = null;
  setBananaUI();
  const candidates = [];
  if (state.bridge) {
    candidates.push(state.bridge);
  } else {
    candidates.push('');
    const localPage = location.protocol === 'http:' || location.protocol === 'file:';
    const host = location.hostname;
    // Static launch (python -m http.server): if the relative API is absent,
    // try the default local server.py bridge on the same machine.
    if (localPage && (host === 'localhost' || host === '127.0.0.1' || host === '')) {
      candidates.push('http://127.0.0.1:8768/');
    }
  }
  let found = null;
  const errors = [];
  for (const base of candidates) {
    try {
      const h = await fetchBananaHealth(base);
      found = { base, h };
      break;
    } catch (err) {
      errors.push((base || 'same origin') + ' — ' + (err && err.message ? err.message : String(err)));
    }
  }
  if (found) {
    state.bridge = found.base;
    state.health = found.h;
    if (els.bananaBridge) els.bananaBridge.value = found.base;
  } else {
    state.health = {
      ready: false, mode: 'none', label: 'Bridge offline',
      detail: 'Start `python server.py` (or `run.bat`) for Gemini Nano Banana, or set the Bridge URL above. '
        + (errors.length ? '[' + errors.join('; ') + ']' : '')
    };
  }
  setBananaUI();
  if (state.health.detail && !state.health.ready) {
    els.bananaMsg.textContent = state.health.detail;
  } else if (state.health.ready && els.bananaMsg.textContent.startsWith('Start `python server.py`')) {
    els.bananaMsg.textContent = '';
  }
}

function isDocumentBlank() {
  if (state.layers.length !== 1) return false;
  const c = state.layers[0].canvas;
  const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < data.length; i += 4 * 37) {
    if (data[i] !== 0) return false;
  }
  return true;
}

async function runBanana() {
  if (bananaBusy) return;
  const prompt = els.bananaPrompt.value.trim();
  if (!prompt) { toast('Write a prompt for Banana'); els.bananaPrompt.focus(); return; }
  if (state.health && state.health.ready === false) {
    toast('Banana bridge is offline');
    return;
  }
  const attach = els.bananaAttach.checked;
  bananaBusy = true;
  state.busy = true;
  setBananaUI();
  els.bananaMsg.textContent = attach
    ? 'Sending the visible canvas to Gemini…'
    : 'Asking Gemini to generate an image…';
  try {
    let image = null;
    if (attach) {
      const c = flattenToCanvas(true);
      image = c.toDataURL('image/png');
    }
    const res = await fetch(bridgeUrl('api/banana'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, image })
    });
    let data = null;
    try { data = await res.json(); } catch (err) { data = null; }
    if (!res.ok || !data || !data.ok) {
      throw new Error((data && (data.error || data.detail)) || ('Banana bridge returned HTTP ' + res.status));
    }
    if (!data.image) throw new Error('Banana returned no image');
    const img = await loadImage(data.image);
    const blank = isDocumentBlank();
    if (!attach && blank) {
      const bg = state.bgColor || '#1b1f25';
      newDocument(img.naturalWidth || img.width, img.naturalHeight || img.height, bg, img, 'Banana', false);
      state.dirty = true;
      updateHistoryUI();
    } else {
      addLayerFromImage(img, 'Banana · ' + prompt.slice(0, 28), 'contain');
    }
    els.bananaMsg.textContent = attach
      ? `Edited · ${img.naturalWidth || img.width}×${img.naturalHeight || img.height} added as a new layer.`
      : `Generated · ${img.naturalWidth || img.width}×${img.naturalHeight || img.height}.`;
    toast('Banana · result ready');
  } catch (err) {
    els.bananaMsg.textContent = 'Error: ' + (err && err.message ? err.message : String(err));
    toast('Banana failed — see the Banana panel');
  } finally {
    bananaBusy = false;
    state.busy = false;
    setBananaUI();
    renderAll(); renderNow();
  }
}

/* ----------------------------------------------------------------- events --- */

function setupEvents() {
  $$('.tool-btn').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

  // header / menu
  els.btnMenu.addEventListener('click', (ev) => { ev.stopPropagation(); els.menu.hidden ? openMenu() : closeMenu(); });
  document.addEventListener('click', (ev) => {
    if (!els.menu.hidden && !ev.target.closest('#menu') && !ev.target.closest('#btnMenu')) closeMenu();
  });
  els.menu.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-action]');
    if (!b) return;
    closeMenu();
    const action = b.dataset.action;
    if (action === 'new') openNewDialog();
    else if (action === 'open') els.fileOpen.click();
    else if (action === 'addImage') els.fileLayer.click();
    else if (action === 'openProject') els.fileProject.click();
    else if (action === 'export') openExportDialog();
    else if (action === 'saveProject') saveProject();
    else if (action === 'flatten') flattenImage();
    else if (action === 'deselect') deselect();
    else if (action === 'help') openHelp();
  });
  els.btnUndo.addEventListener('click', undo);
  els.btnRedo.addEventListener('click', redo);
  els.btnOpen.addEventListener('click', () => els.fileOpen.click());
  els.btnSave.addEventListener('click', openExportDialog);
  els.btnHelp.addEventListener('click', openHelp);
  els.btnPanels.addEventListener('click', () => {
    if (window.matchMedia('(max-width: 860px)').matches) els.panels.classList.toggle('open');
    else els.panels.classList.toggle('desktop-hidden');
  });

  // options
  const onCanvasColorInput = (ev) => { setCanvasColor(ev.target.value, false); };
  const onCanvasColorChange = (ev) => { setCanvasColor(ev.target.value, true); };
  els.canvasColor.addEventListener('input', onCanvasColorInput);
  els.canvasColor.addEventListener('change', onCanvasColorChange);
  els.canvasColorTop.addEventListener('input', onCanvasColorInput);
  els.canvasColorTop.addEventListener('change', onCanvasColorChange);
  els.canvasSwatches.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-color]');
    if (b) setCanvasColor(b.dataset.color, true);
  });
  els.fgColor.addEventListener('input', (ev) => { state.fg = ev.target.value; });
  els.bgColor.addEventListener('input', (ev) => { state.bg = ev.target.value; });
  els.swapColors.addEventListener('click', () => {
    const t = state.fg; state.fg = state.bg; state.bg = t;
    els.fgColor.value = state.fg; els.bgColor.value = state.bg;
  });
  els.brushSize.addEventListener('input', (ev) => {
    state.brush.size = clamp(parseFloat(ev.target.value) || 1, 1, 200);
    els.brushSizeVal.textContent = String(Math.round(state.brush.size));
    scheduleOverlay();
  });
  els.brushOpacity.addEventListener('input', (ev) => {
    state.brush.opacity = clamp((parseFloat(ev.target.value) || 1) / 100, 0.01, 1);
    els.brushOpacityVal.textContent = Math.round(state.brush.opacity * 100) + '%';
  });
  els.brushHardness.addEventListener('input', (ev) => {
    state.brush.hardness = clamp((parseFloat(ev.target.value) || 0) / 100, 0, 1);
    els.brushHardnessVal.textContent = Math.round(state.brush.hardness * 100) + '%';
  });
  els.bucketTol.addEventListener('input', (ev) => {
    state.bucket.tolerance = clamp(parseFloat(ev.target.value) || 0, 0, 100);
    els.bucketTolVal.textContent = String(Math.round(state.bucket.tolerance));
  });
  els.shapeMode.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-shape]');
    if (!b) return;
    state.shape.mode = b.dataset.shape;
    $$('#shapeMode button').forEach((x) => x.classList.toggle('on', x === b));
  });
  els.btnDeselect.addEventListener('click', deselect);

  // panels
  $$('.panel-tabs button').forEach((b) => b.addEventListener('click', () => switchPanel(b.dataset.tab)));

  // layers
  els.btnAddLayer.addEventListener('click', addLayer);
  els.btnDupLayer.addEventListener('click', duplicateLayer);
  els.btnDelLayer.addEventListener('click', deleteLayer);
  els.btnLayerUp.addEventListener('click', () => moveLayer(1));
  els.btnLayerDown.addEventListener('click', () => moveLayer(-1));
  els.btnMergeDown.addEventListener('click', mergeDown);
  els.layerOpacity.addEventListener('input', (ev) => {
    const l = activeLayer();
    if (!l) return;
    l.opacity = clamp((parseFloat(ev.target.value) || 0) / 100, 0, 1);
    els.layerOpacityVal.textContent = Math.round(l.opacity * 100) + '%';
    const row = els.layerList.querySelector(`.layer-row[data-id="${l.id}"] .layer-meta`);
    if (row) row.textContent = `${Math.round(l.opacity * 100)}% · ${blendLabel(l.blend)}`;
    renderAll();
  });
  els.layerOpacity.addEventListener('change', () => { commitHistory(); });
  els.layerBlend.addEventListener('change', (ev) => {
    const l = activeLayer();
    if (!l) return;
    l.blend = ev.target.value;
    renderAll(); renderNow();
    commitHistory();
  });

  // adjustments
  [els.adjBrightness, els.adjContrast, els.adjSaturation, els.adjHue, els.adjBlur].forEach((el) => {
    el.addEventListener('input', onAdjustInput);
  });
  els.adjReset.addEventListener('click', () => { state.adjustments = defaultAdj(); updateAdjustUI(); renderAll(); });
  els.adjApply.addEventListener('click', applyAdjustments);
  els.adjInvert.addEventListener('click', () => quickFilter('invert(1)', 'Inverted'));
  els.adjGray.addEventListener('click', () => quickFilter('grayscale(1)', 'Grayscale'));
  els.imgFlipH.addEventListener('click', () => flipImage('h'));
  els.imgFlipV.addEventListener('click', () => flipImage('v'));
  els.imgRot90.addEventListener('click', rotateImage);

  // banana
  els.bananaAttach.addEventListener('change', setBananaUI);
  els.bananaRun.addEventListener('click', runBanana);
  if (els.bananaBridge) {
    els.bananaBridge.addEventListener('change', () => {
      const v = normalizeBridge(els.bananaBridge.value);
      state.bridge = v;
      els.bananaBridge.value = v;
      try {
        if (v) localStorage.setItem('surface.bridge', v);
        else localStorage.removeItem('surface.bridge');
      } catch (err) { /* storage unavailable in file:// */ }
      els.bananaMsg.textContent = '';
      checkBanana();
    });
    els.bananaBridge.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); els.bananaBridge.blur(); }
    });
  }
  els.bananaPrompt.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); runBanana(); }
  });

  // modals
  els.newCancel.addEventListener('click', () => { els['modal-new'].hidden = true; });
  els.newCreate.addEventListener('click', () => {
    const w = clamp(parseInt(els.newW.value, 10) || 1280, 16, 8192);
    const h = clamp(parseInt(els.newH.value, 10) || 800, 16, 8192);
    const color = /^#[0-9a-f]{6}$/i.test(els.newColor.value) ? els.newColor.value : '#1b1f25';
    els['modal-new'].hidden = true;
    newDocument(w, h, color, null, 'Layer 1', true);
    setTool(state.tool);
    toast(`New canvas · ${w}×${h}`);
  });
  els.exportCancel.addEventListener('click', closeExportDialog);
  els.exportDo.addEventListener('click', doExport);
  els.exportFormat.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-format]');
    if (!b) return;
    exportFormat = b.dataset.format;
    $$('#exportFormat button').forEach((x) => x.classList.toggle('on', x === b));
    els.qualityField.hidden = exportFormat === 'png';
  });
  els.exportQuality.addEventListener('input', () => { els.exportQualityVal.textContent = els.exportQuality.value; });
  els.helpClose.addEventListener('click', () => { els['modal-help'].hidden = true; });
  $$('.modal').forEach((m) => m.addEventListener('click', (ev) => { if (ev.target === m) m.hidden = true; }));

  // files
  els.fileOpen.addEventListener('change', async () => {
    const f = els.fileOpen.files && els.fileOpen.files[0];
    els.fileOpen.value = '';
    await openImageFile(f);
  });
  els.fileLayer.addEventListener('change', async () => {
    const f = els.fileLayer.files && els.fileLayer.files[0];
    els.fileLayer.value = '';
    await addImageLayerFile(f);
  });
  els.fileProject.addEventListener('change', async () => {
    const f = els.fileProject.files && els.fileProject.files[0];
    els.fileProject.value = '';
    await openProjectFile(f);
  });

  // stage pointer / wheel
  els.stage.addEventListener('pointerdown', onPointerDown);
  els.stage.addEventListener('pointermove', onPointerMove);
  els.stage.addEventListener('pointerup', onPointerUp);
  els.stage.addEventListener('pointercancel', onPointerCancel);
  els.stage.addEventListener('pointerleave', () => { if (!gesture) { hover = null; updatePos(null); scheduleOverlay(); } });
  els.stage.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const factor = Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015));
    zoomAt(ev.clientX, ev.clientY, factor);
  }, { passive: false });
  els.stage.addEventListener('contextmenu', (ev) => ev.preventDefault());
  els.stage.addEventListener('dragover', (ev) => { ev.preventDefault(); });
  els.stage.addEventListener('drop', async (ev) => {
    ev.preventDefault();
    const files = ev.dataTransfer && ev.dataTransfer.files;
    if (!files || !files.length) return;
    const f = files[0];
    if (f.type.startsWith('image/')) await openImageFile(f);
    else if (/\.json$/i.test(f.name)) await openProjectFile(f);
  });

  // zoom / status
  els.zoomIn.addEventListener('click', () => {
    const r = els.stage.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.25);
  });
  els.zoomOut.addEventListener('click', () => {
    const r = els.stage.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1 / 1.25);
  });
  els.zoomFit.addEventListener('click', fitView);

  // text bar
  els.textApply.addEventListener('click', applyText);
  els.textCancel.addEventListener('click', hideTextBar);
  els.textInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); applyText(); }
    if (ev.key === 'Escape') { ev.preventDefault(); hideTextBar(); }
  });

  // crop
  els.cropApply.addEventListener('click', applyCrop);
  els.cropCancel.addEventListener('click', cancelCrop);

  // keyboard
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('paste', onPaste);

  // resize
  if (window.ResizeObserver) {
    new ResizeObserver(() => { if (state.fitMode) fitView(); }).observe(els.stage);
  }

  // closing dialogs on Escape handled in onKeyDown
}

function openNewDialog() {
  els.newW.value = state.w;
  els.newH.value = state.h;
  els.newColor.value = state.bgColor;
  els['modal-new'].hidden = false;
  setTimeout(() => els.newW.focus(), 0);
}
function openHelp() { els['modal-help'].hidden = false; }

function onKeyDown(ev) {
  const tag = (ev.target && ev.target.tagName) || '';
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target && ev.target.isContentEditable);
  if (ev.key === 'Escape') {
    if (!els.menu.hidden) { closeMenu(); return; }
    if ($$('.modal:not([hidden])').length) { closeModals(); return; }
    if (els.textBar.classList.contains('show')) { hideTextBar(); return; }
    if (state.crop) { cancelCrop(); return; }
    if (typing) { ev.target.blur(); return; }
    if (state.selection) { deselect(); return; }
  }
  if (typing) {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && els.textBar.classList.contains('show')) {
      ev.preventDefault(); applyText();
    }
    return;
  }
  if (ev.code === 'Space') { ev.preventDefault(); spaceDown = true; els.stage.style.cursor = 'grab'; return; }

  const mod = ev.ctrlKey || ev.metaKey;
  if (mod) {
    const k = ev.key.toLowerCase();
    if (k === 'z') {
      ev.preventDefault();
      if (ev.shiftKey) redo(); else undo();
      return;
    }
    if (k === 'y') { ev.preventDefault(); redo(); return; }
    if (k === 'a') { ev.preventDefault(); selectAll(); return; }
    if (k === 'd') { ev.preventDefault(); deselect(); return; }
    if (k === 'c') { ev.preventDefault(); copySelection(); return; }
    if (k === 'x') { ev.preventDefault(); cutSelection(); return; }
    if (k === 'n') { ev.preventDefault(); openNewDialog(); return; }
    if (k === 'o') { ev.preventDefault(); if (ev.shiftKey) els.fileLayer.click(); else els.fileOpen.click(); return; }
    if (k === 's') { ev.preventDefault(); openExportDialog(); return; }
  }
  if (ev.key === 'Enter' && state.tool === 'crop' && state.crop) { ev.preventDefault(); applyCrop(); return; }
  if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); clearSelectionPixels(); return; }
  if (ev.key === '[') {
    state.brush.size = clamp(state.brush.size - (state.brush.size > 10 ? 5 : 1), 1, 200);
    els.brushSize.value = state.brush.size;
    els.brushSizeVal.textContent = String(Math.round(state.brush.size));
    scheduleOverlay();
    return;
  }
  if (ev.key === ']') {
    state.brush.size = clamp(state.brush.size + (state.brush.size >= 10 ? 5 : 1), 1, 200);
    els.brushSize.value = state.brush.size;
    els.brushSizeVal.textContent = String(Math.round(state.brush.size));
    scheduleOverlay();
    return;
  }
  if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown' || ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
    const layer = activeLayer();
    if (!layer) return;
    ev.preventDefault();
    const d = ev.shiftKey ? 10 : 1;
    const dx = ev.key === 'ArrowLeft' ? -d : ev.key === 'ArrowRight' ? d : 0;
    const dy = ev.key === 'ArrowUp' ? -d : ev.key === 'ArrowDown' ? d : 0;
    const base = cloneCanvas(layer.canvas);
    const ctx = ctxOf(layer);
    ctx.clearRect(0, 0, state.w, state.h);
    ctx.drawImage(base, dx, dy);
    if (state.selection) state.selection = { ...state.selection, x: state.selection.x + dx, y: state.selection.y + dy };
    renderAll(); renderNow();
    commitHistory();
    return;
  }
  const key = ev.key.toLowerCase();
  if (TOOL_KEYS[key]) { setTool(TOOL_KEYS[key]); ev.preventDefault(); return; }
}

function onKeyUp(ev) {
  if (ev.code === 'Space') {
    spaceDown = false;
    if (!gesture) updateCursor();
  }
}

function onPaste(ev) {
  const tag = (ev.target && ev.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  const dt = ev.clipboardData;
  if (!dt) return;
  const files = [];
  if (dt.files && dt.files.length) {
    for (const f of dt.files) {
      if (f && f.type && f.type.startsWith('image/')) files.push(f);
    }
  }
  if (!files.length && dt.items && dt.items.length) {
    for (const item of dt.items) {
      if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (files.length) {
    ev.preventDefault();
    pasteImageFiles(files);
    return;
  }
  // No OS image in the clipboard: paste an in-app copied selection, if any.
  if (clipboard) {
    ev.preventDefault();
    pasteClipboard();
  }
}

/* -------------------------------------------------------------------- boot --- */

function boot() {
  cacheEls();
  setupEvents();
  els.fgColor.value = state.fg;
  els.bgColor.value = state.bg;
  els.brushSize.value = state.brush.size;
  els.brushOpacity.value = Math.round(state.brush.opacity * 100);
  els.brushHardness.value = Math.round(state.brush.hardness * 100);
  els.bucketTol.value = state.bucket.tolerance;
  newDocument(1280, 800, '#1b1f25', null, 'Layer 1', true);
  setTool('brush');
  try {
    const q = new URLSearchParams(location.search);
    const qb = q.get('bridge');
    if (qb) state.bridge = normalizeBridge(qb);
    else {
      const saved = localStorage.getItem('surface.bridge');
      if (saved) state.bridge = normalizeBridge(saved);
    }
    if (els.bananaBridge && state.bridge) els.bananaBridge.value = state.bridge;
  } catch (err) { /* ignore */ }
  setBananaUI();
  checkBanana();

  // Optional ?image=<url> to open an image directly (used by hosts such as AF HUB).
  try {
    const q = new URLSearchParams(location.search);
    const imageUrl = q.get('image');
    if (imageUrl) {
      openImageFromSrc(imageUrl, q.get('name') || 'Image').catch(() => {});
    }
  } catch (err) { /* ignore */ }

  window.Surface = {
    version: VERSION,
    state,
    setTool,
    newDocument,
    openImageFile,
    openImageFromSrc,
    addImageLayerFile,
    addLayerFromImage,
    addPastedImageLayer,
    pasteImageFiles,
    setCanvasColor,
    flattenToCanvas,
    undo,
    redo,
    commitHistory,
    renderAll,
    renderNow,
    runBanana,
    fitView,
    applyCrop,
    applyText,
    bucketFill,
    copySelection,
    pasteClipboard
  };
  window.__surfaceReady = true;
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
