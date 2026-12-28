/** Reads a recording, compressed or not. */
export async function load(path: string) {
  if (await Bun.file(path).exists()) return new Uint8Array(await Bun.file(path).arrayBuffer());
  return Bun.gunzipSync(new Uint8Array(await Bun.file(`${path}.gz`).arrayBuffer()));
}

export function decode(raw: Uint8Array, center: number, rate: number, maxBlocks = 200) {
  const n = raw.length >> 1, N = 4096, psd = new Float64Array(N), blocks = Math.min(maxBlocks, Math.floor(n / N));
  let clip = 0; for (const v of raw) if (v === 0 || v === 255) clip++;
  for (let b = 0; b < blocks; b++) { const o = Math.floor(b * (n - N) / blocks), re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); re[i] = (raw[2 * (o + i)] - 127.5) * w; im[i] = (raw[2 * (o + i) + 1] - 127.5) * w; }
    fft(re, im, N); for (let i = 0; i < N; i++) psd[i] += re[i] ** 2 + im[i] ** 2; }
  const hz = (i: number) => center + (i < N / 2 ? i : i - N) * rate / N;
  const band = [...psd.keys()].filter(i => hz(i) > 26.9e6 && hz(i) < 27.35e6).sort((a, b) => psd[b] - psd[a]);
  const peak = band[0], freq = hz(peak), snr = 10 * Math.log10(psd[peak] / psd[band[band.length >> 1]]), clipped = 100 * clip / raw.length;
  const D = Math.round(rate / 32000), env = new Float64Array(Math.floor(n / D)), w = -2 * Math.PI * (freq - center) / rate;
  for (let k = 0; k < env.length; k++) { let a = 0, b = 0; for (let i = k * D; i < (k + 1) * D; i++) {
    const I = raw[2 * i] - 127.5, Q = raw[2 * i + 1] - 127.5, x = Math.cos(w * i), y = Math.sin(w * i); a += I * x - Q * y; b += I * y + Q * x; } env[k] = Math.hypot(a, b) / D; }
  const s = [...env].sort((a, b) => a - b), lo = s[Math.floor(s.length * .05)], hi = s[Math.floor(s.length * .95)], th = (lo + hi) / 2;
  const base = { freq, snr, clipped, lo, hi, heard: snr > 15 && hi > 1, keyed: false, pulses: null as number | null, agree: 0, on: "", off: "", counts: "" };
  if (!base.heard || hi < 3 * lo) return base;
  const ms = D / rate * 1000, on: number[] = [], off: number[] = []; let st = env[0] > th, len = 0, first = true;
  for (const e of env) { const v = e > th; if (v === st) len++; else { if (!first) (st ? on : off).push(len * ms); first = false; st = v; len = 1; } }
  if (on.length < 20) return base;
  const top = (a: (number | string)[], k: number) => { const m = new Map<number | string, number>(); for (const v of a) m.set(v, (m.get(v) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]).slice(0, k); };
  const hist = (a: number[]) => top(a.map(v => v.toFixed(1) + "ms"), 6).map(([k, v]) => `${k} x${v}`).join(", ");
  const so = [...on].sort((a, b) => a - b), cut = (so[Math.floor(so.length * .1)] + so[Math.floor(so.length * .98)]) / 2;
  const groups: number[] = []; let shorts = 0, started = false;
  for (const v of on) if (v > cut) { if (shorts && started) groups.push(shorts); shorts = 0; started = true; } else shorts++;
  const c = top(groups, 4);
  return { ...base, keyed: true, pulses: c.length ? +c[0][0] : null, agree: c.length ? c[0][1] / groups.length : 0, on: hist(on), off: hist(off), counts: c.map(([k, v]) => `${k} x${v}`).join(", ") };
}
function fft(re: Float64Array, im: Float64Array, N: number) {
  for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= N; len <<= 1) for (let k = 0; k < len / 2; k++) { const a = -2 * Math.PI * k / len, cr = Math.cos(a), ci = Math.sin(a);
    for (let p = k; p < N; p += len) { const q = p + len / 2, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr; re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti; } }
}
