'use strict';

/* Surface — image editor plugin for Kubik.
   No build step, no dependencies. Layers are offscreen canvases; the document
   keeps its background colour behind them and history is snapshot based. */

const VERSION = '0.1.0';
const TOOL_NAMES = {
  brush: 'Brush', eraser: 'Eraser', bucket: 'Bucket', gradient: 'Gradient',
  line: 'Line', rect: 'Rect', ellipse: 'Ellipse', text: 'Text',
  move: 'Move', marquee: 'Marquee', eyedropper: 'Pick', crop: 'Crop',
  hand: 'Pan', zoom: 'Zoom', marks: 'Marks'
};
const TOOL_GROUPS = {
  brush: 'paint', eraser: 'paint', bucket: 'paint', gradient: 'paint',
  line: 'paint', rect: 'paint', ellipse: 'paint', text: 'edit',
  move: 'select', marquee: 'select', eyedropper: 'select', hand: 'select', zoom: 'select',
  crop: 'transform', marks: 'edit'
};
const TOOL_KEYS = {
  b: 'brush', e: 'eraser', g: 'bucket', d: 'gradient', l: 'line',
  u: 'rect', o: 'ellipse', t: 'text', v: 'move', m: 'marquee',
  i: 'eyedropper', c: 'crop', h: 'hand', z: 'zoom', k: 'marks'
};
const MARKS_PALETTE = [
  '#39ff14', '#00e5ff', '#ff4dd8', '#ffe14d', '#ff5a2a',
  '#ff2e2e', '#4d7cff', '#ffffff', '#b06cff', '#a0ffc8'
];
const MARKS_SKIP_KIND = 'skip';
const MARKS_SKIP_COLOR = '#000000';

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
  brush: { size: 28, hardness: 0.8, opacity: 1, pressureEnabled: true },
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
  bridge: '',
  imageName: '',
  imagePath: '',
  marks: { version: 1, image: '', width: 1280, height: 800, groups: [] },
  marksVisible: true,
  marksColor: MARKS_PALETTE[0],
  marksKind: '',
  activeGroupId: null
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
let markListeners = [];
let markSelected = null;
let hoverMark = null;
let markGroupSeq = 0;
let loupeLast = null;
const els = {};

