// Usage: bun refine.ts [move]. Decodes the remote's recordings and fails when one has another count than car.ts sends.
import { PULSES } from "../car";
import { decode, load } from "./decode";
const RATE = 1024000, CENTER = 27400000;
for (const move of process.argv[2] ? [process.argv[2]] : Object.keys(PULSES).filter((m) => m !== "stop")) {
const raw = await load(`${import.meta.dir}/takes/${move}.iq`), n = raw.length >> 1;
const f0 = decode(raw, CENTER, RATE).freq, w = -2 * Math.PI * (f0 - CENTER) / RATE, D = 8, m = Math.floor(n / D), I = new Float64Array(m), Q = new Float64Array(m);
for (let k = 0; k < m; k++) for (let i = k * D; i < (k + 1) * D; i++) { const a = raw[2 * i] - 127.5, b = raw[2 * i + 1] - 127.5, x = Math.cos(w * i), y = Math.sin(w * i); I[k] += (a * x - b * y) / D; Q[k] += (a * y + b * x) / D; }
// power in a ~128 kHz channel, smoothed over 125 us so carrier wobble doesn't look like a dropout
const L = 16, p = new Float64Array(m); let acc = 0; for (let k = 0; k < m; k++) { acc += I[k] ** 2 + Q[k] ** 2; if (k >= L) acc -= I[k - L] ** 2 + Q[k - L] ** 2; p[k] = acc / L; }
const s = Float64Array.from(p).sort(), lo = s[Math.floor(m * .1)], hi = s[Math.floor(m * .85)], up = lo + (hi - lo) * .55, dn = lo + (hi - lo) * .35;
let st = false, runs: [boolean, number][] = [], len = 0; for (const v of p) { const x = st ? v > dn : v > up; if (x === st) len++; else { runs.push([st, len]); st = x; len = 1; } }
const ms = D / RATE * 1000; let r: [boolean, number][] = []; // merge runs shorter than 0.2 ms into their neighbours
for (const [v, l] of runs.slice(1)) { const q = r.at(-1); if (q && (l * ms < .2 || q[0] === v)) q[1] += l; else r.push([v, l]); }
const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]?.toFixed(3);
const long = r.filter(x => x[0] && x[1] * ms > 1), short = r.filter(x => x[0] && x[1] * ms <= 1), off = r.filter(x => !x[0]);
const frames: string[] = []; let L4 = 0, S = 0; for (const [v, l] of r) if (v) { if (l * ms > 1) { if (S) { frames.push(`${L4}+${S}`); L4 = 0; S = 0; } L4++; } else S++; }
const c = new Map<string, number>(); for (const f of frames.slice(1)) c.set(f, (c.get(f) ?? 0) + 1);
// carrier: phase slope during steady parts of pulses
const fr: number[] = []; for (let k = 40; k < m - 40; k += 5) if (p[k] > up && p[k + 24] > up && p[k - 24] > up) { let re = 0, im = 0; for (let j = k - 12; j < k + 12; j++) { re += I[j] * I[j - 1] + Q[j] * Q[j - 1]; im += Q[j] * I[j - 1] - I[j] * Q[j - 1]; } fr.push(f0 + Math.atan2(im, re) / 2 / Math.PI * RATE / D); }
fr.sort((a, b) => a - b); const q = (x: number) => (fr[Math.floor(fr.length * x)] / 1e6).toFixed(4);
console.log(`${move.padEnd(15)} ${[...c].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k} x${v}`).join(", ").padEnd(48)} of ${frames.length - 1} | long ${med(long.map(x => x[1] * ms))} short ${med(short.map(x => x[1] * ms))} off ${med(off.map(x => x[1] * ms))} ms | carrier ${q(.5)} (10-90%: ${q(.1)}-${q(.9)})`);
const best = [...c].sort((a, b) => b[1] - a[1])[0]?.[0];
if (PULSES[move] && best !== `4+${PULSES[move]}`) { console.error(`${move}: expected 4+${PULSES[move]}, got ${best}`); process.exitCode = 1; }
}
