// Usage: bun fold.ts <file.iq> <hz> <pulses>. Averages all frames of a move on top of each other and counts what is left.
import { load } from "./decode";
const RATE = 1024000, C = 27400000, raw = await load(process.argv[2]!), N = +process.argv[4]!, period = (4 * 2110 + N * 1055) / 1e6 * RATE, B = Math.round(period / 64), D = 32, w = -2 * Math.PI * (+process.argv[3]! - C) / RATE, n = raw.length >> 1;
const sum = new Float64Array(B), cnt = new Float64Array(B), M = 128;
for (let s = 0; s + M < n; s += D) { let x = 0, y = 0; for (let i = s; i < s + M; i++) { const a = raw[2 * i]! - 127.5, b = raw[2 * i + 1]! - 127.5, c = Math.cos(w * i), d = Math.sin(w * i); x += a * c - b * d; y += a * d + b * c; } const k = Math.floor(((s + M / 2) % period) / period * B) % B; sum[k]! += Math.hypot(x, y); cnt[k]!++; }
const e = sum.map((v, i) => v / cnt[i]!), srt = Float64Array.from(e).sort(), lo = srt[B * .1 | 0]!, hi = srt[B * .9 | 0]!, th = (lo + hi) / 2, us = period / B / RATE * 1e6;
let z = e.findIndex((v, i) => v > th && e[(i + B - 1) % B]! <= th); const on: number[] = []; let l = 0; for (let i = 0; i <= B; i++) { const v = i < B && e[(z + i) % B]! > th; if (v) l++; else { if (l) on.push(Math.round(l * us)); l = 0; } }
const long = on.filter((v) => v > 1000); console.log(`${long.length} long (${long.join(", ")} us), ${on.length - long.length} short, on/off level ${(hi / lo).toFixed(1)}`);
