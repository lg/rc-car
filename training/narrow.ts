// Usage: bun narrow.ts <file.iq> <hz>. Counts pulses of a weak but steady carrier (the ESP32's) in a 4 kHz wide channel.
import { load } from "./decode";
const RATE = 1024000, C = 27400000, raw = await load(process.argv[2]!), D = 32, m = (raw.length >> 1) / D | 0, w = -2 * Math.PI * (+process.argv[3]! - C) / RATE;
const I = new Float64Array(m), Q = new Float64Array(m), L = 8, p = new Float64Array(m);
for (let k = 0; k < m; k++) for (let i = k * D; i < (k + 1) * D; i++) { const a = raw[2 * i]! - 127.5, b = raw[2 * i + 1]! - 127.5, x = Math.cos(w * i), y = Math.sin(w * i); I[k] += a * x - b * y; Q[k] += a * y + b * x; }
for (let k = L, x = 0, y = 0; k < m; k++) { x += I[k]! - I[k - L]!; y += Q[k]! - Q[k - L]!; p[k] = Math.hypot(x, y); }
const s = Float64Array.from(p).sort(), lo = s[m * .15 | 0]!, hi = s[m * .85 | 0]!, ms = D / RATE * 1000, runs: [boolean, number][] = [];
let st = false, len = 0; for (const v of p) { const n = st ? v > lo + (hi - lo) * .4 : v > lo + (hi - lo) * .6; if (n === st) len++; else { const q = runs.at(-1); if (q && len * ms < .15) { q[1] += len; } else if (q && q[0] === st) q[1] += len; else runs.push([st, len]); st = n; len = 1; } }
const c = new Map<string, number>(), T: number[] = [], S: number[] = [], O: number[] = []; let a = 0, b = 0, f = 0; for (const [v, l] of runs.slice(1)) if (!v) O.push(l * ms); else if (l * ms > 1) { T.push(l * ms); if (b) { if (f++) c.set(`${a}+${b}`, (c.get(`${a}+${b}`) ?? 0) + 1); a = b = 0; } a++; } else { S.push(l * ms); b++; }
const med = (x: number[]) => x.sort((g, h) => g - h)[x.length >> 1]?.toFixed(3);
console.log(`${[...c].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([k, v]) => `${k} x${v}`).join(", ")} of ${f - 1} | long ${med(T)} short ${med(S)} off ${med(O)} ms | on/off level ${(hi / lo).toFixed(1)}`);