function cacheEls() {
  const ids = [
    'app', 'topbar', 'btnMenu', 'menu', 'ver', 'toolSlab', 'docRead', 'btnUndo', 'btnRedo',
    'btnOpen', 'btnSave', 'btnPanels', 'btnHelp', 'tools', 'center', 'options', 'stage',
    'doc', 'view', 'preview', 'emptyHint', 'cropBar', 'cropDims', 'cropApply', 'cropCancel',
    'textBar', 'textInput', 'textSize', 'textFont', 'textApply', 'textCancel', 'toast',
    'statusbar', 'statSize', 'statLayer', 'statPos', 'statPressure', 'zoomOut', 'zoomIn', 'zoomLabel', 'zoomFit',
    'panels', 'panel-layers', 'panel-adjust', 'panel-banana', 'layerList',
    'btnAddLayer', 'btnPasteImage', 'btnDupLayer', 'btnDelLayer', 'btnLayerUp', 'btnLayerDown', 'btnMergeDown',
    'layerOpacity', 'layerOpacityVal', 'layerBlend', 'canvasColor', 'canvasColorTop',
    'canvasSwatches', 'fgColor', 'bgColor', 'swapColors', 'brushSize', 'brushSizeVal',
    'brushOpacity', 'brushOpacityVal', 'brushHardness', 'brushHardnessVal', 'brushPressure', 'bucketTol',
    'bucketTolVal', 'shapeMode', 'selInfo', 'btnDeselect', 'adjBrightness', 'adjContrast',
    'adjSaturation', 'adjHue', 'adjBlur', 'adjBrightnessVal', 'adjContrastVal',
    'adjSaturationVal', 'adjHueVal', 'adjBlurVal', 'adjReset', 'adjApply', 'adjInvert',
    'adjGray', 'imgFlipH', 'imgFlipV', 'imgRot90', 'bananaDot', 'bananaStatusText',
    'bananaPrompt', 'bananaAttach', 'bananaRun', 'bananaRunText', 'bananaMsg', 'bananaBridge',
    'modal-new', 'newW', 'newH', 'newColor', 'newCancel', 'newCreate',
    'modal-export', 'exportName', 'exportFormat', 'qualityField', 'exportQuality',
    'exportQualityVal', 'exportCancel', 'exportDo', 'modal-help', 'helpClose',
    'fileOpen', 'fileLayer', 'fileProject',
    'markColorChip', 'marksCount', 'marksVisibleBtn', 'marksSplitBtn', 'marksSplitBtn2',
    'marksShowToggle', 'marksClearAll', 'marksExportBtn', 'marksImportBtn', 'marksSidecarBtn',
    'markPalette', 'markGroupList', 'markGroupEmpty', 'markActiveControls', 'markLabelInput',
    'markClearGroup', 'markDeleteGroup', 'markActiveInfo', 'fileMarks', 'loupe',
    'modal-split', 'splitPlan', 'splitStylePrompt', 'splitExtraPrompt', 'splitForce',
    'splitMsg', 'splitCancel', 'splitRefresh', 'splitGenerate', 'splitMinimize',
    'splitApply', 'splitMini', 'splitMiniText', 'splitMiniRestore', 'splitMiniApply',
    'partEditBar', 'partEditText', 'partEditSave', 'partEditBack',
    'exportMarksRow', 'exportMarks', 'exportMarksName'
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
    refreshLoupe();
  });
}
function renderNow() {
  renderDoc();
  drawOverlay();
  updateSelectionUI();
  refreshLoupe();
}
function scheduleOverlay() {
  if (overlayScheduled) return;
  overlayScheduled = true;
  requestAnimationFrame(() => {
    overlayScheduled = false;
    drawOverlay();
    refreshLoupe();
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

  if (state.marksVisible) drawMarksOverlay(p, z);
  if (state.tool === 'marks' && hover && !gesture) drawMarkCrosshair(p, z, hover);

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

function drawMarksOverlay(p, z) {
  if (!state.marks || !Array.isArray(state.marks.groups)) return;
  const baseR = 6 / z;
  for (const g of state.marks.groups) {
    for (let i = 0; i < g.points.length; i++) {
      const pt = g.points[i];
      const px = pt[0] * state.w, py = pt[1] * state.h;
      const isSel = markSelected && markSelected.groupId === g.id && markSelected.index === i;
      const isHover = hoverMark && hoverMark.groupId === g.id && hoverMark.index === i;
      const r = isSel ? baseR * 1.35 : isHover ? baseR * 1.15 : baseR;
      if (g.kind === MARKS_SKIP_KIND) {
        drawSkipGlyph(p, px, py, r, z, isSel);
        continue;
      }
      p.save();
      p.beginPath();
      p.arc(px, py, r + 1.4 / z, 0, Math.PI * 2);
      p.fillStyle = 'rgba(11,13,16,.82)';
      p.fill();
      p.beginPath();
      p.arc(px, py, r, 0, Math.PI * 2);
      p.fillStyle = g.color;
      p.fill();
      p.lineWidth = 1 / z;
      p.strokeStyle = 'rgba(255,255,255,.9)';
      p.stroke();
      if (isSel) {
        p.beginPath();
        p.arc(px, py, r + 3.5 / z, 0, Math.PI * 2);
        p.lineWidth = 1.5 / z;
        p.strokeStyle = '#ffffff';
        p.stroke();
      }
      p.restore();
    }
  }
}

function drawSkipGlyph(p, px, py, r, z, isSel = false) {
  p.save();
  p.beginPath();
  p.arc(px, py, r + 1.4 / z, 0, Math.PI * 2);
  p.fillStyle = 'rgba(11,13,16,.85)';
  p.fill();
  p.beginPath();
  p.arc(px, py, r, 0, Math.PI * 2);
  p.lineWidth = 1.5 / z;
  p.strokeStyle = '#ffffff';
  p.stroke();
  const d = r * 0.55;
  p.beginPath();
  p.moveTo(px - d, py - d);
  p.lineTo(px + d, py + d);
  p.moveTo(px + d, py - d);
  p.lineTo(px - d, py + d);
  p.lineWidth = 1.5 / z;
  p.strokeStyle = '#ffffff';
  p.stroke();
  if (isSel) {
    p.beginPath();
    p.arc(px, py, r + 3.5 / z, 0, Math.PI * 2);
    p.lineWidth = 1.5 / z;
    p.strokeStyle = '#ffffff';
    p.stroke();
  }
  p.restore();
}

function drawMarkCrosshair(p, z, pos) {
  p.save();
  p.lineWidth = 1 / z;
  p.strokeStyle = 'rgba(255,255,255,.5)';
  p.beginPath();
  p.moveTo(0, pos.y);
  p.lineTo(state.w, pos.y);
  p.moveTo(pos.x, 0);
  p.lineTo(pos.x, state.h);
  p.stroke();
  const r = 6 / z;
  if (state.marksKind === MARKS_SKIP_KIND) {
    drawSkipGlyph(p, pos.x, pos.y, r, z, false);
    p.restore();
    return;
  }
  p.beginPath();
  p.arc(pos.x, pos.y, r + 1.4 / z, 0, Math.PI * 2);
  p.fillStyle = 'rgba(11,13,16,.55)';
  p.fill();
  p.beginPath();
  p.arc(pos.x, pos.y, r, 0, Math.PI * 2);
  p.lineWidth = 1.5 / z;
  p.strokeStyle = state.marksColor || '#ffffff';
  p.stroke();
  p.restore();
}

/* ----------------------------------------------------------------- history --- */

function captureState() {
  return {
    w: state.w, h: state.h, bgColor: state.bgColor, active: state.active,
    adjustments: { ...state.adjustments },
    marks: cloneMarksData(state.marks),
    layers: state.layers.map((l) => ({
      id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
      blend: l.blend, canvas: cloneCanvas(l.canvas)
    }))
  };
}
function snapBytes(snap) {
  if (snap.marksOnly) return 0;
  if (!Array.isArray(snap.layers)) return 0;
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
  while ((h.stack.length > 80 || total > 190 * 1024 * 1024) && h.stack.length > 1) {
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
function commitMarksHistory() {
  if (!state.marks) return;
  const h = state.history;
  if (!h || !Array.isArray(h.stack)) return;
  const snap = { marksOnly: true, marks: cloneMarksData(state.marks) };
  h.stack = h.stack.slice(0, h.index + 1);
  h.stack.push(snap);
  h.index = h.stack.length - 1;
  let total = h.stack.reduce((a, s) => a + snapBytes(s), 0);
  while ((h.stack.length > 100 || total > 190 * 1024 * 1024) && h.stack.length > 1) {
    const removed = h.stack.shift();
    total -= snapBytes(removed);
    h.index--;
  }
  h.bytes = total;
  state.dirty = true;
  updateHistoryUI();
}
function restoreSnapshot(snap) {
  if (snap.marksOnly) {
    const before = JSON.stringify(state.marks);
    state.marks = cloneMarksData(snap.marks);
    normalizeMarksSelection();
    updateMarksUI();
    renderAll(); renderNow();
    if (JSON.stringify(state.marks) !== before) emitMarksChange();
    return;
  }
  const marksBefore = JSON.stringify(state.marks);
  state.w = snap.w;
  state.h = snap.h;
  state.bgColor = snap.bgColor;
  state.active = clamp(snap.active, 0, Math.max(0, snap.layers.length - 1));
  state.adjustments = { ...snap.adjustments };
  state.layers = snap.layers.map((l) => ({
    id: l.id, name: l.name, visible: l.visible, opacity: l.opacity,
    blend: l.blend, canvas: cloneCanvas(l.canvas)
  }));
  if (snap.marks) state.marks = cloneMarksData(snap.marks);
  normalizeMarksSelection();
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
  updateMarksUI();
  if (JSON.stringify(state.marks) !== marksBefore) emitMarksChange();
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

/* ------------------------------------------------------------------- marks --- */

function round4(v) { return Math.round(Number(v) * 10000) / 10000; }

function emptyMarksDoc(image = '', width = state.w, height = state.h) {
  return { version: 1, image: image || '', width: Math.round(width || state.w), height: Math.round(height || state.h), groups: [] };
}

function markImageRef() {
  const p = String(state.imagePath || '');
  if (p && !p.startsWith('data:') && !p.startsWith('blob:')) return p;
  return String(state.imageName || '');
}

function cloneMarksData(m) {
  if (!m) return emptyMarksDoc();
  return {
    version: 1,
    image: String(m.image || ''),
    width: Math.round(Number(m.width) || state.w),
    height: Math.round(Number(m.height) || state.h),
    groups: (m.groups || []).map((g) => ({
      id: String(g.id || ''),
      color: String(g.color || MARKS_PALETTE[0]),
      ...(g.kind === MARKS_SKIP_KIND ? { kind: MARKS_SKIP_KIND } : {}),
      label: String(g.label == null ? '' : g.label),
      points: (g.points || []).map((p) => [Number(p[0]), Number(p[1])])
    }))
  };
}

function normalizeMarksColor(color, index = 0) {
  let s = String(color || '').trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) s = '#' + s.slice(1).split('').map((c) => c + c).join('');
  if (!/^#[0-9a-f]{6}$/.test(s)) return MARKS_PALETTE[index % MARKS_PALETTE.length];
  return s;
}

function normalizeMarksInput(marks) {
  if (typeof marks === 'string') {
    try { marks = JSON.parse(marks); } catch (err) { throw new Error('marks must be a JSON object'); }
  }
  if (!marks || typeof marks !== 'object') return emptyMarksDoc(markImageRef(), state.w, state.h);
  const groups = [];
  const seen = new Set();
  let idx = 0;
  const rawGroups = Array.isArray(marks.groups) ? marks.groups : [];
  for (const raw of rawGroups) {
    if (!raw || typeof raw !== 'object') continue;
    idx++;
    let gid = String(raw.id || '').trim() || ('g' + idx);
    while (seen.has(gid)) gid += '_';
    const kind = raw.kind === MARKS_SKIP_KIND ? MARKS_SKIP_KIND : '';
    const color = kind === MARKS_SKIP_KIND ? MARKS_SKIP_COLOR : normalizeMarksColor(raw.color, idx - 1);
    const label = raw.label == null ? '' : String(raw.label);
    const points = [];
    for (const pt of (Array.isArray(raw.points) ? raw.points : [])) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const x = Number(pt[0]), y = Number(pt[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      points.push([round4(clamp(x, 0, 1)), round4(clamp(y, 0, 1))]);
    }
    if (!points.length) continue;
    seen.add(gid);
    const group = { id: gid, color, label, points };
    if (kind) group.kind = kind;
    groups.push(group);
  }
  const width = Number(marks.width) > 0 ? Math.round(Number(marks.width)) : state.w;
  const height = Number(marks.height) > 0 ? Math.round(Number(marks.height)) : state.h;
  return {
    version: 1,
    image: marks.image ? String(marks.image) : markImageRef(),
    width, height, groups
  };
}

function getMarks() {
  if (!state.marks || !Array.isArray(state.marks.groups)) return null;
  const groups = state.marks.groups
    .filter((g) => g && Array.isArray(g.points) && g.points.length)
    .map((g) => ({
      id: String(g.id),
      color: normalizeMarksColor(g.color),
      ...(g.kind === MARKS_SKIP_KIND ? { kind: MARKS_SKIP_KIND } : {}),
      label: String(g.label == null ? '' : g.label),
      points: g.points.map((p) => [round4(clamp(Number(p[0]), 0, 1)), round4(clamp(Number(p[1]), 0, 1))])
    }));
  if (!groups.length) return null;
  return {
    version: 1,
    image: String(state.marks.image || markImageRef()),
    width: Math.round(Number(state.marks.width) || state.w),
    height: Math.round(Number(state.marks.height) || state.h),
    groups
  };
}

function resetMarksForDocument(imageName = '', imagePath = '') {
  state.marks = emptyMarksDoc(markImageRef() || imagePath || imageName, state.w, state.h);
  state.activeGroupId = null;
  state.marksColor = MARKS_PALETTE[0];
  state.marksKind = '';
  markSelected = null;
  hoverMark = null;
  markGroupSeq = 0;
  state.marksVisible = true;
  hideLoupe();
}

function normalizeMarksSelection() {
  if (!state.marks || !Array.isArray(state.marks.groups)) state.marks = emptyMarksDoc(markImageRef(), state.w, state.h);
  state.marks.groups = state.marks.groups.filter((g) => g && Array.isArray(g.points) && g.points.length);
  if (!state.marks.groups.some((g) => g.id === state.activeGroupId)) {
    state.activeGroupId = state.marks.groups.length ? state.marks.groups[0].id : null;
  }
  const active = findMarkGroup(state.activeGroupId);
  if (active) { state.marksColor = active.color; state.marksKind = active.kind === MARKS_SKIP_KIND ? MARKS_SKIP_KIND : ''; }
  else if (!state.marksColor) { state.marksColor = MARKS_PALETTE[0]; state.marksKind = ''; }
  if (markSelected) {
    const g = findMarkGroup(markSelected.groupId);
    if (!g || markSelected.index < 0 || markSelected.index >= g.points.length) markSelected = null;
  }
  if (hoverMark) {
    const g = findMarkGroup(hoverMark.groupId);
    if (!g || hoverMark.index < 0 || hoverMark.index >= g.points.length) hoverMark = null;
  }
}

function effectiveMarkLabel(g) {
  const label = String((g && g.label) || '').trim();
  if (label) return label;
  if (g && g.kind === MARKS_SKIP_KIND) return 'skip';
  return String((g && g.color) || '') || String((g && g.id) || '') || 'part';
}

function findMarkGroup(id) {
  if (!id || !state.marks) return null;
  return state.marks.groups.find((g) => g.id === id) || null;
}
function activeMarkGroup() { return findMarkGroup(state.activeGroupId); }

function currentImageStem() {
  const src = state.imagePath || state.imageName || '';
  let base = String(src).split(/[\\/]/).pop() || '';
  base = base.replace(/\.[^.]+$/, '');
  return base || 'surface';
}
function marksSidecarFilename() { return currentImageStem() + '.marks.json'; }

function emitMarksChange() {
  const marks = getMarks();
  for (const cb of markListeners.slice()) {
    try { cb(marks); } catch (err) { /* listener errors must not break editor */ }
  }
  try {
    window.dispatchEvent(new CustomEvent('surface:marks-change', { detail: marks }));
  } catch (err) { /* ignore */ }
}

function onMarksChange(cb) {
  if (typeof cb !== 'function') return () => {};
  markListeners.push(cb);
  return () => { markListeners = markListeners.filter((f) => f !== cb); };
}

function applyMarksData(doc, opts = {}) {
  state.marks = cloneMarksData(doc);
  normalizeMarksSelection();
  updateMarksUI();
  renderAll(); renderNow();
  if (opts.history) commitMarksHistory();
  if (opts.emit !== false) emitMarksChange();
}

function setMarks(marks) {
  const doc = normalizeMarksInput(marks);
  applyMarksData(doc, { history: true, emit: true });
  return getMarks();
}

function clearMarks() {
  if (getMarks() === null) return null;
  applyMarksData(emptyMarksDoc(markImageRef(), state.w, state.h), { history: true, emit: true });
  return null;
}

function nextMarkGroupId() {
  let max = 0;
  for (const g of (state.marks.groups || [])) {
    const m = /^g(\d+)$/.exec(g.id);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  markGroupSeq = Math.max(markGroupSeq, max);
  markGroupSeq++;
  return 'g' + markGroupSeq;
}

function createMarkGroup(color, kind = '') {
  const isSkip = kind === MARKS_SKIP_KIND;
  const c = isSkip ? MARKS_SKIP_COLOR : normalizeMarksColor(color);
  const n = (state.marks.groups || []).length + 1;
  const group = { id: nextMarkGroupId(), color: c, label: isSkip ? 'skip' : 'part_' + n, points: [] };
  if (isSkip) group.kind = MARKS_SKIP_KIND;
  state.marks.groups.push(group);
  return group;
}

function chooseMarkColor(color, kind = '') {
  const isSkip = kind === MARKS_SKIP_KIND;
  const c = isSkip ? MARKS_SKIP_COLOR : normalizeMarksColor(color);
  state.marksColor = c;
  state.marksKind = isSkip ? MARKS_SKIP_KIND : '';
  const existing = state.marks.groups.find((g) =>
    (g.kind === MARKS_SKIP_KIND ? MARKS_SKIP_KIND : '') === state.marksKind &&
    g.color.toLowerCase() === c.toLowerCase());
  state.activeGroupId = existing ? existing.id : null;
  markSelected = null;
  updateMarkActiveOnly();
  scheduleOverlay();
}

function activateMarkGroup(id, opts = {}) {
  const g = findMarkGroup(id);
  if (!g) return;
  state.activeGroupId = g.id;
  state.marksColor = g.color;
  state.marksKind = g.kind === MARKS_SKIP_KIND ? MARKS_SKIP_KIND : '';
  if (!opts.keepSelection) markSelected = null;
  updateMarkActiveOnly();
  if (opts.full) updateMarksUI();
  scheduleOverlay();
}

function findMarkAt(p) {
  if (!state.marks || !Array.isArray(state.marks.groups)) return null;
  const z = state.view.zoom || 1;
  const threshold = Math.max(4, 11 / z);
  let best = null;
  for (const g of state.marks.groups) {
    for (let i = 0; i < g.points.length; i++) {
      const pt = g.points[i];
      const dx = pt[0] * state.w - p.x;
      const dy = pt[1] * state.h - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= threshold && (!best || dist < best.distance)) {
        best = { groupId: g.id, index: i, distance: dist };
      }
    }
  }
  return best;
}

function addMarkAt(p) {
  if (!state.marks) state.marks = emptyMarksDoc(markImageRef(), state.w, state.h);
  const kind = state.marksKind === MARKS_SKIP_KIND ? MARKS_SKIP_KIND : '';
  const c = kind === MARKS_SKIP_KIND ? MARKS_SKIP_COLOR : normalizeMarksColor(state.marksColor);
  let group = state.marks.groups.find((g) =>
    (g.kind === MARKS_SKIP_KIND ? MARKS_SKIP_KIND : '') === kind &&
    g.color.toLowerCase() === c.toLowerCase());
  if (!group) group = createMarkGroup(c, kind);
  const nx = round4(clamp(p.x / state.w, 0, 1));
  const ny = round4(clamp(p.y / state.h, 0, 1));
  group.points.push([nx, ny]);
  state.activeGroupId = group.id;
  state.marksColor = group.color;
  state.marksKind = group.kind === MARKS_SKIP_KIND ? MARKS_SKIP_KIND : '';
  markSelected = { groupId: group.id, index: group.points.length - 1 };
  commitMarksHistory();
  emitMarksChange();
  updateMarksUI();
  renderAll(); renderNow();
}

function deleteMarkAt(groupId, index) {
  const group = findMarkGroup(groupId);
  if (!group || index < 0 || index >= group.points.length) return false;
  group.points.splice(index, 1);
  if (!group.points.length) {
    state.marks.groups = state.marks.groups.filter((g) => g.id !== groupId);
  }
  markSelected = null;
  hoverMark = null;
  normalizeMarksSelection();
  commitMarksHistory();
  emitMarksChange();
  updateMarksUI();
  renderAll(); renderNow();
  toast('Point deleted');
  return true;
}

function clearMarkGroup(groupId) {
  const group = findMarkGroup(groupId);
  if (!group) return;
  state.marks.groups = state.marks.groups.filter((g) => g.id !== groupId);
  markSelected = null; hoverMark = null;
  normalizeMarksSelection();
  commitMarksHistory();
  emitMarksChange();
  updateMarksUI();
  renderAll(); renderNow();
  toast('Part cleared');
}

function deleteMarkGroup(groupId) {
  clearMarkGroup(groupId);
}

function toggleMarksVisible() {
  state.marksVisible = !state.marksVisible;
  updateMarksOptionsUI();
  updateMarkActiveOnly();
  updateMarksUI();
  renderAll(); renderNow();
}

function updateMarkActiveControls() {
  if (!els.markActiveControls) return;
  const g = activeMarkGroup();
  if (!g) {
    els.markActiveControls.hidden = true;
    return;
  }
  els.markActiveControls.hidden = false;
  if (els.markLabelInput && document.activeElement !== els.markLabelInput) els.markLabelInput.value = g.label;
  if (els.markActiveInfo) els.markActiveInfo.textContent = `${g.kind === MARKS_SKIP_KIND ? 'skip (not generated)' : g.color} · ${g.points.length} point${g.points.length === 1 ? '' : 's'} · ${g.id}`;
}

function updateMarksOptionsUI() {
  if (!els.markColorChip) return;
  els.markColorChip.style.background = state.marksColor || MARKS_PALETTE[0];
  els.markColorChip.classList.toggle('skip', state.marksKind === MARKS_SKIP_KIND);
  const total = state.marks && state.marks.groups
    ? state.marks.groups.reduce((a, g) => a + (g.points ? g.points.length : 0), 0) : 0;
  if (els.marksCount) els.marksCount.textContent = `${total} mark${total === 1 ? '' : 's'}`;
  const use = els.marksVisibleBtn ? els.marksVisibleBtn.querySelector('use') : null;
  if (use) use.setAttribute('href', state.marksVisible ? '#i-eye' : '#i-eye-off');
  if (els.marksVisibleBtn) els.marksVisibleBtn.setAttribute('aria-pressed', String(state.marksVisible));
  if (els.marksShowToggle) els.marksShowToggle.textContent = state.marksVisible ? 'Hide markers' : 'Show markers';
}

function renderMarkPalette() {
  if (!els.markPalette) return;
  if (!els.markPalette.children.length) {
    for (const color of MARKS_PALETTE) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mark-swatch';
      b.dataset.color = color;
      b.style.background = color;
      b.title = color;
      b.setAttribute('aria-label', 'Marker colour ' + color);
      b.addEventListener('click', () => chooseMarkColor(color));
      els.markPalette.appendChild(b);
    }
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'mark-swatch mark-skip';
    skip.dataset.color = MARKS_SKIP_COLOR;
    skip.dataset.kind = MARKS_SKIP_KIND;
    skip.title = 'Skip marker (circle with X) — this part will NOT be generated';
    skip.setAttribute('aria-label', 'Skip marker (do not generate)');
    skip.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 8l8 8M16 8l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    skip.addEventListener('click', () => chooseMarkColor(MARKS_SKIP_COLOR, MARKS_SKIP_KIND));
    els.markPalette.appendChild(skip);
  }
  $$('.mark-swatch', els.markPalette).forEach((b) => {
    const curKind = state.marksKind === MARKS_SKIP_KIND ? MARKS_SKIP_KIND : '';
    b.classList.toggle('active',
      b.dataset.color.toLowerCase() === String(state.marksColor).toLowerCase() &&
      (b.dataset.kind || '') === curKind);
  });
}

function renderMarkGroups() {
  if (!els.markGroupList) return;
  els.markGroupList.innerHTML = '';
  const groups = (state.marks && state.marks.groups) || [];
  if (els.markGroupEmpty) els.markGroupEmpty.hidden = groups.length > 0;
  for (const g of groups) {
    const isSkip = g.kind === MARKS_SKIP_KIND;
    const row = document.createElement('div');
    row.className = 'mark-group-row' + (isSkip ? ' skip' : '') + (g.id === state.activeGroupId ? ' active' : '');
    row.dataset.id = g.id;
    let col;
    if (isSkip) {
      col = document.createElement('span');
      col.className = 'mark-color mark-skip-glyph';
      col.title = 'Skip marker (this part is not generated)';
      col.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 8l8 8M16 8l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    } else {
      col = document.createElement('input');
      col.type = 'color';
      col.className = 'mark-color';
      col.value = g.color;
      col.title = 'Part colour';
      col.addEventListener('change', () => {
        const v = normalizeMarksColor(col.value);
        if (state.marks.groups.some((x) => x.id !== g.id && x.color.toLowerCase() === v.toLowerCase())) {
          toast('Colour already used by another part');
          col.value = g.color;
          return;
        }
        g.color = v;
        state.marksColor = v;
        state.activeGroupId = g.id;
        commitMarksHistory();
        emitMarksChange();
        updateMarksUI();
        renderAll(); renderNow();
      });
    }
    const lab = document.createElement('input');
    lab.type = 'text';
    lab.className = 'ctl mark-label';
    lab.value = g.label;
    lab.placeholder = 'label (' + (isSkip ? 'skip' : g.color) + ')';
    lab.title = 'Part label';
    const cnt = document.createElement('span');
    cnt.className = 'mark-count';
    cnt.textContent = `${g.points.length} pt${g.points.length === 1 ? '' : 's'}`;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'mark-del';
    del.title = 'Delete part';
    del.innerHTML = '<svg><use href="#i-trash"/></svg>';
    row.addEventListener('focusin', () => {
      if (state.activeGroupId !== g.id) activateMarkGroup(g.id, { keepSelection: true });
    });
    row.addEventListener('click', (ev) => {
      if (ev.target.closest('input,button')) return;
      activateMarkGroup(g.id);
    });
    lab.addEventListener('input', () => {
      g.label = lab.value;
      if (g.id === state.activeGroupId && els.markLabelInput && document.activeElement !== els.markLabelInput) {
        els.markLabelInput.value = g.label;
      }
    });
    lab.addEventListener('change', () => {
      g.label = lab.value;
      commitMarksHistory();
      emitMarksChange();
      updateMarksUI();
    });
    del.addEventListener('click', (ev) => {
      ev.stopPropagation();
      deleteMarkGroup(g.id);
    });
    row.append(col, lab, cnt, del);
    els.markGroupList.appendChild(row);
  }
}

function updateMarkActiveOnly() {
  if (!els.markGroupList) return;
  $$('.mark-group-row', els.markGroupList).forEach((row) => {
    row.classList.toggle('active', row.dataset.id === state.activeGroupId);
  });
  $$('.mark-swatch', els.markPalette || document).forEach((b) => {
    const curKind = state.marksKind === MARKS_SKIP_KIND ? MARKS_SKIP_KIND : '';
    b.classList.toggle('active',
      b.dataset.color.toLowerCase() === String(state.marksColor).toLowerCase() &&
      (b.dataset.kind || '') === curKind);
  });
  updateMarkActiveControls();
  updateMarksOptionsUI();
  scheduleOverlay();
}

function updateMarksUI() {
  if (!els.markPalette) return;
  if (!state.marks) state.marks = emptyMarksDoc(markImageRef(), state.w, state.h);
  normalizeMarksSelection();
  renderMarkPalette();
  renderMarkGroups();
  updateMarkActiveControls();
  updateMarksOptionsUI();
  scheduleOverlay();
}

function transformMarks(fn, newW, newH, dropOutside = false) {
  if (!state.marks || !Array.isArray(state.marks.groups)) return;
  for (const g of state.marks.groups) {
    const out = [];
    for (const p of g.points) {
      const [nx, ny] = fn(p[0], p[1]);
      if (dropOutside && (nx < 0 || nx > 1 || ny < 0 || ny > 1)) continue;
      out.push([round4(clamp(nx, 0, 1)), round4(clamp(ny, 0, 1))]);
    }
    g.points = out;
  }
  state.marks.groups = state.marks.groups.filter((g) => g.points.length);
  state.marks.width = Math.round(newW);
  state.marks.height = Math.round(newH);
  markSelected = null; hoverMark = null;
  normalizeMarksSelection();
  updateMarksUI();
  emitMarksChange();
}

function downloadMarksJson() {
  const marks = getMarks();
  if (!marks) { toast('No marks to save'); return null; }
  marks.image = markImageRef() || marks.image || '';
  downloadBlob(new Blob([JSON.stringify(marks, null, 2) + '\n'], { type: 'application/json' }), marksSidecarFilename());
  toast('Marks saved · ' + marksSidecarFilename());
  return marks;
}

async function importMarksFile(file) {
  if (!file) return null;
  try {
    const data = JSON.parse(await file.text());
    const m = setMarks(data);
    toast(m ? 'Marks loaded' : 'Marks cleared');
    return m;
  } catch (err) {
    toast('Not a valid marks JSON');
    return null;
  }
}

async function saveMarksSidecar(imagePath) {
  const marks = getMarks();
  if (!marks) { toast('No marks to save'); return null; }
  const target = imagePath || state.imagePath || state.imageName || '';
  if (!target) { toast('Image path is unknown — use Save JSON'); return null; }
  try {
    const res = await fetch(bridgeUrl('api/marks/save'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: target, marks })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    toast('Sidecar saved · ' + data.path);
    return data;
  } catch (err) {
    toast('Sidecar save failed: ' + (err && err.message ? err.message : String(err)));
    return null;
  }
}

async function loadMarksSidecar(imagePath) {
  const target = imagePath || state.imagePath || state.imageName || '';
  if (!target) return null;
  try {
    const res = await fetch(bridgeUrl('api/marks/load?image=' + encodeURIComponent(target)), { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || !data.ok || !data.marks) return null;
    setMarks(data.marks);
    return getMarks();
  } catch (err) {
    return null;
  }
}

/* ----------------------------------------------------------------- loupe --- */

function hideLoupe() {
  loupeLast = null;
  if (els.loupe) els.loupe.hidden = true;
}

function updateLoupe(clientX, clientY, p) {
  if (!els.loupe) return;
  if (state.tool !== 'marks' || !p || !inDoc(p)) { hideLoupe(); return; }
  loupeLast = { clientX, clientY, p: { x: p.x, y: p.y } };
  const stageRect = els.stage.getBoundingClientRect();
  const lw = 160, lh = 160;
  const left = clamp(clientX - stageRect.left + 18, 6, Math.max(6, stageRect.width - lw - 6));
  const top = clamp(clientY - stageRect.top + 18, 6, Math.max(6, stageRect.height - lh - 6));
  els.loupe.style.left = left + 'px';
  els.loupe.style.top = top + 'px';
  els.loupe.hidden = false;
  const lctx = els.loupe.getContext('2d');
  lctx.setTransform(1, 0, 0, 1, 0, 0);
  lctx.fillStyle = '#0b0d10';
  lctx.fillRect(0, 0, lw, lh);
  const srcSize = clamp(72 / (state.view.zoom || 1), 6, 400);
  const sx = p.x - srcSize / 2, sy = p.y - srcSize / 2;
  lctx.imageSmoothingEnabled = false;
  lctx.drawImage(els.view, sx, sy, srcSize, srcSize, 0, 0, lw, lh);
  if (state.marksVisible && state.marks && state.marks.groups) {
    for (const g of state.marks.groups) {
      for (const pt of g.points) {
        const lx = (pt[0] * state.w - sx) / srcSize * lw;
        const ly = (pt[1] * state.h - sy) / srcSize * lh;
        if (lx < -8 || ly < -8 || lx > lw + 8 || ly > lh + 8) continue;
        lctx.beginPath();
        lctx.arc(lx, ly, 5, 0, Math.PI * 2);
        lctx.fillStyle = g.color;
        lctx.fill();
        lctx.lineWidth = 1.5;
        lctx.strokeStyle = 'rgba(11,13,16,.85)';
        lctx.stroke();
      }
    }
  }
  lctx.strokeStyle = 'rgba(255,255,255,.85)';
  lctx.lineWidth = 1;
  lctx.beginPath();
  lctx.moveTo(lw / 2 - 12, lh / 2); lctx.lineTo(lw / 2 + 12, lh / 2);
  lctx.moveTo(lw / 2, lh / 2 - 12); lctx.lineTo(lw / 2, lh / 2 + 12);
  lctx.stroke();
}

function refreshLoupe() {
  if (!els.loupe || els.loupe.hidden) return;
  if (state.tool !== 'marks') { hideLoupe(); return; }
  if (loupeLast) updateLoupe(loupeLast.clientX, loupeLast.clientY, loupeLast.p);
  else hideLoupe();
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

function newDocument(w, h, bg, image, layerName, pristine, imageName, imagePath) {
  state.w = Math.max(1, Math.round(w));
  state.h = Math.max(1, Math.round(h));
  state.bgColor = bg || '#1b1f25';
  state.imageName = imageName || '';
  state.imagePath = imagePath || '';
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
  resetMarksForDocument(state.imageName, state.imagePath);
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
  updateMarksUI();
  emitMarksChange();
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
  newDocument(img.naturalWidth, img.naturalHeight, bg, img, file.name.replace(/\.[^.]+$/, '') || 'Image', false, file.name, file.name);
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

const CLIPBOARD_IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif|tiff?)$/i;

function clipboardImageFiles(dt) {
  const files = [];
  const seen = new Set();
  const push = (f) => {
    if (!f) return;
    const type = String(f.type || '').toLowerCase();
    const name = String(f.name || '').toLowerCase();
    const looksImage = type.startsWith('image/') || (!type && CLIPBOARD_IMAGE_EXT.test(name));
    if (!looksImage) return;
    const key = [name, type, f.size, f.lastModified].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    files.push(f);
  };
  if (dt) {
    try { for (const f of (dt.files || [])) push(f); } catch (err) { /* ignore */ }
    try {
      for (const item of (dt.items || [])) {
        if (item.kind === 'file' && (!item.type || item.type.startsWith('image/'))) push(item.getAsFile());
      }
    } catch (err) { /* ignore */ }
  }
  return files;
}

function clipboardHtmlImageSrc(html) {
  if (!html) return '';
  try {
    const doc = new DOMParser().parseFromString(String(html), 'text/html');
    const img = doc.querySelector('img[src]');
    const src = img && img.getAttribute('src');
    return src ? String(src).trim() : '';
  } catch (err) { return ''; }
}

async function imageFromClipboardSrc(src) {
  let s = String(src || '').trim();
  if (!s) return null;
  s = s.replace(/&amp;/g, '&');
  if (!/^data:/i.test(s) && !/^blob:/i.test(s)) {
    try { s = new URL(s, location.href).href; } catch (err) { /* use as-is */ }
  }
  if (/^data:/i.test(s)) return await loadImage(s);
  const res = await fetch(s, { credentials: 'omit', cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  try { return await loadImage(url); } finally { URL.revokeObjectURL(url); }
}

async function pasteFromClipboard(opts = {}) {
  if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
    if (!opts.silent) toast('This browser cannot read the clipboard — use Ctrl+V or the Open button');
    return 0;
  }
  let items;
  try { items = await navigator.clipboard.read(); }
  catch (err) {
    if (!opts.silent) toast('Clipboard read was blocked — allow clipboard access for this page, then try again');
    return 0;
  }
  const files = [];
  for (const item of (items || [])) {
    const types = Array.isArray(item.types) ? item.types : [];
    const type = types.find((t) => /^image\//i.test(t));
    if (!type) continue;
    try {
      const blob = await item.getType(type);
      const ext = type.split('/')[1].replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'png';
      files.push(new File([blob], `clipboard-${files.length + 1}.${ext}`, { type }));
    } catch (err) { /* try next clipboard item */ }
  }
  if (!files.length) {
    if (!opts.silent) toast('No image in the clipboard');
    return 0;
  }
  return await pasteImageFiles(files);
}

async function openImageFromSrc(src, name = 'Image') {
  const img = await loadImage(src);
  newDocument(img.naturalWidth, img.naturalHeight, state.bgColor || '#1b1f25', img, name, false, name, src);
  state.dirty = false;
  updateHistoryUI();
  return img;
}

function projectData() {
  return {
    app: 'surface', version: VERSION, w: state.w, h: state.h,
    bgColor: state.bgColor, active: state.active,
    imageName: state.imageName, imagePath: state.imagePath,
    marks: getMarks(),
    layers: state.layers.map((l) => ({
      name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend,
      data: l.canvas.toDataURL('image/png')
    }))
  };
}

async function applyProjectData(data, opts = {}) {
  if (!data || data.app !== 'surface' || !Array.isArray(data.layers)) {
    if (!opts.silent) toast('Not a Surface project');
    return false;
  }
  try {
    const imgs = await Promise.all(data.layers.map((l) => loadImage(l.data)));
    const w = Math.max(1, Math.round(data.w || 1280));
    const h = Math.max(1, Math.round(data.h || 800));
    state.w = w; state.h = h; state.bgColor = data.bgColor || '#1b1f25';
    state.imageName = data.imageName || '';
    state.imagePath = data.imagePath || '';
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
    state.marks = data.marks ? normalizeMarksInput(data.marks) : emptyMarksDoc(state.imageName, state.imagePath);
    state.activeGroupId = state.marks.groups.length ? state.marks.groups[0].id : null;
    state.marksColor = state.marks.groups.length ? state.marks.groups[0].color : (state.marksColor || MARKS_PALETTE[0]);
    state.marksKind = state.marks.groups.length && state.marks.groups[0].kind === MARKS_SKIP_KIND
      ? MARKS_SKIP_KIND : '';
    markSelected = null; hoverMark = null;
    state.marksVisible = true;
    state.pristine = false; state.dirty = false;
    resizeDocCanvases();
    initHistory();
    updateCanvasColorInputs(); updateAdjustUI(); showCropBar(false); hideTextBar();
    fitView(); updateDocInfo(); updateEmptyHint(); renderNow();
    renderLayersPanel(); syncLayerProps(); updateHistoryUI();
    updateMarksUI(); emitMarksChange();
    if (!opts.silent) toast('Project opened');
    return true;
  } catch (err) {
    if (!opts.silent) toast('Project failed to open');
    return false;
  }
}

function saveProject() {
  const data = projectData();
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
  await applyProjectData(data);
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
  if (tool === 'marks') { switchPanel('marks'); updateMarksUI(); }
  else hideLoupe();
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

function stylusPressure(e) {
  if (!state.brush.pressureEnabled) return null;
  if (!e || e.pointerType !== 'pen') return null;
  let p = Number(e.pressure);
  if (!Number.isFinite(p) || p <= 0) p = 0.5;
  return clamp(p, 0.02, 1);
}

function strokePressure(g, e) {
  if (!g || !g.pressureOn) return null;
  let p = Number(e && e.pressure);
  if (!Number.isFinite(p) || p <= 0) p = 0.5;
  return clamp(p, 0.02, 1);
}

function setPressureReadout(p) {
  if (!els.statPressure) return;
  els.statPressure.textContent = p == null ? '–' : Math.round(clamp(Number(p), 0, 1) * 100) + '%';
}

function pressureSizeFactor(p) {
  const x = clamp(Number(p), 0, 1);
  return 0.12 + 0.88 * Math.pow(x, 0.75);
}

function stamp(g, x, y, pressure) {
  const ctx = g.bctx;
  const size = (g.pressureOn && pressure != null)
    ? Math.max(0.5, g.size * pressureSizeFactor(pressure))
    : g.size;
  const r = Math.max(0.5, size / 2);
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

function strokeTo(g, p, pressure) {
  const dx = p.x - g.last.x, dy = p.y - g.last.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= 0.0001) return;
  const hasPressure = g.pressureOn && pressure != null;
  const pFrom = hasPressure ? (g.lastPressure != null ? g.lastPressure : pressure) : null;
  const pTo = hasPressure ? pressure : null;
  const avgFactor = hasPressure ? pressureSizeFactor((pFrom + pTo) / 2) : 1;
  const step = Math.max(1, g.size * avgFactor * 0.15);
  const n = Math.max(1, Math.ceil(dist / step));
  for (let i = 1; i <= n; i++) {
    const pr = hasPressure ? pFrom + (pTo - pFrom) * (i / n) : null;
    stamp(g, g.last.x + dx * i / n, g.last.y + dy * i / n, pr);
  }
  g.last = p;
  if (hasPressure) {
    g.lastPressure = pTo;
    g.pressure = pTo;
  }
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
  const pr = stylusPressure(e);
  const g = {
    type: state.tool, pointerId: e.pointerId, layer,
    base: cloneCanvas(layer.canvas),
    buffer: makeCanvas(state.w, state.h),
    last: p, moved: false, eraser: state.tool === 'eraser',
    size: state.brush.size, hardness: state.brush.hardness,
    opacity: state.brush.opacity, color: state.fg,
    pressureOn: pr != null, pressure: pr, lastPressure: pr
  };
  g.bctx = g.buffer.getContext('2d');
  gesture = g;
  stamp(g, p.x, p.y, pr);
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
  const oldW = state.w, oldH = state.h;
  const nw = Math.max(1, Math.round(c.w));
  const nh = Math.max(1, Math.round(c.h));
  const ox = Math.round(c.x), oy = Math.round(c.y);
  state.layers = state.layers.map((l) => {
    const nc = makeCanvas(nw, nh);
    nc.getContext('2d').drawImage(l.canvas, -ox, -oy);
    return { ...l, canvas: nc };
  });
  state.w = nw; state.h = nh;
  transformMarks((x, y) => [(x * oldW - ox) / nw, (y * oldH - oy) / nh], nw, nh, true);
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
  transformMarks((x, y) => axis === 'h' ? [1 - x, y] : [x, 1 - y], state.w, state.h, false);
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
  transformMarks((x, y) => [1 - y, x], nw, nh, false);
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
  if (g.type === 'marks-drag' && g.orig) {
    const grp = findMarkGroup(g.groupId);
    if (grp && grp.points[g.index]) grp.points[g.index] = [g.orig[0], g.orig[1]];
    normalizeMarksSelection();
    updateMarksUI();
  }
  state.transient = null;
  gesture = null;
  hover = null;
  setPressureReadout(null);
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
      setPressureReadout(gesture && gesture.pressureOn ? gesture.pressure : null);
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
    case 'marks': {
      if (!state.marksVisible) { toast('Markers are hidden — show them to edit'); break; }
      const hit = findMarkAt(p);
      if (hit) {
        const grp = findMarkGroup(hit.groupId);
        state.activeGroupId = hit.groupId;
        if (grp) state.marksColor = grp.color;
        markSelected = { groupId: hit.groupId, index: hit.index };
        const pt = grp.points[hit.index];
        gesture = {
          type: 'marks-drag', pointerId: e.pointerId, groupId: hit.groupId,
          index: hit.index, start: p, orig: [pt[0], pt[1]], moved: false
        };
        updateMarkActiveOnly();
        scheduleOverlay();
      } else {
        addMarkAt(p);
      }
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
    const wasHoverMark = hoverMark;
    hover = inDoc(p) ? p : null;
    if (state.tool === 'marks') {
      hoverMark = (hover && state.marksVisible) ? findMarkAt(p) : null;
      if (hover) updateLoupe(e.clientX, e.clientY, p);
      else hideLoupe();
    } else {
      hoverMark = null;
      hideLoupe();
    }
    if (hover || wasHover || hoverMark || wasHoverMark) scheduleOverlay();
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
        for (const ce of ceList) strokeTo(g, toDoc(ce.clientX, ce.clientY), strokePressure(g, ce));
      } else {
        strokeTo(g, p, strokePressure(g, e));
      }
      setPressureReadout(g.pressureOn ? g.pressure : null);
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
    case 'marks-drag': {
      const grp = findMarkGroup(g.groupId);
      if (!grp || !grp.points[g.index]) break;
      const nx = round4(clamp(p.x / state.w, 0, 1));
      const ny = round4(clamp(p.y / state.h, 0, 1));
      if (grp.points[g.index][0] !== nx || grp.points[g.index][1] !== ny) g.moved = true;
      grp.points[g.index] = [nx, ny];
      markSelected = { groupId: g.groupId, index: g.index };
      hoverMark = null;
      updateLoupe(e.clientX, e.clientY, p);
      scheduleOverlay();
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
      setPressureReadout(null);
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
    case 'marks-drag': {
      gesture = null;
      if (g.moved) {
        commitMarksHistory();
        emitMarksChange();
        updateMarksUI();
      }
      renderAll(); renderNow();
      if (inDoc(p)) updateLoupe(e.clientX, e.clientY, p);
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
function updateExportMarksName() {
  if (!els.exportMarksName) return;
  const raw = (els.exportName.value.trim() || 'surface').replace(/[\\/:*?"<>|]+/g, '_') || 'surface';
  els.exportMarksName.textContent = `${raw}.marks.json`;
}
function openExportDialog() {
  els.exportName.value = 'surface';
  els.exportFormat.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.format === exportFormat));
  els.qualityField.hidden = exportFormat === 'png';
  const hasMarks = !!getMarks();
  els.exportMarksRow.hidden = !hasMarks;
  if (hasMarks) els.exportMarks.checked = true;
  updateExportMarksName();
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
    if (!els.exportMarksRow.hidden && els.exportMarks && els.exportMarks.checked) {
      const marks = getMarks();
      if (marks) {
        marks.image = `${name}.${ext}`;
        marks.width = state.w;
        marks.height = state.h;
        downloadBlob(new Blob([JSON.stringify(marks, null, 2) + '\n'], { type: 'application/json' }), `${name}.marks.json`);
      }
    }
    closeExportDialog();
    toast(els.exportMarks && !els.exportMarksRow.hidden && els.exportMarks.checked
      ? `Exported ${name}.${ext} + ${name}.marks.json` : `Exported ${name}.${ext}`);
  };
  if (fmt === 'png') c.toBlob(done, 'image/png');
  else c.toBlob(done, mime, quality);
}

/* ------------------------------------------------------------- split masks --- */

let splitPlanData = null;
let splitBusy = false;
let splitAbort = null;
let splitCancelRequested = false;
let splitImageData = '';
let splitImageName = '';
let splitMarks = null;
let splitTimer = null;
let splitActiveTaskId = '';
let splitPlanKey = '';
let splitHostState = { available: false, canApply: false, pending: 0, applying: false };
let partEdit = null;

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function captureSplitInput() {
  const marks = getMarks();
  if (!marks) throw new Error('Place at least one mark first');
  splitMarks = marks;
  splitImageData = flattenToCanvas(true).toDataURL('image/png');
  splitImageName = state.imageName || (String(state.imagePath || '').split(/[\\/]/).pop()) || 'concept.png';
}

async function fetchSplit(dryRun, opts = {}) {
  const marks = splitMarks || getMarks();
  if (!marks) throw new Error('Place at least one mark first');
  if (!splitImageData) captureSplitInput();
  const payload = {
    image: splitImageData,
    imageName: splitImageName || 'concept.png',
    marks,
    style_prompt: els.splitStylePrompt.value.trim(),
    extra_prompt: els.splitExtraPrompt.value.trim(),
    dry_run: !!dryRun,
    force: !!els.splitForce.checked,
    want_data: !dryRun
  };
  if (opts.partIds && opts.partIds.length) payload.part_ids = opts.partIds;
  if (opts.taskId) payload.task_id = opts.taskId;
  const res = await fetch(bridgeUrl('api/split_by_masks'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: opts.signal || undefined
  });
  let data = null;
  try { data = await res.json(); } catch (err) { data = null; }
  if (!res.ok || !data) throw new Error((data && data.error) || ('HTTP ' + res.status));
  return data;
}

function renderSplitPlan(data) {
  if (!els.splitPlan) return;
  els.splitPlan.innerHTML = '';
  const parts = (data && data.parts) || [];
  const hasMaskRow = !!(data && (data.mask || data.maskStatus));
  if (!parts.length && !hasMaskRow) {
    els.splitPlan.innerHTML = '<div class="note">' + escapeHtml((data && data.errors && data.errors.join('; ')) || 'No parts in plan.') + '</div>';
    return;
  }
  if (hasMaskRow) {
    const mrow = document.createElement('div');
    const mst = data.maskStatus || (data.mask ? 'done' : '');
    mrow.className = 'split-part split-mask' + (mst ? ' ' + mst : '');
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.style.background = '#0b0e12';
    chip.style.borderColor = '#5d6673';
    const info = document.createElement('div');
    info.className = 'info';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = 'Color mask · generated from marks in the new chat';
    const meta = document.createElement('div');
    meta.className = 'meta';
    const mbits = [];
    if (data.maskStatus === 'generating') mbits.push('status: generating mask…');
    else if (data.maskStatus === 'pending') mbits.push('status: pending');
    else if (data.maskStatus === 'error') mbits.push('status: error');
    else if (data.mask) mbits.push('status: done');
    if (data.mask && data.mask.path) mbits.push('saved: ' + data.mask.path);
    if (data.mask && data.mask.coverage != null) mbits.push('coverage: ' + Math.round(data.mask.coverage * 100) + '%');
    if (data.mask && data.mask.parts) {
      const missing = Object.values(data.mask.parts).filter((r) => r && r.missing).length;
      mbits.push('regions: ' + (Object.keys(data.mask.parts).length - missing) + '/' + Object.keys(data.mask.parts).length);
    }
    if (data.maskError) mbits.push('ERROR: ' + data.maskError);
    meta.textContent = mbits.join(' · ');
    const setupDetails = document.createElement('details');
    const setupSummary = document.createElement('summary');
    setupSummary.textContent = 'Setup prompt';
    const setupPre = document.createElement('pre');
    setupPre.textContent = (data.mask && data.mask.prompt) || data.mask_prompt || '';
    setupDetails.append(setupSummary, setupPre);
    info.append(name, meta, setupDetails);
    mrow.append(chip, info);
    if (data.mask && data.mask.data_url) {
      const thumb = document.createElement('div');
      thumb.className = 'thumb';
      const img = document.createElement('img');
      img.src = data.mask.data_url;
      img.alt = 'Color mask';
      thumb.appendChild(img);
      mrow.appendChild(thumb);
    }
    els.splitPlan.appendChild(mrow);
  }
  if (!parts.length) {
    if (data && data.errors && data.errors.length) {
      const err = document.createElement('div');
      err.className = 'note';
      err.textContent = 'Errors: ' + data.errors.join(' | ');
      els.splitPlan.appendChild(err);
    }
    return;
  }
  const legend = document.createElement('div');
  legend.className = 'split-legend';
  for (const p of parts) {
    const sp = document.createElement('span');
    sp.innerHTML = `<i style="background:${escapeHtml(p.color)}"></i>${escapeHtml(p.label)}`;
    legend.appendChild(sp);
  }
  els.splitPlan.appendChild(legend);
  for (const p of parts) {
    const item = document.createElement('div');
    item.className = 'split-part' + (p._status ? ' ' + p._status : '');
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.style.background = p.color;
    const info = document.createElement('div');
    info.className = 'info';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = `${p.label} · ${String(p.color)} · ${(p.points || []).length} pt${(p.points || []).length === 1 ? '' : 's'}`;
    const meta = document.createElement('div');
    meta.className = 'meta';
    const bits = [];
    if (p._status === 'generating') bits.push('status: generating…');
    else if (p._status === 'updating') bits.push('status: updating from Gemini…');
    else if (p._status === 'cancelled') bits.push('status: cancelled');
    else if (p._status === 'error') bits.push('status: error');
    else if (p._status === 'done') bits.push('status: done');
    else if (p._status === 'pending') bits.push('status: pending');
    if (p.target) bits.push('target: ' + p.target);
    if (p.bbox) bits.push('bbox: [' + p.bbox.join(', ') + ']');
    if (p.mask_ratio != null) bits.push('mask: ' + Math.round(p.mask_ratio * 100) + '%');
    if (p.mask_missing) bits.push('mask: missing color');
    if (p._error) bits.push('ERROR: ' + p._error);
    else if (p.error) bits.push('ERROR: ' + p.error);
    if (p.images && p.images.length) bits.push('saved: ' + p.images.join(', '));
    meta.textContent = bits.join(' · ');
    if (p.prompt) {
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = 'Prompt';
      const pre = document.createElement('pre');
      pre.textContent = p.prompt || '';
      details.append(summary, pre);
      info.append(name, meta, details);
    } else {
      info.append(name, meta);
    }
    item.append(chip, info);
    const hasImages = !!(p.images && p.images.length);
    const failed = p._status === 'error' || (!!p._error && !hasImages);
    if (hasImages) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn tiny split-edit';
      edit.dataset.partId = p.id;
      edit.textContent = 'Edit';
      edit.title = 'Edit this generated part in Surface, keeping the Split plan';
      edit.disabled = splitBusy;
      edit.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        editSplitPart(p.id);
      });
      item.appendChild(edit);
      const update = document.createElement('button');
      update.type = 'button';
      update.className = 'btn tiny split-update';
      update.dataset.partId = p.id;
      update.textContent = 'Update';
      update.title = 'Reload the latest edited image from this part’s Gemini chat';
      update.disabled = splitBusy;
      update.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        refreshSplitPart(p.id);
      });
      item.appendChild(update);
      const redo = document.createElement('button');
      redo.type = 'button';
      redo.className = 'btn tiny split-redo';
      redo.dataset.partId = p.id;
      redo.textContent = 'Redo';
      redo.title = 'Regenerate this part in a new chat (mask + this part only)';
      redo.disabled = splitBusy;
      redo.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        redoSplitPart(p.id);
      });
      item.appendChild(redo);
    } else if (failed) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn tiny signal split-retry';
      retry.dataset.partId = p.id;
      retry.textContent = 'Retry';
      retry.title = 'Retry this part only in a new chat';
      retry.disabled = splitBusy;
      retry.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        retrySplitPart(p.id);
      });
      item.appendChild(retry);
    }
    if (p.images_data && p.images_data.length) {
      const thumb = document.createElement('div');
      thumb.className = 'thumb';
      thumb.title = 'Double-click to open the Gemini chat and edit this image';
      const img = document.createElement('img');
      img.src = p.images_data[0];
      img.alt = p.label || 'part';
      img.draggable = false;
      thumb.addEventListener('dblclick', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openPartInGemini(p);
      });
      thumb.appendChild(img);
      item.appendChild(thumb);
    }
    els.splitPlan.appendChild(item);
  }
  if (data && data.errors && data.errors.length) {
    const err = document.createElement('div');
    err.className = 'note';
    err.textContent = 'Errors: ' + data.errors.join(' | ');
    els.splitPlan.appendChild(err);
  }
  updateSplitMini();
}

function splitPlanKeyNow() {
  return JSON.stringify({
    marks: getMarks(), image: state.imageName || '', path: state.imagePath || ''
  });
}

function updateSplitMini() {
  if (!els.splitMiniText) return;
  const data = splitPlanData;
  if (!data) { els.splitMiniText.textContent = 'Split by masks'; return; }
  const parts = data.parts || [];
  const done = parts.filter((p) => p.images && p.images.length).length;
  const label = splitBusy ? 'generating…' : `${done}/${parts.length} part(s)`;
  els.splitMiniText.textContent = `Split by masks · ${label}`;
}

function requestSplitHostState() {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'surface-host-request' }, '*');
    }
  } catch (err) { /* not embedded */ }
}

