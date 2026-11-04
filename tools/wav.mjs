/** Minimal WAV reader/writer for the lab. Float32 output. */
import fs from 'node:fs';

export function readWav(path) {
  const b = fs.readFileSync(path);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE')
    throw new Error('not a WAV');
  let off = 12, fmt = 0, ch = 0, bits = 0, rate = 0, dataOff = 0, dataLen = 0;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      fmt = b.readUInt16LE(off + 8);
      ch = b.readUInt16LE(off + 10);
      rate = b.readUInt32LE(off + 12);
      bits = b.readUInt16LE(off + 22);
    } else if (id === 'data') {
      dataOff = off + 8;
      dataLen = Math.min(size, b.length - dataOff);
    }
    off += 8 + ((size + 1) & ~1);
  }
  if (!dataOff || !ch) throw new Error('missing fmt/data');
  const bytes = bits / 8;
  const frames = Math.floor(dataLen / (bytes * ch));
  const channels = Array.from({ length: ch }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < ch; c++) {
      const p = dataOff + (i * ch + c) * bytes;
      let v;
      if (fmt === 3 && bits === 32) v = b.readFloatLE(p);
      else if (bits === 16) v = b.readInt16LE(p) / 32768;
      else if (bits === 24) {
        let x = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16);
        if (x & 0x800000) x -= 0x1000000;
        v = x / 8388608;
      } else if (bits === 32) v = b.readInt32LE(p) / 2147483648;
      else throw new Error(`unsupported bits ${bits}`);
      channels[c][i] = v;
    }
  }
  return { channels, sampleRate: rate, frames, bits, format: fmt };
}

export function writeWav(path, channels, sampleRate) {
  const ch = channels.length;
  const frames = channels[0].length;
  const dataLen = frames * ch * 4;
  const b = Buffer.alloc(44 + dataLen);
  b.write('RIFF', 0); b.writeUInt32LE(36 + dataLen, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(ch, 22);
  b.writeUInt32LE(sampleRate, 24); b.writeUInt32LE(sampleRate * ch * 4, 28);
  b.writeUInt16LE(ch * 4, 32); b.writeUInt16LE(32, 34);
  b.write('data', 36); b.writeUInt32LE(dataLen, 40);
  let p = 44;
  for (let i = 0; i < frames; i++) for (let c = 0; c < ch; c++) {
    b.writeFloatLE(channels[c][i], p); p += 4;
  }
  fs.writeFileSync(path, b);
}

export function rms(channels) {
  let s = 0, n = 0;
  for (const ch of channels) { for (const v of ch) s += v * v; n += ch.length; }
  return Math.sqrt(s / n);
}

export function db(x) { return 20 * Math.log10(x + 1e-12); }
