# Algorithm notes

The engine is a classical short-time spectral denoiser. This file records the
choices that are easy to lose when reading the code.

## 1. Analysis

- Hann window, 75 % overlap (`hop = N/4`).
- Zero padding of one window on each side so the first and last frames are
  complete.
- Window sum-of-squares normalisation in the overlap-add, so a unity gain
  reconstructs the input.
- The requested window in milliseconds is mapped to the largest power of two
  below the target, with a 512-sample floor. At 48 kHz:

| setting | samples | time |
|---:|---:|---:|
| 6 ms | 512 | 10.7 ms |
| 12 ms | 1024 | 21.3 ms |
| 25 ms | 1024 | 21.3 ms |
| 50 ms | 2048 | 42.7 ms |
| 100 ms | 4096 | 85.3 ms |
| 200 ms | 8192 | 170.7 ms |
| 400 ms | 16384 | 341.3 ms |

The mapping is deliberate: short settings trade frequency resolution for time
resolution, and the largest useful window is bounded.

## 2. Noise profile

`learnProfile` produces one profile per channel.

- **Selection:** average power per bin over the frames in the selected time
  range. This is the reliable mode.
- **Auto:** sort frames by total power, average the quietest 40 %, then add
  3 dB. The correction compensates the downward bias of picking quiet frames.
- **Smoothing:** moving average over ~1/6 octave (4 % of the bin index,
  minimum one bin), which removes periodogram speckle without smearing the
  overall tilt.

The profile is a power spectrum, not a level in dB. Gains compare it directly
with the current frame's power.

## 3. Gain rule

For each bin:

```
post   = signalPower / (noisePower * threshold)
priori = 0.98 * (prevGain² * prevSignal / noisePower)
       + 0.02 * max(post - 1, 0)
gain   = sqrt(priori / (1 + priori))
```

This is a decision-directed Wiener estimator. The 0.98 term carries the
previous clean estimate forward; the 0.02 term lets a new transient in. Without
it, an instantaneous per-bin gate chatters on every noisy periodogram and
produces musical noise.

The alternative `subtract` mode uses:

```
gain = sqrt(max(0, 1 - overSub / max(priori, eps)))
overSub = 1.5 - knee * 0.05
```

Both modes are capped by `10^(-reduction/20)`.

## 4. Soft knee

The gain is capped by a smooth curve that opens over roughly `2 × knee` dB:

```
t   = clamp(10·log10(post) / (2·knee), 0, 1)
cap = minGain + (1 - minGain) · smoothstep(t)
gain = min(gain, cap)
```

A wider knee opens more slowly and leaves a softer edge. On stationary noise
the effect is small; on speech transients it is audible.

## 5. Masking

- Bins are grouped into 64 Bark bands.
- Only signal **above the noise floor** contributes to the masker estimate
  (`max(0, power - 4·noise)`).
- The masker is spread across bands with a simple asymmetric kernel:
  −24 dB/Bark upward, −12 dB/Bark downward.
- The mask threshold is attenuated by `6 + masking` dB.
- If the noise in a bin sits under the local mask threshold, the gain is raised
  toward 1. That leaves inaudible noise alone instead of gating it.

Using the raw noisy spectrum as the masker would make steady noise mask
itself and defeat the denoiser. That was the main implementation trap.

## 6. Tonality

A bin is treated as tonal when its power is more than 3× the average of its
neighbours and more than 3× the noise. Tonal bins are floored at the tonal
reduction limit, so harmonics are not chewed up by a broadband gate.

## 7. Time and frequency smoothing

- Target gains are smoothed across frequency with a box kernel whose width
  comes from `smoothing` and `artifact`.
- A per-bin one-pole smoother follows the target: 5 ms attack, `release`
  (5–350 ms) release. A decreasing gain uses attack; an increasing gain uses
  release.
- The state is per bin and per channel, so a tone that stops does not leave a
  hole in the next frame.

## 8. Artifact control and whitening

- **Artifact:** raises the spectral floor by up to `0.004 × artifact` and widens
  the frequency smoothing. Higher values = fewer birdies, slightly more noise.
- **Whitening:** blends `(1 - gain) × 0.10 × whitening/10` back into the gain,
  i.e. deliberately leaves a little noise. This avoids the “underwater” sound
  of an over-gated result.

## 9. Multi-resolution

When enabled:

1. Learn a second profile at half the window size (linear resample of the
   profile).
2. Run a gain-only pass at the half window (`gainFrames`), no ISTFT.
3. In the main pass, use the long-window gain below 2 kHz, the short-window gain
   above 5 kHz, and a linear blend in between.
4. Synthesise once at the main window size.

This gives better time resolution for high-frequency transients without
doubling the overlap-add work.

## 10. Residual

`residual = input - output` in the time domain. “Output noise only” returns the
residual; the UI's Residual button plays it. This is useful for hearing exactly
what was removed, and for checking that speech is not in the residual.

## 11. Measured behavior

Synthetic voice, 48 kHz, selection 0–0.45 s, reduction 24:

| region | input | output | change |
|---|---:|---:|---:|
| noise only, 0–0.45 s | −55.2 dBFS | −72.6 dBFS | −17.4 dB |
| speech, 0.7–1.6 s | −28.4 dBFS | −28.4 dBFS | 0.0 dB |
| speech, 2.2–3.2 s | −28.7 dBFS | −28.7 dBFS | 0.0 dB |

White noise at −39 dBFS with reduction 18: −15.4 dB flat.
Pink noise with reduction 18: −15.4 dB flat (the profile is learned from the
same noise).
A 1 kHz tone with no noise-only region is learned as noise and removed; select
a silent region or use a file with a noise-only intro for tonal material.

## 12. Verification

```bash
node tools/denoise.mjs audio/voice.wav /tmp/voice.wav --noise 0,0.45 --reduction 24
python3 tools/compare_spectra.py audio/voice.wav /tmp/voice.wav
```

`compare_spectra.py` needs NumPy (`requirements.txt`). The DSP and CLI do not.

## 13. Known limits

- Classical estimator, not a learned source separator.
- Auto-profile is biased on material with no quiet frames.
- Strong stationary tones in a noise-free file are indistinguishable from
  noise without a selection.
- The reduction number is nominal; actual attenuation depends on the local SNR.
- Multires is a gain blend, not two fully synthesised resolutions.
- No adaptive learning, synthesis or enhancement stages are implemented.