function updateSplitHostUI() {
  for (const b of [els.splitApply, els.splitMiniApply]) {
    if (!b) continue;
    b.hidden = !splitHostState.available;
    if (!splitHostState.available) continue;
    b.textContent = splitHostState.applying ? 'Applying…'
      : (splitHostState.pending ? `Apply parts (${splitHostState.pending})` : 'Apply parts');
    b.disabled = !splitHostState.canApply || !!splitHostState.applying;
  }
}

function applyPartsFromSplit() {
  if (!splitHostState.available) return;
  splitHostState.applying = true;
  updateSplitHostUI();
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'surface-split-apply' }, '*');
    }
  } catch (err) { /* not embedded */ }
  setTimeout(() => {
    if (splitHostState.applying) {
      splitHostState.applying = false;
      updateSplitHostUI();
      requestSplitHostState();
    }
  }, 4000);
}

function openSplitDialog() {
  if (!els['modal-split']) return;
  if (partEdit) { toast('Finish editing the generated part first'); return; }
  if (!getMarks()) { toast('Place at least one mark first'); return; }
  els.splitMini.hidden = true;
  els['modal-split'].hidden = false;
  const samePlan = !!(splitPlanData && splitPlanData.ok && splitPlanKey &&
    splitPlanKey === splitPlanKeyNow());
  if (samePlan) {
    renderSplitPlan(splitPlanData);
    updateSplitMini();
  } else {
    els.splitMsg.textContent = '';
    els.splitPlan.innerHTML = '';
    splitPlanData = null;
    splitPlanKey = '';
    splitGenerateLabel('Generate parts');
    requestSplitPlan();
  }
  requestSplitHostState();
  updateSplitHostUI();
}

