"""Spectral comparison of two WAV files: band energies, STFT difference, correlation."""
import sys, wave, numpy as np


def read_wav(path):
    w = wave.open(path, 'rb')
    ch, sw, sr, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
    raw = w.readframes(n)
    w.close()
    if sw == 3:
        a = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3).astype(np.int32)
        x = (a[:, 0] | a[:, 1] << 8 | a[:, 2] << 16)
        x = np.where(x & 0x800000, x - 0x1000000, x) / 8388608.0
    elif sw == 2:
        x = np.frombuffer(raw, dtype='<i2') / 32768.0
    elif sw == 4:
        x = np.frombuffer(raw, dtype='<f4')
    else:
        raise ValueError(sw)
    return x.reshape(-1, ch).astype(np.float64), sr


def stft(x, n=2048, hop=512):
    win = np.hanning(n)
    frames = 1 + (len(x) - n) // hop
    out = np.empty((frames, n // 2 + 1), dtype=np.complex128)
    for i in range(frames):
        out[i] = np.fft.rfft(x[i * hop:i * hop + n] * win)
    return out


def main(a_path, b_path):
    a, sr = read_wav(a_path)
    b, _ = read_wav(b_path)
    n = min(len(a), len(b))
    a, b = a[:n], b[:n]
    if a.shape[1] != b.shape[1]:
        b = np.repeat(b[:, :1], a.shape[1], axis=1)
    print(f'{a_path}: {a.shape} {sr} Hz   {b_path}: {b.shape}')
    for c in range(a.shape[1]):
        x, y = a[:, c], b[:, c]
        corr = np.corrcoef(x, y)[0, 1]
        print(f'ch{c}: rms in {20*np.log10(np.sqrt(np.mean(x**2))+1e-12):.2f} dBFS '
              f'out {20*np.log10(np.sqrt(np.mean(y**2))+1e-12):.2f} dBFS corr {corr:.6f}')
    # STFT difference averaged over both channels
    A = np.mean([np.abs(stft(a[:, c])) for c in range(a.shape[1])], axis=0)
    B = np.mean([np.abs(stft(b[:, c])) for c in range(b.shape[1])], axis=0)
    mA = 20 * np.log10(A + 1e-12)
    mB = 20 * np.log10(B + 1e-12)
    diff = mB - mA
    freqs = np.fft.rfftfreq(2048, 1 / sr)
    print('\nband  mean_in_dB  mean_out_dB  delta_dB')
    edges = [0, 100, 300, 1000, 3000, 6000, 10000, 16000, 24000]
    for lo, hi in zip(edges, edges[1:]):
        sel = (freqs >= lo) & (freqs < hi)
        if not sel.any():
            continue
        print(f'{lo:5d}-{hi:5d}  {mA[:, sel].mean():9.2f}  {mB[:, sel].mean():10.2f}  {diff[:, sel].mean():8.2f}')
    print(f'\nmedian delta {np.median(diff):.3f} dB, p10 {np.percentile(diff,10):.2f}, p90 {np.percentile(diff,90):.2f}')
    # silence region (first 0.6 s) spectrum
    t = np.arange(n) / sr
    for label, mask in [('silence', t < 0.7), ('tone', (t > 1.0) & (t < 2.0)), ('tail', t > 2.4)]:
        x, y = a[mask, 0], b[mask, 0]
        if len(x) < 4096:
            continue
        A2 = np.abs(stft(x)).mean(0)
        B2 = np.abs(stft(y)).mean(0)
        d = 20 * np.log10((B2 + 1e-12) / (A2 + 1e-12))
        print(f'{label:8s} delta mean {d.mean():6.2f} dB  low {d[freqs<1000].mean():6.2f}  mid {d[(freqs>1000)&(freqs<6000)].mean():6.2f}  high {d[freqs>6000].mean():6.2f}')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
