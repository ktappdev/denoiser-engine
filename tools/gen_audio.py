"""Generate deterministic test signals for the denoiser lab."""
import wave, struct, math, random, sys, os

SR = 48000


def write(path, frames, sr=SR):
    with wave.open(path, 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(3)
        w.setframerate(sr)
        for s in frames:
            s = max(-1.0, min(1.0, s))
            b = struct.pack('<i', int(s * 8388607))[:3]
            w.writeframesraw(b + b)
    print(path, len(frames) / sr, 's')


def tone(dur=4.0, f=1000, amp=0.1):
    return [amp * math.sin(2 * math.pi * f * i / SR) for i in range(int(dur * SR))]


def white(dur=4.0, amp=0.02):
    r = random.Random(1)
    return [r.uniform(-1, 1) * amp for _ in range(int(dur * SR))]


def pink(dur=4.0, amp=1.0, seed=1):
    r = random.Random(seed)
    b = [0.0, 0.0, 0.0]
    out = []
    for _ in range(int(dur * SR)):
        w = r.uniform(-1, 1)
        b[0] = 0.99765 * b[0] + w * 0.0990460
        b[1] = 0.96300 * b[1] + w * 0.2965164
        b[2] = 0.57000 * b[2] + w * 1.0526913
        out.append((b[0] + b[1] + b[2] + w * 0.1848) * 0.10 * amp)
    return out


def voice(dur=6.0):
    """Harmonic 'voice' with pauses over a low noise bed."""
    r = random.Random(5)
    out = []
    for i in range(int(dur * SR)):
        t = i / SR
        s = 0.003 * r.uniform(-1, 1)
        # phrases: 0.5-1.7, 2.0-3.4, 3.8-5.2
        for a, b in ((0.5, 1.7), (2.0, 3.4), (3.8, 5.2)):
            if a < t < b:
                env = min(1, (t - a) * 20) * min(1, (b - t) * 20)
                f0 = 120 + 8 * math.sin(2 * math.pi * 3 * t)
                v = sum((0.35 / k) * math.sin(2 * math.pi * f0 * k * t) for k in range(1, 8))
                s += 0.12 * env * v
        out.append(s)
    return out


if __name__ == '__main__':
    outdir = sys.argv[1] if len(sys.argv) > 1 else 'audio'
    os.makedirs(outdir, exist_ok=True)
    write(f'{outdir}/tone_1k.wav', tone())
    write(f'{outdir}/white_40.wav', white(amp=0.02))
    write(f'{outdir}/pink_40.wav', pink(amp=0.4))
    write(f'{outdir}/voice.wav', voice())
