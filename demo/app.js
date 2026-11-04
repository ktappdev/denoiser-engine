import {
  DEFAULTS, learnProfile, denoise, fftSizeFor, hann, fft,
} from './dsp.js';

const $ = (id) => document.getElementById(id);

const state = {
  audio: null,          // { channels, sampleRate, name }
  processed: null,      // { out, residual, gains }
  learned: null,
  selection: null,      // [start, end] seconds
  params: { ...DEFAULTS, reduction: 24 },
  playMode: 'out',
  source: null,
  ctx: null,
  startedAt: 0,
  offset: 0,
  job: 0,
  specOff: null,
  specDb: null,
  specPower: null,
  specFrames: 0,
  specBins: 0,
  specN: 2048,
  raf: 0,
};

const fmin = 30;
const fmax = 20000;
const DB_LO = -105;
const DB_HI = -5;

// ---------------------------------------------------------------- UI plumbing
function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
function db(x) { return 20 * Math.log10(x + 1e-12); }
function fmtTime(t) {
  if (!Number.isFinite(t)) t = 0;
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
function setStatus(text, kind = '') {
  $('statusText').textContent = text;
  $('status').className = `status ${kind}`;
}

function sliderFill(input) {
  const min = Number(input.min), max = Number(input.max);
  const pct = ((Number(input.value) - min) / (max - min)) * 100;
  input.style.setProperty('--fill', `${pct}%`);
}

const sliders = [
  ['reduction', 'reductionOut', (v) => `${v} dB`, (v) => +v],
  ['threshold', 'thresholdOut', (v) => `${v > 0 ? '+' : ''}${v} dB`, (v) => +v],
  ['tonal', 'tonalOut', (v) => `${v} dB`, (v) => +v],
  ['knee', 'kneeOut', (v) => `${(+v).toFixed(1)}`, (v) => +v],
  ['smoothing', 'smoothingOut', (v) => `${(+v).toFixed(1)}`, (v) => +v],
  ['release', 'releaseOut', (v) => `${v} ms`, (v) => +v],
  ['artifact', 'artifactOut', (v) => `${(+v).toFixed(1)}`, (v) => +v],
  ['whitening', 'whiteningOut', (v) => `${(+v).toFixed(1)}`, (v) => +v],
  ['masking', 'maskingOut', (v) => `${(+v).toFixed(1)}`, (v) => +v],
];

function readParams() {
  const p = { ...state.params };
  p.reduction = +$('reduction').value;
  p.threshold = +$('threshold').value;
  p.tonalReduction = +$('tonal').value;
  p.knee = +$('knee').value;
  p.smoothing = +$('smoothing').value;
  p.releaseMs = +$('release').value;
  p.artifact = +$('artifact').value;
  p.whitening = +$('whitening').value;
  p.masking = +$('masking').value;
  p.fftMs = +$('fft').value;
  p.multires = $('multires').checked;
  p.mode = $('mode').value;
  p.noiseOnly = $('noiseOnly').checked;
  return p;
}

function refreshLabels() {
  for (const [id, outId, fmt] of sliders) {
    const el = $(id);
    sliderFill(el);
    $(outId).textContent = fmt(el.value);
  }
  const p = readParams();
  const n = fftSizeFor(p.fftMs, state.audio?.sampleRate ?? 48000);
  $('mFft').textContent = state.audio ? `${n}` : '—';
  $('selmeta').textContent = state.selection
    ? `${state.selection[0].toFixed(2)}–${state.selection[1].toFixed(2)} s`
    : 'auto';
}

for (const [id] of sliders) {
  const el = $(id);
  el.addEventListener('input', () => {
    refreshLabels();
    scheduleProcess();
  });
}
for (const id of ['fft', 'mode', 'multires', 'noiseOnly']) {
  $(id).addEventListener('change', () => {
    state.params = readParams();
    refreshLabels();
    reprocess();
  });
}

$('selStart').addEventListener('change', () => setSelectionFromInputs());
$('selEnd').addEventListener('change', () => setSelectionFromInputs());
$('learn').addEventListener('click', () => reprocess());
$('autoLearn').addEventListener('click', () => {
  state.selection = null;
  if (state.audio) {
    $('selStart').value = 0;
    $('selEnd').value = 0;
  }
  refreshLabels();
  reprocess();
});

function setSelectionFromInputs() {
  if (!state.audio) return;
  const d = state.audio.channels[0].length / state.audio.sampleRate;
  let a = clamp(+$('selStart').value || 0, 0, d);
  let b = clamp(+$('selEnd').value || 0, 0, d);
  if (b <= a + 0.02) { state.selection = null; }
  else state.selection = [a, b];
  refreshLabels();
  render();
  reprocess();
}

// ---------------------------------------------------------------- loading
async function ensureCtx() {
  if (!state.ctx) state.ctx = new (window.AudioContext || window.webkitAudioContext)();
  // Do not await resume(): a synthetic click has no user activation, and the
  // promise would never settle. Decoding works on a suspended context.
  if (state.ctx.state === 'suspended') state.ctx.resume().catch(() => {});
  return state.ctx;
}

async function decode(arrayBuffer) {
  const ctx = await ensureCtx();
  return await ctx.decodeAudioData(arrayBuffer.slice(0));
}

async function loadBuffer(buffer, name) {
  stop();
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    channels.push(Float32Array.from(buffer.getChannelData(c)));
  }
  state.audio = { channels, sampleRate: buffer.sampleRate, name };
  const dur = channels[0].length / buffer.sampleRate;

  // The demo voice has a noise-only intro; make that the default selection.
  if (/voice/i.test(name) && dur > 0.6) {
    state.selection = [0, Math.min(0.45, dur * 0.1)];
  } else {
    state.selection = null;
  }
  $('selStart').value = state.selection ? state.selection[0].toFixed(2) : 0;
  $('selEnd').value = state.selection ? state.selection[1].toFixed(2) : 0;
  $('filemeta').textContent = `${name} · ${channels.length === 1 ? 'mono' : 'stereo'} · ${(buffer.sampleRate / 1000).toFixed(1)} kHz · ${dur.toFixed(2)} s`;
  $('download').disabled = true;
  $('clock').textContent = `0:00 / ${fmtTime(dur)}`;
  refreshLabels();
  await analyzeDisplay();
  await reprocess();
}

