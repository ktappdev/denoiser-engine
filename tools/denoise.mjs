#!/usr/bin/env node
/**
 * Offline probe: run the denoiser over a WAV and print level metrics. This is
 * the verification half of the project.
 *
 * Usage:
 *   node tools/denoise.mjs in.wav out.wav [options]
 *   --fft 50 --reduction 12 --threshold 0 --tonal 12 --knee 1.5
 *   --smoothing 5 --release 80 --artifact 7 --whitening 5 --masking 10
 *   --mode wiener|subtract --multires --noise 0.2,0.8 --residual res.wav
 */
import { readWav, writeWav, rms, db } from './wav.mjs';
import { learnProfile, denoise, DEFAULTS } from '../demo/dsp.js';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const inPath = process.argv[2];
const outPath = process.argv[3];
if (!inPath || !outPath) {
  console.error('usage: node tools/denoise.mjs in.wav out.wav [options]');
  process.exit(2);
}

const params = {
  ...DEFAULTS,
  fftMs: Number(arg('fft', DEFAULTS.fftMs)),
  reduction: Number(arg('reduction', DEFAULTS.reduction)),
  threshold: Number(arg('threshold', DEFAULTS.threshold)),
  tonalReduction: Number(arg('tonal', DEFAULTS.tonalReduction)),
  knee: Number(arg('knee', DEFAULTS.knee)),
  smoothing: Number(arg('smoothing', DEFAULTS.smoothing)),
  releaseMs: Number(arg('release', DEFAULTS.releaseMs)),
  artifact: Number(arg('artifact', DEFAULTS.artifact)),
  whitening: Number(arg('whitening', DEFAULTS.whitening)),
  masking: Number(arg('masking', DEFAULTS.masking)),
  mode: arg('mode', DEFAULTS.mode),
  multires: Boolean(arg('multires', false)),
  noiseOnly: Boolean(arg('noise-only', false)),
};

const noise = arg('noise', null);
const selection = typeof noise === 'string' ? noise.split(',').map(Number) : null;

const t0 = performance.now();
const { channels, sampleRate, frames } = readWav(inPath);
console.log(`${inPath}: ${channels.length} ch, ${frames} frames, ${sampleRate} Hz`);
const t1 = performance.now();
const learned = learnProfile(channels, sampleRate, params, selection);
const t2 = performance.now();
const res = denoise(channels, sampleRate, params, learned);
const t3 = performance.now();

const outCh = params.noiseOnly ? res.residual : res.out;
writeWav(outPath, outCh, sampleRate);
const residualPath = arg('residual', null);
if (typeof residualPath === 'string') writeWav(residualPath, res.residual, sampleRate);

console.log(`fft ${learned.fftSize} samples (${(learned.fftSize / sampleRate * 1000).toFixed(1)} ms)`);
console.log(`profile learn ${(t2 - t1).toFixed(0)} ms, process ${(t3 - t2).toFixed(0)} ms, total ${(t3 - t0).toFixed(0)} ms`);
console.log(`rms in ${db(rms(channels)).toFixed(2)} dBFS, out ${db(rms(outCh)).toFixed(2)} dBFS, delta ${(db(rms(outCh)) - db(rms(channels))).toFixed(2)} dB`);