function minimizeSplitDialog() {
  if (!els['modal-split'] || els['modal-split'].hidden) return;
  els['modal-split'].hidden = true;
  updateSplitMini();
  els.splitMini.hidden = false;
  updateSplitHostUI();
  requestSplitHostState();
}

function restoreSplitDialog() {
  if (!els.splitMini) return;
  els.splitMini.hidden = true;
  if (splitPlanData) {
    els['modal-split'].hidden = false;
    renderSplitPlan(splitPlanData);
  } else {
    openSplitDialog();
  }
  requestSplitHostState();
  updateSplitHostUI();
}

function closeSplitDialog() {
  if (splitBusy) {
    cancelSplitRun();
  }
  if (els['modal-split']) els['modal-split'].hidden = true;
  if (els.splitMini) els.splitMini.hidden = true;
}

async function cancelSplitTask() {
  const taskId = splitActiveTaskId;
  if (!taskId) return null;
  try {
    const res = await fetch(bridgeUrl('api/split_cancel'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: taskId })
    });
    return await res.json().catch(() => null);
  } catch (err) {
    return null;
  }
}

async function cancelSplitRun() {
  if (!splitBusy) return;
  splitCancelRequested = true;
  els.splitCancel.disabled = true;
  els.splitMsg.textContent = 'Cancelling generation task…';
  try { await cancelSplitTask(); } catch (err) { /* ignore */ }
  if (splitAbort) splitAbort.abort();
}

