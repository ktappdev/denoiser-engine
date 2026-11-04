/*
 * A small, readable spectral de-noiser. This is an original implementation;
 * no third-party code, tables or models are used.
 *
 * Pipeline (matches the recovered block diagram):
 *   STFT -> noise profile -> threshold/reduction -> optional masking ->
 *   per-bin gain (Wiener or power subtraction) -> knee -> temporal smoothing ->
 *   ISTFT overlap-add.
 *
 * Everything here is plain ES module JavaScript so the same code runs in the
 * browser demo and the Node offline probe.
 */

export const DEFAULTS = {
  fftMs: 50,
  reduction: 12,
  threshold: 0,
  tonalReduction: 12,
  knee: 1.5,
  smoothing: 5,
  releaseMs: 80,
  artifact: 7,
  whitening: 5,
  masking: 10,
  multires: false,
  mode: 'wiener', // 'wiener' | 'subtract'
  noiseOnly: false,
};

const TAU = Math.PI * 2;
const EPS = 1e-20;

// ---------------------------------------------------------------- FFT
const plans = new Map();

function plan(n) {
  let p = plans.get(n);
  if (p) return p;
  const bits = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i, r = 0;
    for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos(-TAU * i / n);
    sin[i] = Math.sin(-TAU * i / n);
  }
  p = { n, bits, rev, cos, sin };
  plans.set(n, p);
  return p;
}