async function loadFile(file) {
  try {
    setStatus(`Decoding ${file.name}…`, 'busy');
    const buf = await decode(await file.arrayBuffer());
    await loadBuffer(buf, file.name.replace(/\.[^.]+$/, ''));
  } catch (e) {
    console.error(e);
    setStatus(`Could not decode ${file.name}.`, 'err');
  }
}

$('file').addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  if (f) loadFile(f);
});

const dz = $('dropzone');
['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => {
  e.preventDefault(); dz.classList.add('drag');
}));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => {
  e.preventDefault(); dz.classList.remove('drag');
}));
dz.addEventListener('drop', (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (f) loadFile(f);
});

$('demo').addEventListener('click', async () => {
  try {
    setStatus('Loading demo voice…', 'busy');
    const r = await fetch(window.__DEMO_WAV || '../audio/voice.wav');
    if (!r.ok) throw new Error(r.statusText);
    await loadBuffer(await decode(await r.arrayBuffer()), 'demo voice');
  } catch (e) {
    console.error(e);
    setStatus('Demo file not reachable. Serve the project root and open /demo/.', 'err');
  }
});

// ---------------------------------------------------------------- processing
let processTimer = 0;
function scheduleProcess() {
  clearTimeout(processTimer);
  processTimer = setTimeout(reprocess, 160);
}

async function reprocess() {
  if (!state.audio) return;
  const job = ++state.job;
  state.params = readParams();
  setStatus(state.selection ? 'Learning from selection…' : 'Learning from quietest frames…', 'busy');
  // setTimeout, not rAF: rAF is paused in a background tab and would stall.
  await new Promise((r) => setTimeout(r, 0));
  try {
    const t0 = performance.now();
    const learned = learnProfile(state.audio.channels, state.audio.sampleRate, state.params, state.selection);
    const processed = denoise(state.audio.channels, state.audio.sampleRate, state.params, learned);
    const ms = performance.now() - t0;
    if (job !== state.job) return;
    state.learned = learned;
    state.processed = processed;
    $('download').disabled = false;
    updateMetrics(ms);
    renderCurve();
    render();
    setStatus(state.selection
      ? `Learned from ${state.selection[0].toFixed(2)}–${state.selection[1].toFixed(2)} s. ${ms.toFixed(0)} ms.`
      : `Auto profile from quietest frames. ${ms.toFixed(0)} ms.`);
  } catch (e) {
    console.error(e);
    setStatus('Processing failed. Try a shorter selection or a different window.', 'err');
  }
}

