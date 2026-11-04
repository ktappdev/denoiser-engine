# Denoiser Engine

A self-contained spectral noise reducer. Pure JavaScript DSP, a browser lab,
and a Node CLI. No native plug-ins, model files, network calls or services.

- **Demo:** open `demo/standalone.html` directly, or serve the repo and open `/demo/`.
- **CLI:** `node tools/denoise.mjs in.wav out.wav --noise 0,0.45`
- **DSP:** `demo/dsp.js` — the same code powers the browser and the CLI.

## Quick start

### No server

```bash
open demo/standalone.html
```

That file embeds the CSS, both JS modules and the demo audio. It runs from
`file://`. Click **Load demo voice**, then A/B Original / Denoised / Residual.

### Served (source version)

```bash
python3 -m http.server 8765
# http://localhost:8765/demo/
```

The served version uses ES modules, so it needs a static host. Any static host
works. `file://` will block module imports; use the standalone file for that.

### CLI

```bash
node tools/denoise.mjs audio/voice.wav /tmp/voice-clean.wav --noise 0,0.45 --reduction 24
node tools/denoise.mjs audio/white_40.wav /tmp/white-clean.wav --reduction 18
```

Useful options:

```
--fft 50          window in ms: 6, 12, 25, 50, 100, 200, 400
--reduction 24    nominal reduction in dB (0–40)
--threshold 0     noise threshold, -6…+6 dB
--tonal 12        tonal reduction limit
--knee 1.5        gain-curve knee
--smoothing 5     spectral gain smoothing
--release 80      release time in ms
--artifact 7      spectral floor / anti-musical-noise
--whitening 5     leave some residual noise
--masking 10      Bark-scale psychoacoustic masking
--mode wiener|subtract
--multires        blend gains from a half-size window above 2–5 kHz
--noise-only      write the removed signal instead
--noise a,b       noise-only region in seconds; omit for quietest frames
--residual out.wav
```

## How it works

```
input
  → STFT (Hann, 75 % overlap)
  → per-bin power
      → noise profile (selection or quietest frames)
      → threshold + reduction cap
      → decision-directed Wiener gain
      → Bark masking / tonal protection
      → knee + spectral + temporal smoothing
  → ISTFT overlap-add
  → output / residual
```

- **Profile:** mean power over a selected noise-only region, or the quietest
  40 % of frames with a bias correction. Smoothed over ~1/6 octave.
- **Gain:** `sqrt(prior / (1 + prior))` with a decision-directed a priori SNR
  (0.98 previous estimate, 0.02 current excess). The alternative mode is
  over-subtracted power subtraction.
- **Masking:** only signal above the noise floor spreads across Bark bands;
  noise below a masker is left alone.
- **Time:** 5 ms attack, adjustable release, per-bin.
- **Artifact control:** raises the spectral floor and widens smoothing, trading
  noise reduction for fewer “musical noise” birdies.
- **Multi-resolution:** a second gain pass at half the window, blended above
  2–5 kHz.

The defaults are chosen so a noisy voice track loses ~17 dB of noise floor
while the speech level stays within ~0–1 dB. The reduction slider is nominal,
not a hard cap; the actual attenuation depends on how far each bin sits above
the learned noise.

## Project layout

```
demo/
  standalone.html     single-file build (generated, committed for convenience)
  index.html          source UI
  styles.css
  app.js              drawing, selection, playback, WAV export
  dsp.js              the DSP core; no DOM, no dependencies
tools/
  denoise.mjs         offline CLI
  wav.mjs             WAV read/write
  build-standalone.mjs
  gen_audio.py        regenerate the synthetic test audio
  compare_spectra.py  band-gain comparison (needs NumPy)
audio/                synthetic test signals + demo voice
notes/                measurements and algorithm notes
```

## Development

```bash
# regenerate the synthetic audio
python3 tools/gen_audio.py audio

# rebuild the single-file demo after editing demo/*
node tools/build-standalone.mjs

# optional: spectral comparison tool
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python tools/compare_spectra.py in.wav out.wav
```

There are no runtime dependencies. The CLI needs Node 18+; the browser needs a
modern browser with Web Audio and Canvas.

## Limits

- It is a classical STFT denoiser, not a learned/ML source separator.
- Auto-profile works best when the recording has pauses; select a noise-only
  region for a reliable profile.
- Strong stationary tones can be learned as noise if the file has no
  noise-only region. That is expected, not a bug.
- The spectrogram display covers the first 60 s of long files; processing still
  covers the whole file.
- Not bit-accurate to any commercial plug-in; it is its own implementation.