/** In-place iterative radix-2 FFT. */
export function fft(re, im, p = plan(re.length)) {
  const { n, rev, cos, sin } = p;
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const c = cos[k], s = sin[k];
        const a = i + j, b = a + half;
        const tr = re[b] * c - im[b] * s;
        const ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

export function ifft(re, im, p = plan(re.length)) {
  // conjugate twiddles by swapping im sign before/after
  for (let i = 0; i < im.length; i++) im[i] = -im[i];
  fft(re, im, p);
  for (let i = 0; i < re.length; i++) { re[i] /= re.length; im[i] = -im[i] / re.length; }
}

// ---------------------------------------------------------------- windows
export function hann(n) {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(TAU * i / n);
  return w;
}

/** Pick the smallest power of two that covers the requested window time. */
export function fftSizeFor(ms, sampleRate) {
  const target = Math.max(256, Math.round(ms * sampleRate / 1000));
  let n = 512;
  // 50 ms at 48 kHz maps to a 2048-sample window (2047 samples of lookahead),
  // i.e. the largest power of two below the requested time.
  while ((n << 1) <= target && n < 16384) n <<= 1;
  return Math.min(n, 16384);
}

// ---------------------------------------------------------------- profile
export function framePower(x, start, win, fftPlan, out) {
  const n = win.length;
  if (!fftPlan) fftPlan = plan(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = start + i;
    re[i] = (s >= 0 && s < x.length ? x[s] : 0) * win[i];
  }
  fft(re, im, fftPlan);
  const bins = n / 2 + 1;
  for (let b = 0; b < bins; b++) out[b] = re[b] * re[b] + im[b] * im[b];
  return out;
}

function smoothProfile(p, sampleRate, n) {
  const bins = p.length;
  const out = new Float32Array(bins);
  for (let b = 0; b < bins; b++) {
    // ~1/6 octave smoothing: wider as frequency rises
    const f = Math.max(30, b * sampleRate / n);
    const half = Math.max(1, Math.round(b * 0.04));
    let sum = 0, weight = 0;
    for (let k = -half; k <= half; k++) {
      const j = b + k;
      if (j < 0 || j >= bins) continue;
      const w = 1 - Math.abs(k) / (half + 1);
      sum += p[j] * w; weight += w;
    }
    out[b] = sum / Math.max(weight, EPS);
  }
  return out;
}

/**
 * Learn a noise profile. `selection` is [startSeconds, endSeconds] or null;
 * with no selection we average the quietest 20% of frames, which is the same
 * idea as asking the user to select a noise-only region.
 */
export function learnProfile(channels, sampleRate, params, selection = null) {
  const n = fftSizeFor(params.fftMs, sampleRate);
  const hop = n >> 2;
  const win = hann(n);
  const p = plan(n);
  const bins = n / 2 + 1;
  const profile = [];

  for (const x of channels) {
    const frames = Math.max(1, Math.floor((x.length - n) / hop) + 1);
    const frameRms = new Float32Array(frames);
    const powers = [];
    const tmp = new Float32Array(bins);
    for (let f = 0; f < frames; f++) {
      framePower(x, f * hop, win, p, tmp);
      let e = 0;
      for (let b = 0; b < bins; b++) e += tmp[b];
      frameRms[f] = e;
      powers.push(Float32Array.from(tmp));
    }

    let use;
    if (selection) {
      const a = Math.max(0, Math.floor(selection[0] * sampleRate / hop));
      const b = Math.min(frames - 1, Math.ceil(selection[1] * sampleRate / hop));
      use = [];
      for (let f = a; f <= b; f++) use.push(f);
    } else {
      const order = Array.from({ length: frames }, (_, i) => i).sort((a, b) => frameRms[a] - frameRms[b]);
      use = order.slice(0, Math.max(4, Math.round(frames * 0.4)));
    }
    // guard against an empty selection
    if (!use.length) use = [0];

    const sum = new Float32Array(bins);
    for (const f of use) {
      const q = powers[f];
      for (let b = 0; b < bins; b++) sum[b] += q[b];
    }
    for (let b = 0; b < bins; b++) sum[b] /= use.length;
    // quiet-frame selection is biased low; compensate unless the caller gave
    // us a clean noise-only selection.
    if (!selection) for (let b = 0; b < bins; b++) sum[b] *= 2;
    profile.push(smoothProfile(sum, sampleRate, n));
  }
  return { profile, fftSize: n, hop };
}

/** Resample a profile to a different FFT size by averaging bin groups. */
function resampleProfile(src, srcN, dstN) {
  const dstBins = dstN / 2 + 1;
  const out = new Float32Array(dstBins);
  const scale = (dstN - 1) / (srcN - 1);
  for (let b = 0; b < dstBins; b++) {
    const a = b / scale;
    const i = Math.floor(a), t = a - i;
    out[b] = src[i] * (1 - t) + src[Math.min(i + 1, src.length - 1)] * t;
  }
  return out;
}

// ---------------------------------------------------------------- masking
const barkCache = new Map();
export function barkBands(n, sampleRate) {
  const key = `${n}:${sampleRate}`;
  let c = barkCache.get(key);
  if (c) return c;
  const bins = n / 2 + 1;
  const barkOf = new Float32Array(bins);
  const counts = new Int32Array(64);
  const maxBark = 25;
  for (let b = 0; b < bins; b++) {
    const f = b * sampleRate / n;
    const z = 13 * Math.atan(0.00076 * f) + 3.5 * Math.atan((f / 7500) ** 2);
    barkOf[b] = Math.min(63, Math.round(z));
    counts[barkOf[b]]++;
  }
  // spreading kernel: -24 dB/Bark upward, -12 dB/Bark downward (power)
  const spread = new Float32Array(64 * 64);
  for (let i = 0; i < 64; i++) {
    for (let j = 0; j < 64; j++) {
      const dz = j - i;
      const db = dz >= 0 ? -24 * dz : -12 * -dz;
      spread[i * 64 + j] = 10 ** (db / 10);
    }
  }
  c = { barkOf, counts, spread, maxBark };
  barkCache.set(key, c);
  return c;
}

// ---------------------------------------------------------------- gain
export function gainForFrame(power, noise, out, params, state, smoothState, prevPower, maskCtx, x, sampleRate, n) {
  const bins = power.length;
  const mode = params.mode;
  const redDb = params.reduction;
  const gMin = 10 ** (-Math.max(0, redDb) / 20);
  const thr = 10 ** (params.threshold / 10);
  const knee = Math.max(0.5, params.knee);
  const smoothBins = Math.max(0, Math.min(4, Math.round(params.smoothing / 3.5 + params.artifact / 6)));
  const whitening = params.whitening / 10;
  const tonalMin = 10 ** (-Math.max(params.tonalReduction, 0) / 20);
  const useMask = params.masking > 0 && maskCtx;
  const barkOf = useMask ? maskCtx.barkOf : null;
  const maskDepth = 10 ** (-(6 + params.masking) / 10);

  // optional Bark spreading of the current frame (signal is the masker)
  if (useMask) {
    const { counts, spread } = maskCtx;
    const bandE = new Float32Array(64);
    // Only signal above the noise floor can mask. Using the raw noisy
    // spectrum would make steady noise mask itself (no reduction at all).
    for (let b = 0; b < bins; b++) bandE[barkOf[b]] += Math.max(0, power[b] - noise[b] * 4);
    for (let i = 0; i < 64; i++) bandE[i] /= Math.max(1, counts[i]);
    const masked = new Float32Array(64);
    for (let i = 0; i < 64; i++) {
      let s = 0;
      for (let j = 0; j < 64; j++) s += bandE[j] * spread[i * 64 + j];
      masked[i] = s * maskDepth;
    }
    // maskers are per-frame, so do not mutate the learned profile
    maskCtx.frameMask = masked;
  }

  const frameMask = useMask ? maskCtx.frameMask : null;
  const overSub = 1.5 - Math.min(0.6, knee * 0.05);
  for (let b = 0; b < bins; b++) {
    const sig = power[b] + EPS;
    const noiseVal = frameMask ? Math.max(noise[b], frameMask[barkOf[b]]) : noise[b];
    const noi = Math.max(noiseVal * thr, EPS);
    const post = sig / noi;

    // decision-directed a priori SNR (Ephraim-Malah style): 98% of the
    // previous clean estimate, 2% of the current excess. This is what keeps
    // a per-bin gate from chattering on every noisy periodogram.
    const prevG = state[b];
    const priori = 0.98 * (prevG * prevG * prevPower[b] / noi) + 0.02 * Math.max(post - 1, 0);

    let g;
    if (mode === 'subtract') {
      g = Math.sqrt(Math.max(0, 1 - overSub / Math.max(priori, 1e-6)));
    } else {
      const s = Math.max(0, priori - 1);
      g = Math.sqrt(s / (s + 1));
    }

    // soft knee: cap the gain on a smooth curve that opens over ~2·knee dB
    // above the noise floor. Wider knee = slower opening, fewer hard edges.
    const k = Math.max(0.5, knee);
    const kt = Math.min(1, Math.max(0, 10 * Math.log10(post + 1e-12) / (k * 2)));
    const kneeCap = gMin + (1 - gMin) * (kt * kt * (3 - 2 * kt));
    if (g > kneeCap) g = kneeCap;

    // masking: leave noise that sits under a nearby masker
    if (frameMask) {
      const mg = Math.min(1, Math.sqrt(frameMask[barkOf[b]] / Math.max(noise[b], EPS)));
      if (g < mg) g = mg;
    }

    // tonal protection: isolated peaks are treated as wanted signal
    if (b > 0 && b < bins - 1) {
      const left = power[b - 1] + EPS, right = power[b + 1] + EPS;
      const peak = power[b] / (0.5 * (left + right) + EPS);
      if (peak > 3 && post > 3) g = Math.max(g, tonalMin);
    }

    // artifact control raises the spectral floor a little: less gating, fewer
    // "musical noise" birdies, at the cost of a slightly noisier result.
    const floor = gMin + (1 - gMin) * params.artifact * 0.004;
    if (g < floor) g = floor;
    if (whitening > 0) g += (1 - g) * whitening * 0.10;

    out[b] = g;
    prevPower[b] = sig;
  }

  // frequency smoothing of the target gain
  if (smoothBins > 0) {
    const tmp = new Float32Array(bins);
    for (let b = 0; b < bins; b++) {
      let sum = 0, w = 0;
      for (let k = -smoothBins; k <= smoothBins; k++) {
        const j = b + k;
        if (j < 0 || j >= bins) continue;
        const wk = 1 - Math.abs(k) / (smoothBins + 1);
        sum += out[j] * wk; w += wk;
      }
      tmp[b] = sum / w;
    }
    out.set(tmp);
  }

  // temporal smoothing, per bin, with a fast attack and a slow release
  const hopSec = (n / 4) / sampleRate;
  const attack = 1 - Math.exp(-hopSec / 0.005);
  const release = 1 - Math.exp(-hopSec / Math.max(0.005, params.releaseMs / 1000));
  for (let b = 0; b < bins; b++) {
    const prev = state[b];
    const target = out[b];
    const coef = target < prev ? attack : release;
    const g = prev + (target - prev) * coef;
    state[b] = g;
    smoothState[b] = g;
  }
  return smoothState;
}

/**
 * Process one channel. Returns the denoised signal and the residual.
 * `profile` must be at this channel's FFT size.
 */
export function denoiseChannel(x, sampleRate, params, profile, fftSize, opts = {}) {
  const n = fftSize;
  const hop = n >> 2;
  const win = hann(n);
  const p = plan(n);
  const bins = n / 2 + 1;
  const pad = n;
  const total = x.length + 2 * pad;
  const out = new Float32Array(total);
  const wsum = new Float32Array(total);
  const frame = new Float32Array(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const curPower = new Float32Array(bins);
  const smoothPow = new Float32Array(bins);
  const gain = new Float32Array(bins);
  const state = new Float32Array(bins).fill(1);
  const smoothState = new Float32Array(bins).fill(1);
  const prevPower = new Float32Array(bins);
  const gainSum = new Float64Array(bins);
  let frameCount = 0;

  let shortGains = null;
  if (opts.multires) {
    shortGains = opts.shortGains;
  }

  const maskCtx = params.masking > 0 ? barkBands(n, sampleRate) : null;
  const frames = Math.ceil(total / hop);
  for (let f = 0; f < frames; f++) {
    const start = f * hop - pad;
    for (let i = 0; i < n; i++) {
      const s = start + i;
      frame[i] = (s >= 0 && s < x.length ? x[s] : 0) * win[i];
      re[i] = frame[i];
      im[i] = 0;
    }
    fft(re, im, p);
    for (let b = 0; b < bins; b++) curPower[b] = re[b] * re[b] + im[b] * im[b];

    // gentle 3-bin smoothing of the periodogram before the gain rule
    for (let b = 0; b < bins; b++) {
      const l = Math.max(0, b - 1), r = Math.min(bins - 1, b + 1);

      smoothPow[b] = 0.25 * curPower[l] + 0.5 * curPower[b] + 0.25 * curPower[r];
    }
    gainForFrame(smoothPow, profile, gain, params, state, smoothState, prevPower, maskCtx, x, sampleRate, n);
    for (let b = 0; b < bins; b++) gainSum[b] += smoothState[b];
    frameCount++;

    if (shortGains && f < shortGains.length) {
      const sg = shortGains[f];
      const crossoverLo = 2000, crossoverHi = 5000;
      for (let b = 0; b < bins; b++) {
        const freq = b * sampleRate / n;
        if (freq <= crossoverLo) continue;
        const t = Math.min(1, (freq - crossoverLo) / (crossoverHi - crossoverLo));
        const sb = Math.min(sg.length - 1, Math.round(b * (sg.length - 1) / (bins - 1)));
        gain[b] = gain[b] * (1 - t) + sg[sb] * t;
      }
    }

    for (let b = 0; b < bins; b++) {
      re[b] *= gain[b];
      im[b] *= gain[b];
      if (b > 0 && b < n / 2) {
        re[n - b] *= gain[b];
        im[n - b] *= gain[b];
      }
    }
    // zero the Nyquist imaginary part (real signal)
    im[0] = 0;
    if (n % 2 === 0) im[n / 2] = 0;
    ifft(re, im, p);

    for (let i = 0; i < n; i++) {
      const s = f * hop + i;
      if (s >= total) break;
      out[s] += re[i] * win[i];
      wsum[s] += win[i] * win[i];
    }
  }

  // normalise overlap-add and trim the pad
  const y = new Float32Array(x.length);
  const residual = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = out[i + pad] / Math.max(wsum[i + pad], 1e-8);
    y[i] = v;
    residual[i] = x[i] - v;
  }
  const avgGain = new Float32Array(bins);
  for (let b = 0; b < bins; b++) avgGain[b] = gainSum[b] / Math.max(1, frameCount);
  return { out: y, residual, gain: avgGain };
}

/** Compute gain frames at a second FFT size, for the multires blend. */
export function gainFrames(x, sampleRate, params, profile, fftSize) {
  const n = fftSize;
  const hop = n >> 2;
  const win = hann(n);
  const p = plan(n);
  const bins = n / 2 + 1;
  const pad = n;
  const total = x.length + 2 * pad;
  const frames = Math.ceil(total / hop);
  const out = new Array(frames);
  const tmpPower = new Float32Array(bins);
  const gain = new Float32Array(bins);
  const state = new Float32Array(bins).fill(1);
  const smoothState = new Float32Array(bins).fill(1);
  const prevPower = new Float32Array(bins);
  const smoothPow = new Float32Array(bins);
  const maskCtx = params.masking > 0 ? barkBands(n, sampleRate) : null;
  const re = new Float64Array(n), im = new Float64Array(n);

  for (let f = 0; f < frames; f++) {
    const start = f * hop - pad;
    for (let i = 0; i < n; i++) {
      const s = start + i;
      re[i] = (s >= 0 && s < x.length ? x[s] : 0) * win[i];
      im[i] = 0;
    }
    fft(re, im, p);
    for (let b = 0; b < bins; b++) tmpPower[b] = re[b] * re[b] + im[b] * im[b];
    for (let b = 0; b < bins; b++) {
      const l = Math.max(0, b - 1), r = Math.min(bins - 1, b + 1);
      smoothPow[b] = 0.25 * tmpPower[l] + 0.5 * tmpPower[b] + 0.25 * tmpPower[r];
    }
    gainForFrame(smoothPow, profile, gain, params, state, smoothState, prevPower, maskCtx, x, sampleRate, n);
    for (let b = 0; b < bins; b++) gainSum[b] += smoothState[b];
    frameCount++;
    out[f] = Float32Array.from(smoothState);
  }
  return out;
}

/** Process all channels. */
export function denoise(channels, sampleRate, params, learned, selection = null) {
  const { profile, fftSize } = learned;
  const results = [];
  let short = null;
  if (params.multires) {
    const n2 = Math.max(512, fftSize >> 1);
    short = channels.map((x, ch) => {
      const p2 = resampleProfile(profile[ch], fftSize, n2);
      return gainFrames(x, sampleRate, params, p2, n2);
    });
  }
  for (let ch = 0; ch < channels.length; ch++) {
    const r = denoiseChannel(channels[ch], sampleRate, params, profile[ch], fftSize, {
      multires: params.multires,
      shortGains: short ? short[ch] : null,
    });
    results.push(r);
  }
  return {
    out: results.map(r => r.out),
    residual: results.map(r => r.residual),
    gains: results.map(r => r.gain),
  };
}