function frameDb(x, n = 1024, hop = 512) {
  const out = [];
  for (let s = 0; s + n <= x.length; s += hop) {
    let e = 0;
    for (let i = 0; i < n; i++) e += x[s + i] * x[s + i];
    out.push(10 * Math.log10(e / n + 1e-20));
  }
  out.sort((a, b) => a - b);
  return out[Math.floor(out.length * 0.1)] ?? -120;
}

function updateMetrics(ms) {
  const inCh = state.audio.channels;
  const outCh = state.processed.out;
  const floorIn = frameDb(inCh[0]);
  const floorOut = frameDb(outCh[0]);
  let si = 0, so = 0, ni = 0;
  for (const ch of inCh) { for (const v of ch) { si += v * v; ni++; } }
  for (const ch of outCh) { for (const v of ch) so += v * v; }
  $('mNoise').textContent = `${(floorOut - floorIn).toFixed(1)} dB`;
  $('mSpeech').textContent = `${(db(Math.sqrt(so / ni)) - db(Math.sqrt(si / ni))).toFixed(1)} dB`;
  $('mTime').textContent = `${ms.toFixed(0)} ms`;
  $('mTime').title = 'learn + process, main thread';
}

// ---------------------------------------------------------------- canvases
function fit(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const r = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(r.width * dpr));
  const h = Math.max(1, Math.round(r.height * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w: r.width, h: r.height, dpr };
}

function freqToY(f, h) {
  const lo = Math.log(fmin), hi = Math.log(Math.min(fmax, state.audio?.sampleRate / 2 ?? fmax));
  return h * (1 - (Math.log(clamp(f, fmin, fmax)) - lo) / (hi - lo));
}
function yToFreq(y, h) {
  const lo = Math.log(fmin), hi = Math.log(Math.min(fmax, state.audio?.sampleRate / 2 ?? fmax));
  return Math.exp(lo + (1 - y / h) * (hi - lo));
}

function colorFor(dbv) {
  let t = clamp((dbv - DB_LO) / (DB_HI - DB_LO), 0, 1);
  t = Math.pow(t, 1.55);
  const stops = [
    [0.00, 8, 11, 13],
    [0.28, 16, 42, 52],
    [0.50, 28, 100, 104],
    [0.70, 98, 200, 178],
    [0.86, 240, 163, 94],
    [1.00, 255, 245, 226],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const a = stops[i - 1], b = stops[i];
      const k = (t - a[0]) / (b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, a[3] + (b[3] - a[3]) * k];
    }
  }
  return [255, 245, 226];
}

async function analyzeDisplay() {
  if (!state.audio) return;
  const { channels, sampleRate } = state.audio;
  const len = Math.min(channels[0].length, sampleRate * 60);
  const N = 2048;
  const hop = Math.max(256, Math.floor((len - N) / 1200 / 128) * 128 || 512);
  const bins = N / 2 + 1;
  const frames = Math.max(1, Math.floor((len - N) / hop) + 1);
  const dbData = new Float32Array(frames * bins);
  const powerSum = new Float64Array(bins);
  const win = hann(N);
  const re = new Float64Array(N), im = new Float64Array(N);
  const mono = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let s = 0;
    for (const ch of channels) s += ch[i] || 0;
    mono[i] = s / channels.length;
  }
  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    for (let i = 0; i < N; i++) {
      re[i] = (mono[start + i] || 0) * win[i];
      im[i] = 0;
    }
    fft(re, im);
    const norm = (N / 2) * (N / 2);
    for (let b = 0; b < bins; b++) {
      const p = (re[b] * re[b] + im[b] * im[b]) / norm;
      powerSum[b] += p;
      dbData[f * bins + b] = 10 * Math.log10(p + 1e-20);
    }
  }
  for (let b = 0; b < bins; b++) powerSum[b] /= frames;
  state.specDb = dbData;
  state.specPower = powerSum;
  state.specFrames = frames;
  state.specBins = bins;
  state.specN = N;
  buildSpecImage();
}

