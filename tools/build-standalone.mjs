#!/usr/bin/env node
/**
 * Build demo/standalone.html: one file, no server, no dependencies.
 * Inlines CSS, the DSP module, the UI module and the demo audio.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const b64 = (p) => fs.readFileSync(path.join(root, p)).toString('base64');

let html = read('demo/index.html');
const css = read('demo/styles.css');
const dsp = read('demo/dsp.js').replace(/^export\s+/gm, '');
let app = read('demo/app.js').replace(/import\s*\{[\s\S]*?\}\s*from\s*'\.\/dsp\.js';\s*/, '');
app = app.replace("href=\"../NOTES.md\"", "href=\"#\" data-standalone=\"notes\"");

const demo = b64('audio/voice.wav');

html = html.replace('<link rel="stylesheet" href="styles.css">', `<style>\n${css}\n</style>`);
html = html.replace(
  '<script type="module" src="app.js"></script>',
  `<script>
  window.__DEMO_WAV = "data:audio/wav;base64,${demo}";
</script>
<script type="module">
${dsp}
${app}
</script>`
);
html = html.replace('<title>', '<title>standalone — ');
fs.writeFileSync(path.join(root, 'demo/standalone.html'), html);
const kb = (fs.statSync(path.join(root, 'demo/standalone.html')).size / 1024).toFixed(0);
console.log(`demo/standalone.html — ${kb} KB (audio embedded, no server needed)`);