function splitGenerateLabel(text) {
  if (els.splitGenerate) els.splitGenerate.textContent = text;
}

function startSplitTimer(text) {
  const started = Date.now();
  const tick = () => {
    const sec = Math.floor((Date.now() - started) / 1000);
    els.splitMsg.textContent = `${text} · ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  };
  clearInterval(splitTimer);
  tick();
  splitTimer = setInterval(tick, 1000);
}

function stopSplitTimer() {
  clearInterval(splitTimer);
  splitTimer = null;
}

async function requestSplitPlan() {
  if (splitBusy) return;
  splitBusy = true;
  splitPlanData = null;
  splitCancelRequested = false;
  els.splitGenerate.disabled = true;
  els.splitRefresh.disabled = true;
  els.splitMsg.textContent = 'Building plan (dry run, no generation)…';
  els.splitPlan.innerHTML = '';
  try {
    captureSplitInput();
    const data = await fetchSplit(true);
    for (const p of (data.parts || [])) { p._status = 'pending'; p._error = ''; }
    data.mask = null;
    data.maskStatus = data.mask_prompt ? 'pending' : null;
    data.maskError = '';
    splitPlanData = data;
    splitPlanKey = splitPlanKeyNow();
    renderSplitPlan(data);
    if (data.ok) {
      els.splitMsg.textContent = `${data.parts.length} part(s) planned · out: ${data.out_dir}. Confirm with “Generate parts” — a new chat generates the color mask first, then parts extracted by it (Gemini/banana bridge, may spend quota).`;
      splitGenerateLabel('Generate parts');
      els.splitGenerate.disabled = false;
    } else {
      els.splitMsg.textContent = 'Plan error: ' + (data.errors || []).join(' | ');
      els.splitGenerate.disabled = true;
    }
  } catch (err) {
    splitPlanData = null;
    els.splitMsg.textContent = 'Split by masks is unavailable: ' + (err && err.message ? err.message : String(err)) +
      ' — start Surface with server.py (`run.bat`) or set the Banana bridge.';
    els.splitGenerate.disabled = true;
  } finally {
    splitBusy = false;
    els.splitCancel.disabled = false;
    els.splitRefresh.disabled = false;
  }
}

async function runSplitParts(pending, opts = {}) {
  if (splitBusy) return;
  const data = splitPlanData;
  if (!data || !data.ok) { toast('Plan is not ready'); return; }
  if (!pending.length) { toast('All parts are already generated'); return; }
  splitBusy = true;
  splitCancelRequested = false;
  splitAbort = new AbortController();
  const taskId = 'split_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  splitActiveTaskId = taskId;
  const prev = new Map();
  if (opts.redo) {
    for (const p of pending) {
      prev.set(p.id, {
        images: [...(p.images || [])],
        images_data: p.images_data ? [...p.images_data] : undefined,
        target: p.target, bbox: p.bbox,
      });
    }
  }
  const keepMaskFields = (part, got) => {
    const keep = {
      mask_bbox: part.mask_bbox, mask_pixels: part.mask_pixels,
      mask_ratio: part.mask_ratio, mask_missing: part.mask_missing,
      gemini_url: part.gemini_url || '',
    };
    Object.assign(part, got, keep);
  };
  const restoreOld = (part, old) => {
    part.images = [...(old.images || [])];
    part.images_data = old.images_data;
    part.target = old.target;
    if (old.bbox) part.bbox = old.bbox;
  };
  els.splitGenerate.disabled = true;
  els.splitRefresh.disabled = true;
  els.splitCancel.disabled = false;
  els.splitGenerate.classList.add('busy');
  splitGenerateLabel(opts.redo ? 'Redoing…' : 'Generating…');
  let doneCount = data.parts.filter((p) => p.images && p.images.length).length;
  const totalParts = data.parts.length;
  let redoError = '';
  try {
    data.mask = null;
    data.maskStatus = 'generating';
    data.maskError = '';
    data.errors = [];
    for (const p of pending) { p._status = 'pending'; p._error = ''; }
    renderSplitPlan(data);
    startSplitTimer('Generating color mask and all parts in a new chat — Gemini may take several minutes');
    let res = null;
    let requestError = '';
    try {
      res = await fetchSplit(false, {
        taskId,
        partIds: pending.map((p) => p.id),
        signal: splitAbort.signal
      });
    } catch (err) {
      if (splitCancelRequested || (err && err.name === 'AbortError')) splitCancelRequested = true;
      else requestError = err && err.message ? err.message : String(err);
    } finally {
      stopSplitTimer();
    }
    if (splitCancelRequested) {
      data.maskStatus = data.mask ? 'done' : 'error';
      data.maskError = 'Cancelled';
      for (const part of pending) {
        const old = opts.redo ? prev.get(part.id) : null;
        if (old && old.images && old.images.length) {
          restoreOld(part, old);
          part._status = 'done';
          part._error = '';
        } else {
          part._status = 'cancelled';
          part._error = 'Cancelled';
        }
      }
      data.errors = data.parts.filter((p) => p._status === 'error').map((p) => `${p.label}: ${p._error || 'error'}`);
      renderSplitPlan(data);
    } else if (requestError) {
      data.maskStatus = 'error';
      data.maskError = requestError;
      let partialRedoFail = '';
      for (const part of pending) {
        const old = opts.redo ? prev.get(part.id) : null;
        if (old && old.images && old.images.length) {
          restoreOld(part, old);
          part._status = 'done';
          part._error = 'Redo failed: ' + requestError;
          partialRedoFail = part._error;
        } else {
          part._status = 'error';
          part._error = 'Generation failed: ' + requestError;
        }
      }
      if (partialRedoFail) redoError = partialRedoFail;
      data.errors = data.parts.filter((p) => p._status === 'error').map((p) => `${p.label}: ${p._error || 'error'}`);
      renderSplitPlan(data);
    } else if (res) {
      data.mask = res.mask || null;
      data.gemini_url = res.gemini_url || data.gemini_url || '';
      data.maskStatus = res.mask ? 'done' : 'error';
      data.maskError = res.mask ? '' : ((res.errors || []).join(' | ') || 'Color mask generation failed');
      if (res.out_dir) data.out_dir = res.out_dir;
      if (data.mask && data.mask.parts) {
        for (const p of data.parts) {
          const reg = data.mask.parts[p.id];
          if (!reg) continue;
          p.mask_bbox = reg.bbox || null;
          p.mask_pixels = reg.pixels;
          p.mask_ratio = reg.ratio;
          p.mask_missing = !!reg.missing;
          if (reg.bbox_pixels) p.bbox = reg.bbox_pixels;
        }
      }
      const gotById = new Map((res.parts || []).map((g) => [g.id, g]));
      for (const part of pending) {
        const old = opts.redo ? prev.get(part.id) : null;
        const hadImages = !!(old && old.images && old.images.length);
        const got = gotById.get(part.id);
        if (got && got.images && got.images.length) {
          keepMaskFields(part, got);
          part.gemini_url = got.gemini_url || res.gemini_url || part.gemini_url || '';
          part._status = 'done';
          part._error = '';
          if (!hadImages) doneCount++;
          if (hadImages && redoError) redoError = '';
        } else {
          const msg = (got && got.error) || (res.errors || []).join(' | ') || 'Generation failed';
          if (hadImages) {
            restoreOld(part, old);
            part._status = 'done';
            part._error = 'Redo failed: ' + msg;
            redoError = part._error;
          } else {
            part.images = [];
            part.images_data = undefined;
            part._status = 'error';
            part._error = msg;
          }
        }
      }
      data.errors = data.parts.filter((p) => p._status === 'error').map((p) => `${p.label}: ${p._error || 'error'}`);
      renderSplitPlan(data);
    }
    const failed = data.parts.filter((p) => !(p.images && p.images.length)).length;
    if (splitCancelRequested) {
      els.splitMsg.textContent = `Cancelled · generated ${doneCount} of ${data.parts.length} part(s).`;
      toast('Split generation cancelled');
    } else if (failed === 0 && redoError) {
      els.splitMsg.textContent = 'Redo failed: ' + redoError;
      toast('Redo failed');
    } else if (failed === 0) {
      els.splitMsg.textContent = `Generated ${doneCount} part(s) · saved to ${data.out_dir}`;
      toast(`Split by masks · ${doneCount} part(s) ready`);
    } else {
      els.splitMsg.textContent = `Generated ${doneCount} part(s), ${failed} failed: ${data.parts
        .filter((p) => !(p.images && p.images.length))
        .map((p) => `${p.label}: ${p._error || 'error'}`).join(' | ')}`;
      toast('Split by masks finished with errors');
    }
  } catch (err) {
    els.splitMsg.textContent = 'Generation failed: ' + (err && err.message ? err.message : String(err));
    toast('Split by masks failed');
  } finally {
    stopSplitTimer();
    splitBusy = false;
    updateSplitMini();
    splitAbort = null;
    splitActiveTaskId = '';
    els.splitCancel.disabled = false;
    els.splitRefresh.disabled = false;
    els.splitGenerate.classList.remove('busy');
    const failed = data.parts.filter((p) => !(p.images && p.images.length)).length;
    if (!failed) {
      els.splitGenerate.disabled = true;
      splitGenerateLabel('All parts generated');
    } else {
      els.splitGenerate.disabled = !(data.ok);
      splitGenerateLabel(doneCount ? 'Retry failed parts' : 'Generate parts');
    }
    if (!els['modal-split'].hidden) renderSplitPlan(data);
  }
}

async function generateSplitParts() {
  if (splitBusy) return;
  const data = splitPlanData;
  if (!data || !data.ok) { toast('Plan is not ready'); return; }
  if (!getMarks()) { toast('Place at least one mark first'); return; }
  const pending = data.parts.filter((p) => !(p.images && p.images.length));
  await runSplitParts(pending);
}

async function retrySplitPart(partId) {
  if (splitBusy) return;
  const data = splitPlanData;
  if (!data || !data.ok) { toast('Plan is not ready'); return; }
  if (!getMarks()) { toast('Place at least one mark first'); return; }
  const part = data.parts.find((p) => p.id === partId);
  if (!part) return;
  if (part.images && part.images.length) { toast('This part is already generated'); return; }
  part._status = 'pending';
  part._error = '';
  renderSplitPlan(data);
  await runSplitParts([part]);
}

async function redoSplitPart(partId) {
  if (splitBusy) return;
  const data = splitPlanData;
  if (!data || !data.ok) { toast('Plan is not ready'); return; }
  if (!getMarks()) { toast('Place at least one mark first'); return; }
  const part = data.parts.find((p) => p.id === partId);
  if (!part) return;
  await runSplitParts([part], { redo: true });
}

async function editSplitPart(partId) {
  if (splitBusy) { toast('Wait for generation to finish'); return; }
  const data = splitPlanData;
  const part = data && (data.parts || []).find((p) => p.id === partId);
  if (!part || !(part.images && part.images.length)) { toast('Generate this part first'); return; }
  const src = (part.images_data && part.images_data[0]) || '';
  if (!src) { toast('Part image is not available for editing'); return; }
  const snapshot = projectData();
  partEdit = { partId, part, data, snapshot };
  els['modal-split'].hidden = true;
  els.splitMini.hidden = true;
  try {
    await openImageFromSrc(src, (part.label || part.slug || 'part') + '.png');
    state.dirty = false;
    updateHistoryUI();
    els.partEditText.textContent = `Editing generated part: ${part.label || part.slug || partId}`;
    els.partEditBar.hidden = false;
  } catch (err) {
    partEdit = null;
    await applyProjectData(snapshot, { silent: true });
    els.partEditBar.hidden = true;
    els['modal-split'].hidden = false;
    renderSplitPlan(data);
    toast('Could not open part for editing');
  }
}

async function finishPartEdit(save) {
  const pe = partEdit;
  if (!pe) return;
  if (save) {
    try {
      const canvas = flattenToCanvas(true);
      const dataUrl = canvas.toDataURL('image/png');
      const res = await fetch(bridgeUrl('api/split_part_save'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: pe.part.images[0], image: dataUrl })
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j || !j.ok) throw new Error((j && j.error) || ('HTTP ' + res.status));
      pe.part.images_data = [dataUrl];
      pe.part._editedAt = Date.now();
    } catch (err) {
      toast('Save part failed: ' + (err && err.message ? err.message : err));
      return;
    }
  }
  partEdit = null;
  els.partEditBar.hidden = true;
  await applyProjectData(pe.snapshot, { silent: true });
  els['modal-split'].hidden = false;
  renderSplitPlan(pe.data);
  updateSplitHostUI();
  requestSplitHostState();
  if (save) toast('Part saved');
}

function partGeminiUrl(part) {
  return (part && part.gemini_url) || (splitPlanData && splitPlanData.gemini_url) || '';
}

function openPartInGemini(part) {
  const url = partGeminiUrl(part);
  if (!url) {
    toast('Gemini chat URL is unknown for this part — regenerate it to enable editing in Gemini');
    return;
  }
  const w = window.open(url, '_blank', 'noopener');
  if (!w) toast('Popup blocked — allow popups or open the URL manually');
}

async function refreshSplitPart(partId) {
  if (splitBusy) return;
  const data = splitPlanData;
  const part = data && (data.parts || []).find((p) => p.id === partId);
  if (!part || !(part.images && part.images.length)) { toast('Generate this part first'); return; }
  const url = partGeminiUrl(part);
  if (!url) { toast('Gemini chat URL is unknown for this part — regenerate it first'); return; }
  part._status = 'updating';
  part._error = '';
  renderSplitPlan(data);
  try {
    const res = await fetch(bridgeUrl('api/split_part_refresh'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, path: part.images[0] })
    });
    const j = await res.json().catch(() => null);
    if (!res.ok || !j || !j.ok || !j.image) {
      throw new Error((j && j.error) || ('HTTP ' + res.status));
    }
    part.images_data = [j.image];
    if (j.path) { part.images = [j.path]; part.target = j.path; }
    if (j.url) part.gemini_url = j.url;
    part._editedAt = Date.now();
    part._status = 'done';
    part._error = '';
    renderSplitPlan(data);
    toast('Part updated from Gemini');
  } catch (err) {
    part._status = 'done';
    part._error = 'Update failed: ' + (err && err.message ? err.message : err);
    renderSplitPlan(data);
    toast('Update failed');
  }
}

/* ------------------------------------------------------------- UI helpers --- */

function openMenu() { els.menu.hidden = false; }
function closeMenu() { els.menu.hidden = true; }
function switchPanel(tab) {
  $$('.panel-tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  $$('.panel-body').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + tab));
}
function closeModals() {
  $$('.modal').forEach((m) => {
    if (m.id === 'modal-split') closeSplitDialog();
    else m.hidden = true;
  });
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
    else if (action === 'pasteImage') pasteFromClipboard();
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
  if (els.brushPressure) {
    els.brushPressure.addEventListener('change', (ev) => {
      state.brush.pressureEnabled = !!ev.target.checked;
      if (!state.brush.pressureEnabled) setPressureReadout(null);
    });
  }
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

  // marks
  if (els.markColorChip) els.markColorChip.addEventListener('click', () => switchPanel('marks'));
  if (els.markLabelInput) {
    els.markLabelInput.addEventListener('input', () => {
      const g = activeMarkGroup();
      if (!g) return;
      g.label = els.markLabelInput.value;
      const rowInput = els.markGroupList && els.markGroupList.querySelector(`.mark-group-row[data-id="${g.id}"] .mark-label`);
      if (rowInput) rowInput.value = g.label;
    });
    els.markLabelInput.addEventListener('change', () => {
      const g = activeMarkGroup();
      if (!g) return;
      g.label = els.markLabelInput.value;
      commitMarksHistory();
      emitMarksChange();
      updateMarksUI();
    });
  }
  els.markClearGroup.addEventListener('click', () => { if (state.activeGroupId) clearMarkGroup(state.activeGroupId); });
  els.markDeleteGroup.addEventListener('click', () => { if (state.activeGroupId) deleteMarkGroup(state.activeGroupId); });
  els.marksVisibleBtn.addEventListener('click', toggleMarksVisible);
  els.marksShowToggle.addEventListener('click', toggleMarksVisible);
  els.marksClearAll.addEventListener('click', () => {
    if (!getMarks()) { toast('No marks to clear'); return; }
    clearMarks();
    updateMarksUI();
    toast('All marks cleared');
  });
  els.marksExportBtn.addEventListener('click', downloadMarksJson);
  els.marksImportBtn.addEventListener('click', () => els.fileMarks.click());
  els.fileMarks.addEventListener('change', async () => {
    const f = els.fileMarks.files && els.fileMarks.files[0];
    els.fileMarks.value = '';
    await importMarksFile(f);
  });
  els.marksSidecarBtn.addEventListener('click', () => saveMarksSidecar());
  els.marksSplitBtn.addEventListener('click', openSplitDialog);
  els.marksSplitBtn2.addEventListener('click', openSplitDialog);

  // layers
  els.btnAddLayer.addEventListener('click', addLayer);
  els.btnPasteImage.addEventListener('click', () => pasteFromClipboard());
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
    updateExportMarksName();
  });
  els.exportQuality.addEventListener('input', () => { els.exportQualityVal.textContent = els.exportQuality.value; });
  els.exportName.addEventListener('input', updateExportMarksName);
  els.helpClose.addEventListener('click', () => { els['modal-help'].hidden = true; });
  $$('.modal').forEach((m) => m.addEventListener('click', (ev) => {
    if (ev.target !== m) return;
    if (m.id === 'modal-split') closeSplitDialog();
    else m.hidden = true;
  }));
  els.splitCancel.addEventListener('click', () => {
    if (splitBusy) cancelSplitRun();
    else closeSplitDialog();
  });
  els.splitRefresh.addEventListener('click', () => requestSplitPlan());
  els.splitGenerate.addEventListener('click', generateSplitParts);
  els.splitMinimize.addEventListener('click', minimizeSplitDialog);
  els.splitApply.addEventListener('click', applyPartsFromSplit);
  els.splitMiniRestore.addEventListener('click', restoreSplitDialog);
  els.splitMiniApply.addEventListener('click', applyPartsFromSplit);
  els.partEditSave.addEventListener('click', () => finishPartEdit(true));
  els.partEditBack.addEventListener('click', () => finishPartEdit(false));
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.type !== 'surface-host-state') return;
    splitHostState = {
      available: true, canApply: !!d.canApply, pending: Number(d.pending || 0), applying: false
    };
    updateSplitHostUI();
  });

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
  els.stage.addEventListener('pointerleave', () => {
    if (!gesture) { hover = null; hoverMark = null; updatePos(null); setPressureReadout(null); hideLoupe(); scheduleOverlay(); }
  });
  els.stage.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const factor = Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015));
    zoomAt(ev.clientX, ev.clientY, factor);
    if (state.tool === 'marks') {
      const p = toDoc(ev.clientX, ev.clientY);
      if (inDoc(p)) updateLoupe(ev.clientX, ev.clientY, p);
      else hideLoupe();
    }
  }, { passive: false });
  els.stage.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    if (state.tool !== 'marks') return;
    const p = toDoc(ev.clientX, ev.clientY);
    if (!inDoc(p)) return;
    const hit = findMarkAt(p);
    if (hit) deleteMarkAt(hit.groupId, hit.index);
  });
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
    // Leave all other Ctrl/Cmd shortcuts to the browser — Ctrl/Cmd+V must reach
    // the paste event instead of falling through to the single-key tool hotkeys.
    return;
  }
  if (ev.key === 'Enter' && state.tool === 'crop' && state.crop) { ev.preventDefault(); applyCrop(); return; }
  if (state.tool === 'marks' && (ev.key === 'Delete' || ev.key === 'Backspace')) {
    ev.preventDefault();
    let hit = markSelected;
    const selGroup = hit ? findMarkGroup(hit.groupId) : null;
    if (!hit || !selGroup || hit.index < 0 || hit.index >= selGroup.points.length) {
      hit = hoverMark || (hover ? findMarkAt(hover) : null);
    }
    if (hit) deleteMarkAt(hit.groupId, hit.index);
    else toast('Select a point to delete');
    return;
  }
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
    if (state.tool === 'marks' && markSelected) {
      const g = findMarkGroup(markSelected.groupId);
      if (g && g.points[markSelected.index]) {
        ev.preventDefault();
        const d = ev.shiftKey ? 10 : 1;
        const dx = ev.key === 'ArrowLeft' ? -d : ev.key === 'ArrowRight' ? d : 0;
        const dy = ev.key === 'ArrowUp' ? -d : ev.key === 'ArrowDown' ? d : 0;
        const pt = g.points[markSelected.index];
        g.points[markSelected.index] = [
          round4(clamp(pt[0] + dx / state.w, 0, 1)),
          round4(clamp(pt[1] + dy / state.h, 0, 1))
        ];
        commitMarksHistory();
        emitMarksChange();
        updateMarksUI();
        renderAll(); renderNow();
        return;
      }
    }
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

async function onPaste(ev) {
  const tag = (ev.target && ev.target.tagName) || '';
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target && ev.target.isContentEditable);
  const dt = ev.clipboardData || null;
  const files = clipboardImageFiles(dt);
  if (typing) {
    let hasText = false;
    try { hasText = !!String(dt && dt.getData('text/plain') || '').trim(); } catch (err) { hasText = false; }
    // Keep normal text paste intact, but an image-only clipboard can still
    // become a layer even while a text field has focus.
    if (hasText) return;
  }
  if (files.length) {
    ev.preventDefault();
    await pasteImageFiles(files);
    return;
  }
  let types = [];
  try { types = dt ? Array.from(dt.types || []) : []; } catch (err) { types = []; }
  const hasPlainText = types.includes('text/plain');
  if (!hasPlainText && dt) {
    let html = '';
    try { html = dt.getData('text/html') || ''; } catch (err) { html = ''; }
    const src = clipboardHtmlImageSrc(html);
    if (src) {
      ev.preventDefault();
      try {
        const img = await imageFromClipboardSrc(src);
        if (img) { addPastedImageLayer(img); return; }
      } catch (err) { /* fall through to async clipboard read */ }
    }
  }
  // Some apps (notably images copied from a browser page) expose no File in
  // clipboardData; ask the async Clipboard API after the user-triggered paste.
  const interestingTypes = types.some((t) => /^image\//i.test(t) || /html|uri-list/i.test(t));
  if (!hasPlainText && (interestingTypes || (!typing && (!dt || types.length === 0)))) {
    const added = await pasteFromClipboard({ silent: true });
    if (added) { ev.preventDefault(); return; }
    if (interestingTypes && !clipboard && !typing) {
      toast('Could not read an image from the clipboard — use the Paste button in Layers and allow clipboard access');
    }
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
  if (els.brushPressure) els.brushPressure.checked = state.brush.pressureEnabled;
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
    pasteFromClipboard,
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
    pasteClipboard,
    getMarks,
    setMarks,
    clearMarks,
    onMarksChange,
    downloadMarksJson,
    importMarksFile,
    saveMarksSidecar,
    loadMarksSidecar,
    updateMarksUI,
    openSplitDialog
  };
  window.__surfaceReady = true;
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