function buildSpecImage() {
  const canvas = $('spec');
  const { w, h } = fit(canvas);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.round(w * dpr));
  off.height = Math.max(1, Math.round(h * dpr));
  const ctx = off.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!state.specDb) { state.specOff = off; return; }
  // putImageData ignores the canvas transform, so build the bitmap at device
  // resolution. Building it at CSS resolution leaves the right half blank.
  const iw = Math.max(1, Math.round(w * dpr));
  const ih = Math.max(1, Math.round(h * dpr));
  const img = ctx.createImageData(iw, ih);
  const { specFrames, specBins, specN, specDb } = state;
  const sr = state.audio.sampleRate;
  for (let y = 0; y < ih; y++) {
    const f = yToFreq(y / ih * h, h);
    const bin = clamp(Math.round(f * specN / sr), 0, specBins - 1);
    for (let x = 0; x < iw; x++) {
      const fr = clamp(Math.round(x / iw * (specFrames - 1)), 0, specFrames - 1);
      const v = specDb[fr * specBins + bin];
      const [r, g, b] = colorFor(v);
      const p = (y * iw + x) * 4;
      img.data[p] = r; img.data[p + 1] = g; img.data[p + 2] = b; img.data[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  state.specOff = off;
}

function selectionPixels(w) {
  if (!state.audio) return null;
  const d = state.audio.channels[0].length / state.audio.sampleRate;
  const s = state.selection ?? [0, 0];
  return [clamp(s[0] / d, 0, 1) * w, clamp(s[1] / d, 0, 1) * w];
}

function render() {
  renderSpec();
  renderWave();
}

function renderSpec() {
  const canvas = $('spec');
  const { ctx, w, h } = fit(canvas);
  ctx.clearRect(0, 0, w, h);
  if (state.specOff) ctx.drawImage(state.specOff, 0, 0, w, h);

  // frequency grid
  ctx.save();
  ctx.strokeStyle = 'rgba(232,229,222,0.10)';
  ctx.fillStyle = 'rgba(232,229,222,0.45)';
  ctx.lineWidth = 1;
  ctx.font = '10px ui-monospace, monospace';
  for (const f of [100, 300, 1000, 3000, 10000]) {
    const y = freqToY(f, h);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, 4, y - 3);
  }
  ctx.restore();

  const sel = selectionPixels(w);
  if (sel && state.selection) {
    ctx.fillStyle = 'rgba(94,234,212,0.13)';
    ctx.fillRect(sel[0], 0, sel[1] - sel[0], h);
    ctx.strokeStyle = 'rgba(94,234,212,0.9)';
    ctx.lineWidth = 1;
    ctx.strokeRect(sel[0] + 0.5, 0.5, Math.max(0, sel[1] - sel[0] - 1), h - 1);
    ctx.fillStyle = 'rgba(94,234,212,0.95)';
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText('noise region', sel[0] + 6, 14);
  }

  const t = playheadTime();
  if (t > 0) {
    const d = state.audio.channels[0].length / state.audio.sampleRate;
    const x = clamp(t / d, 0, 1) * w;
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }
}

function renderWave() {
  const canvas = $('wave');
  const { ctx, w, h } = fit(canvas);
  ctx.clearRect(0, 0, w, h);
  if (!state.audio) return;
  const x = state.audio.channels[0];
  const step = Math.max(1, Math.floor(x.length / w));
  let peak = 1e-6;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const gain = 0.9 / peak; // normalise the display; quiet sources stay readable
  ctx.fillStyle = '#6f7a80';
  for (let px = 0; px < w; px++) {
    let lo = 1, hi = -1;
    for (let i = 0; i < step; i++) {
      const v = (x[px * step + i] || 0) * gain;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const y0 = (1 - hi) * h / 2, y1 = (1 - lo) * h / 2;
    ctx.fillRect(px, y0, 1, Math.max(1, y1 - y0));
  }
  const sel = selectionPixels(w);
  if (sel && state.selection) {
    ctx.fillStyle = 'rgba(94,234,212,0.10)';
    ctx.fillRect(sel[0], 0, sel[1] - sel[0], h);
  }
  const t = playheadTime();
  if (t > 0) {
    const d = x.length / state.audio.sampleRate;
    const px = clamp(t / d, 0, 1) * w;
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
  }
}

function renderCurve() {
  const canvas = $('curve');
  const { ctx, w, h } = fit(canvas);
  ctx.clearRect(0, 0, w, h);
  if (!state.learned || !state.specPower) return;
  const N = state.specN, bins = state.specBins, sr = state.audio.sampleRate;
  const pad = { l: 4, r: 4, t: 8, b: 14 };
  const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
  const yFor = (v) => pad.t + (1 - clamp((v + 100) / 100, 0, 1)) * ih;
  const xFor = (b) => pad.l + (Math.log(clamp(b * sr / N, fmin, fmax) / fmin) / Math.log(fmax / fmin)) * iw;

  // grid
  ctx.strokeStyle = 'rgba(232,229,222,0.08)';
  ctx.lineWidth = 1;
  for (const v of [-80, -60, -40, -20, 0]) {
    const y = yFor(v);
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
  }
  ctx.fillStyle = 'rgba(232,229,222,0.4)';
  ctx.font = '9px ui-monospace, monospace';
  ctx.fillText('0 dB', w - 34, pad.t + 8);
  ctx.fillText('-100', w - 34, h - pad.b);

  const draw = (fn, color, width = 1, dash = []) => {
    ctx.save();
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash);
    ctx.beginPath();
    let first = true;
    for (let b = 1; b < bins; b++) {
      const v = fn(b);
      if (!Number.isFinite(v)) continue;
      const x = xFor(b), y = yFor(v);
      if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
    }
    ctx.stroke(); ctx.restore();
  };

  draw((b) => 10 * Math.log10(state.specPower[b] + 1e-20), 'rgba(170,180,186,0.55)', 1);
  const prof = state.learned.profile[0];
  const norm = (state.learned.fftSize / 2) ** 2;
  draw((b) => {
    const k = Math.round(b * (prof.length - 1) / (bins - 1));
    return 10 * Math.log10(prof[k] / norm + 1e-20);
  }, 'rgba(240,163,94,0.95)', 1.25);
  if (state.processed?.gains?.[0]) {
    const g = state.processed.gains[0];
    draw((b) => 20 * Math.log10(g[Math.min(g.length - 1, b)] + 1e-9), 'rgba(94,234,212,0.95)', 1.5, [4, 3]);
  }

  ctx.fillStyle = 'rgba(232,229,222,0.45)';
  ctx.font = '9px ui-monospace, monospace';
  for (const f of [100, 1000, 10000]) {
    const x = pad.l + Math.log(f / fmin) / Math.log(fmax / fmin) * iw;
    ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, x - 4, h - 2);
  }
}

