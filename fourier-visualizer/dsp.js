// MDCT-based "sine tone" decomposition.
// Each slice of 2N samples (sine-windowed, hop N) becomes N signed tone levels.
// Keeping every tone and overlap-adding the inverse rebuilds the signal exactly.
(function (root) {
  'use strict';

  function makeFFT(n) {
    const levels = Math.log2(n) | 0;
    if (1 << levels !== n) throw new Error('FFT size must be a power of 2');
    const rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < levels; b++) r |= ((i >>> b) & 1) << (levels - 1 - b);
      rev[i] = r;
    }
    const cosT = new Float64Array(n / 2), sinT = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      cosT[i] = Math.cos((2 * Math.PI * i) / n);
      sinT[i] = Math.sin((2 * Math.PI * i) / n);
    }
    // In-place radix-2. sign = -1 forward, +1 inverse (unnormalised).
    return function fft(re, im, sign) {
      for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (j > i) {
          let t = re[i]; re[i] = re[j]; re[j] = t;
          t = im[i]; im[i] = im[j]; im[j] = t;
        }
      }
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >>> 1, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const wr = cosT[k], wi = sign * sinT[k];
            const l = j + half;
            const tr = re[l] * wr - im[l] * wi;
            const ti = re[l] * wi + im[l] * wr;
            re[l] = re[j] - tr; im[l] = im[j] - ti;
            re[j] += tr; im[j] += ti;
          }
        }
      }
    };
  }

  function createMDCT(N) {
    const M = 2 * N;
    const fft = makeFFT(M);
    const n0 = 0.5 + N / 2;
    const win = new Float64Array(M);
    for (let n = 0; n < M; n++) win[n] = Math.sin((Math.PI * (n + 0.5)) / M);
    const preC = new Float64Array(M), preS = new Float64Array(M);
    const outC = new Float64Array(M), outS = new Float64Array(M);
    for (let n = 0; n < M; n++) {
      preC[n] = Math.cos((-Math.PI * n) / M); preS[n] = Math.sin((-Math.PI * n) / M);
      outC[n] = Math.cos((Math.PI * (n + n0)) / M); outS[n] = Math.sin((Math.PI * (n + n0)) / M);
    }
    const postC = new Float64Array(N), postS = new Float64Array(N);
    const inC = new Float64Array(N), inS = new Float64Array(N);
    for (let k = 0; k < N; k++) {
      postC[k] = Math.cos((-Math.PI * n0 * (k + 0.5)) / N); postS[k] = Math.sin((-Math.PI * n0 * (k + 0.5)) / N);
      inC[k] = Math.cos((Math.PI * n0 * k) / N); inS[k] = Math.sin((Math.PI * n0 * k) / N);
    }
    const re = new Float64Array(M), im = new Float64Array(M);
    const scale = 2 / N; // inverse scale so that windowed overlap-add is exact

    // x: source samples, start: index of the slice's first sample (may be < 0).
    function forward(x, start, out, outOff) {
      const len = x.length;
      for (let n = 0; n < M; n++) {
        const i = start + n;
        const v = i >= 0 && i < len ? x[i] * win[n] : 0;
        re[n] = v * preC[n]; im[n] = v * preS[n];
      }
      fft(re, im, -1);
      for (let k = 0; k < N; k++) out[outOff + k] = re[k] * postC[k] - im[k] * postS[k];
    }

    // Adds the windowed inverse of X[off..off+N) (masked by keep(k) if given) into y at start.
    function inverseAdd(X, off, y, start, thr) {
      for (let k = 0; k < N; k++) {
        const v = X[off + k];
        const keep = thr === undefined || Math.abs(v) >= thr;
        re[k] = keep ? v * inC[k] : 0; im[k] = keep ? v * inS[k] : 0;
      }
      for (let k = N; k < M; k++) { re[k] = 0; im[k] = 0; }
      fft(re, im, 1);
      const len = y.length;
      for (let n = 0; n < M; n++) {
        const i = start + n;
        if (i < 0 || i >= len) continue;
        y[i] += (re[n] * outC[n] - im[n] * outS[n]) * win[n] * scale;
      }
    }

    // One tone's windowed waveform over the slice (2N samples).
    function toneWave(k, level, out) {
      for (let n = 0; n < M; n++) {
        out[n] = level * scale * win[n] * Math.cos((Math.PI / N) * (n + n0) * (k + 0.5));
      }
      return out;
    }

    return { N, M, win, forward, inverseAdd, toneWave, scale };
  }

  // Value of the K-th largest |a[off..off+n)| (K >= 1). Uses a scratch buffer.
  function kthLargestAbs(a, off, n, K, scratch) {
    if (K >= n) {
      let m = Infinity;
      for (let i = 0; i < n; i++) { const v = Math.abs(a[off + i]); if (v < m) m = v; }
      return m;
    }
    for (let i = 0; i < n; i++) scratch[i] = Math.abs(a[off + i]);
    let lo = 0, hi = n - 1;
    const target = K - 1; // index in descending order
    while (lo < hi) {
      const pivot = scratch[(lo + hi) >>> 1];
      let i = lo, j = hi;
      while (i <= j) {
        while (scratch[i] > pivot) i++;
        while (scratch[j] < pivot) j--;
        if (i <= j) { const t = scratch[i]; scratch[i] = scratch[j]; scratch[j] = t; i++; j--; }
      }
      if (target <= j) hi = j; else if (target >= i) lo = i; else break;
    }
    return scratch[target];
  }

  root.DSP = { makeFFT, createMDCT, kthLargestAbs };
  if (typeof module !== 'undefined') module.exports = root.DSP;
})(typeof window !== 'undefined' ? window : globalThis);
