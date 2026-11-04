# Design notes

## What this is

A lab instrument, not a product page. The person using it is trying to hear a
difference, see where the gain went, and understand which control caused it.
The layout follows that task:

1. Load or drop audio.
2. Select a noise-only region (or accept auto).
3. Learn + process.
4. A/B original, denoised, residual.
5. Read the response curve when something sounds wrong.

That is the reading order: left to right, top to bottom. The spectrogram is the
primary surface, the controls are the secondary rail, and the transport is the
action row directly under the display.

## Layout

- Two columns at ≥ 1001 px: a sticky stage on the left (file bar, spectrogram,
  waveform, selection, transport) and a scrolling controls rail at 340 px.
- Below 1000 px the rail becomes two columns under the stage; below 640 px it
  is one column.
- Spacing is a 4 px scale, but the useful steps are 8/12/16/24. Panels are
  separated by 16 px, rows inside a panel by 10–12 px. There is no repeated
  “card” grid; the rail is a stack of related groups.
- The stage has no nested cards: file bar, display panel and transport are
  three distinct bands. Depth is one border and one subtle gradient, not
  shadows.
- The spectrogram is 330 px high on desktop, 280 px at the medium breakpoint,
  220 px on phones. The waveform is a fixed 70 px strip.

## Type and colour

- Title: system serif at 19 px with slight negative tracking. It gives the lab
  an identity without a webfont.
- Section headings: 10.5 px uppercase, 0.14 em tracking, muted. Values lead,
  labels recede.
- Numeric readouts: `ui-monospace` with tabular figures so values do not jitter
  while dragging.
- One accent: teal `#5eead4`, used for the active path, the gain curve, the
  selection and primary actions. Orange `#f0a35e` is reserved for the noise
  profile. Everything else is neutral. Red only for errors.
- Background is a warm-neutral black (`#0c0f11`), not pure black. Panels are
  one step up (`#14181b`). This keeps the spectrogram's dark end from merging
  with the page.

## Display

- The spectrogram uses a log frequency axis (30 Hz–20 kHz) because voice
  harmonics and noise floor are both legible there. The colour map is
  dark → teal → amber → cream; it is a heat map, not decoration.
- The gain curve shares the dB axis with the input and the learned profile. A
  user can see that the gain is near 0 dB at 100 Hz and −18 dB at 8 kHz.
- The waveform is peak-normalised for display. The demo voice is quiet
  (−30 dBFS), so an un-normalised waveform would be a flat line. The metrics
  below the curve carry the real levels.
- The selection is a full-height translucent band, not a separate timeline.
  It is also editable through two number inputs, so the task is possible
  without a mouse.

## Interaction

- Dragging the spectrogram sets the noise region; releasing reprocesses.
- Every slider reprocesses on a 160 ms debounce. Processing is synchronous
  (~150–400 ms for 6 s of stereo); the status line changes to busy before the
  blocking work so the UI can paint.
- `Space` toggles playback; `o` / `d` / `r` switch Original / Denoised /
  Residual. The transport buttons set `aria-pressed`.
- Download writes 16-bit PCM, because the demo is a listening tool, not a
  mastering stage.

## Accessibility

- Every input has a label; the canvas has a role and an aria-label; the status
  line is `role=status` with `aria-live=polite`.
- Focus is visible on buttons, sliders, selects and the file drop target.
- The selection is not mouse-only: the start/end fields are ordinary number
  inputs.
- Colour is not the only encoding: input/profile/gain use solid vs dashed
  lines and explicit legend labels.
- Touch targets are 28–32 px high; the range thumb is 14 px.

## Rejected

- **Cloning a commercial plug-in's skin.** That would imply fidelity the
  project does not have. The grouping follows the task, not a specific product.
- **Knob-only control surface.** Twelve rotary knobs look like hardware but
  hide exact values. Sliders with mono readouts are easier to compare and to
  drive from a keyboard.
- **WebGL spectrogram.** A 2D canvas with a pre-rendered ImageData is fast
  enough for 60 s of audio and has no shader/context failure modes.
- **A Web Worker.** The longest demo render is under half a second. A worker
  would add transfer/copy complexity for no perceived gain at this size. If
  the demo grows to minutes, move `dsp.js` into a module worker.
- **Auto-play on load.** Browsers require a gesture to resume audio; the first
  sound should be a deliberate press.
- **A bit-exact claim.** The engine is its own implementation. The UI and docs
  describe behavior, not parity with any other product.

## Known UI gaps

- The right rail needs scrolling at 792 px height; the Response panel is below
  the fold on a laptop. The sticky stage mitigates this, but a collapsible
  “Advanced” group would be better on small screens.
- The waveform is blocky at 6 s / 810 px because each pixel spans many cycles.
  A min/max envelope is correct but reads as bars; an RMS fill would look
  smoother at the cost of peak information.
- The spectrogram is built from the first 60 s only. Longer files process
  fully but the display is truncated; this is not stated in the UI.
- The curve's noise-profile line is an average over the learned region, not a
  per-frame profile. It is a summary, not a diagnostic of the estimator.