// ---------------------------------------------------------------- selection by drag
let dragging = false, dragStart = 0;
const spec = $('spec');
spec.addEventListener('pointerdown', (e) => {
  if (!state.audio) return;
  spec.setPointerCapture(e.pointerId);
  dragging = true;
  dragStart = e.offsetX / spec.clientWidth;
});
spec.addEventListener('pointermove', (e) => {
  if (!dragging || !state.audio) return;
  const x = e.offsetX / spec.clientWidth;
  const d = state.audio.channels[0].length / state.audio.sampleRate;
  const a = clamp(Math.min(dragStart, x), 0, 1) * d;
  const b = clamp(Math.max(dragStart, x), 0, 1) * d;
  state.selection = [a, b];
  $('selStart').value = a.toFixed(2);
  $('selEnd').value = b.toFixed(2);
  $('selmeta').textContent = `${a.toFixed(2)}–${b.toFixed(2)} s`;
  render();
});
spec.addEventListener('pointerup', () => {
  if (!dragging) return;
  dragging = false;
  if (state.selection && state.selection[1] - state.selection[0] > 0.02) reprocess();
  else { state.selection = null; refreshLabels(); }
});

// ---------------------------------------------------------------- playback
function playheadTime() {
  if (!state.source || !state.ctx) return state.offset;
  return state.offset + (state.ctx.currentTime - state.startedAt);
}

function channelBuffer(channels, sr) {
  const ctx = state.ctx;
  const len = channels[0].length;
  const buf = ctx.createBuffer(channels.length, len, sr);
  for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c], c);
  return buf;
}

