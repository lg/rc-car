// Usage: bun faint.ts <file.iq> <hz>. Looks for a weak steady carrier: long averages, 20 Hz wide, during sending and before it.
import { load } from "./decode";
const RATE = 1024000, C = 27400000, raw = await load(process.argv[2]!), f = +process.argv[3]!, D = 128, n = raw.length >> 1, m = Math.floor(n / D);
const I = new Float64Array(m), Q = new Float64Array(m), w = -2 * Math.PI * (f - C) / RATE;
for (let k = 0; k < m; k++) for (let i = k * D; i < (k + 1) * D; i++) { const a = raw[2 * i]! - 127.5, b = raw[2 * i + 1]! - 127.5, x = Math.cos(w * i), y = Math.sin(w * i); I[k] += a * x - b * y; Q[k] += a * y + b * x; }
const fs = RATE / D, L = fs * .05 | 0; // 50 ms pieces
const scan = (from: number, to: number) => { const out: [number, number][] = []; for (let h = -3000; h <= 3000; h += 10) { let p = 0, c = 0; for (let s = from * fs | 0; s + L < to * fs; s += L, c++) { let x = 0, y = 0; for (let k = 0; k < L; k++) { const t = -2 * Math.PI * h * k / fs, cc = Math.cos(t), ss = Math.sin(t); x += I[s + k]! * cc - Q[s + k]! * ss; y += I[s + k]! * ss + Q[s + k]! * cc; } p += x * x + y * y; } out.push([h, p / c]); } const mid = [...out].sort((a, b) => a[1] - b[1])[out.length >> 1]![1], top = out.reduce((a, b) => b[1] > a[1] ? b : a); return `peak ${((f + top[0]) / 1e6).toFixed(5)} MHz, ${(10 * Math.log10(top[1] / mid)).toFixed(1)} dB over its surroundings`; };
const T = n / RATE; console.log("before sending:", scan(0, .8)); console.log("while sending: ", scan(T * .55, T * .85));