async function play(mode = state.playMode, offset = null) {
  if (!state.audio) return;
  const ctx = await ensureCtx();
  stopSource();
  let channels, sr;
  if (mode === 'orig') {
    channels = state.audio.channels; sr = state.audio.sampleRate;
  } else if (mode === 'res') {
    if (!state.processed) return;
    channels = state.processed.residual; sr = state.audio.sampleRate;
  } else {
    if (!state.processed) return;
    channels = state.params.noiseOnly ? state.processed.residual : state.processed.out;
    sr = state.audio.sampleRate;
  }
  const buf = channelBuffer(channels, sr);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  const start = offset ?? 0;
  state.offset = clamp(start, 0, buf.duration);
  state.startedAt = ctx.currentTime;
  state.source = src;
  src.start(0, state.offset);
  src.onended = () => {
    if (state.source === src) {
      state.source = null;
      state.offset = 0;
      $('play').textContent = '▶ Play';
      render();
    }
  };
  $('play').textContent = '■ Stop';
  state.playMode = mode;
  updateAB();
  render();
  cancelAnimationFrame(state.raf);
  const tick = () => {
    if (!state.source) return;
    $('clock').textContent = `${fmtTime(playheadTime())} / ${fmtTime(buf.duration)}`;
    renderSpec();
    renderWave();
    state.raf = requestAnimationFrame(tick);
  };
  state.raf = requestAnimationFrame(tick);
}

function stopSource() {
  if (state.source) {
    const s = state.source;
    state.source = null;
    try { s.stop(); } catch {}
  }
  cancelAnimationFrame(state.raf);
}

function stop() {
  state.offset = 0;
  stopSource();
  $('play').textContent = '▶ Play';
  if (state.audio) {
    const d = state.audio.channels[0].length / state.audio.sampleRate;
    $('clock').textContent = `0:00 / ${fmtTime(d)}`;
  }
  render();
}

function updateAB() {
  const map = { orig: 'ab-orig', out: 'ab-out', res: 'ab-res' };
  for (const [mode, id] of Object.entries(map)) {
    $(id).setAttribute('aria-pressed', String(state.playMode === mode));
  }
}

$('play').addEventListener('click', () => {
  if (state.source) stop(); else play(state.playMode);
});
for (const [id, mode] of [['ab-orig', 'orig'], ['ab-out', 'out'], ['ab-res', 'res']]) {
  $(id).addEventListener('click', () => {
    state.playMode = mode;
    if (state.source) play(mode, playheadTime()); else { updateAB(); }
  });
}

$('download').addEventListener('click', () => {
  if (!state.processed || !state.audio) return;
  const useRes = state.params.noiseOnly;
  const data = useRes ? state.processed.residual : state.processed.out;
  const blob = encodeWav16(data, state.audio.sampleRate);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${state.audio.name.replace(/\s+/g, '-')}-denoised.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

function encodeWav16(channels, sr) {
  const ch = channels.length;
  const frames = channels[0].length;
  const dataLen = frames * ch * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true);
  v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, dataLen, true);
  let p = 44;
  for (let i = 0; i < frames; i++) for (let c = 0; c < ch; c++) {
    const s = clamp(channels[c][i], -1, 1);
    v.setInt16(p, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    p += 2;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

// ---------------------------------------------------------------- keyboard
window.addEventListener('keydown', (e) => {
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName)) return;
  if (e.code === 'Space') { e.preventDefault(); if (state.source) stop(); else play(); }
  if (e.key === 'o') { state.playMode = 'orig'; if (state.source) play('orig', playheadTime()); else updateAB(); }
  if (e.key === 'd') { state.playMode = 'out'; if (state.source) play('out', playheadTime()); else updateAB(); }
  if (e.key === 'r') { state.playMode = 'res'; if (state.source) play('res', playheadTime()); else updateAB(); }
});

// ---------------------------------------------------------------- resize
let ro = 0;
window.addEventListener('resize', () => {
  clearTimeout(ro);
  ro = setTimeout(async () => {
    await analyzeDisplay();
    render();
    renderCurve();
  }, 150);
});

refreshLabels();
setStatus('Load the demo voice to begin.');
