// Usage: bun plot.ts. Draws the README's two diagrams from the recordings.
import { PULSES } from "../car";
import { decode, load } from "./decode";
const RATE = 1024000, CENTER = 27400000, STEP = 32, MS = STEP / RATE * 1000; // a point every 31 us
const LONG = "#257de0", SHORT = "#f47230", NOISE = "#d9d9d9", INK = "#191919", DIM = "#666666", LINE = "#e4e4e4";
type Pulse = { from: number; to: number; long: boolean };

/** Strength of the signal near one frequency, averaged over `window` samples around each point. */
function strength(raw: Uint8Array, hz: number, window: number) {
  const n = raw.length >> 1, w = -2 * Math.PI * (hz - CENTER) / RATE, x = new Float64Array(n + 1), y = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { const a = raw[2 * i]! - 127.5, b = raw[2 * i + 1]! - 127.5, c = Math.cos(w * i), s = Math.sin(w * i); x[i + 1] = x[i]! + a * c - b * s; y[i + 1] = y[i]! + a * s + b * c; }
  return Float64Array.from({ length: Math.floor((n - window) / STEP) }, (_, k) => Math.hypot(x[k * STEP + window]! - x[k * STEP]!, y[k * STEP + window]! - y[k * STEP]!) / window);
}
function pulsesIn(e: ArrayLike<number>): Pulse[] {
  const s = Float64Array.from(e).sort(), lo = s[s.length * .1 | 0]!, middle = (lo + s[s.length * .9 | 0]!) / 2, found: Pulse[] = [];
  for (let i = 0, from = -1; i <= e.length; i++) {
    const on = i < e.length && e[i]! > middle;
    if (on && from < 0) from = i;
    if (!on && from >= 0) { if ((i - from) * MS > .2) found.push({ from, to: i, long: (i - from) * MS > 1 }); from = -1; }
  }
  return found;
}
/** The first whole frame in the second half of the recording, with a little silence before it. */
function frameOf(e: Float64Array, shorts: number) {
  const p = pulsesIn(e);
  for (let i = p.findIndex((q) => q.from > e.length / 2); i + 4 + shorts < p.length; i++) {
    const own = p.slice(i, i + 4 + shorts);
    if (p[i - 1]!.long || !p[i + 4 + shorts]!.long || own.some((q, k) => q.long !== k < 4)) continue;
    const start = own[0]!.from - 6, end = own.at(-1)!.to + 6;
    return { e: e.slice(start, end), pulses: own.map((q) => ({ ...q, from: q.from - start, to: q.to - start })) };
  }
  throw new Error(`No clean frame with ${shorts} short pulses`);
}
/** All frames on top of each other, which brings a weak signal out of the noise. */
function folded(e: Float64Array, shorts: number) {
  const period = (4 * 2.11 + shorts * 1.055) / MS, size = Math.round(period), sum = new Float64Array(size), count = new Float64Array(size);
  e.forEach((v, i) => { const k = Math.floor(i % period) % size; sum[k]! += v; count[k]!++; });
  const mean = sum.map((v, i) => v / count[i]!), turn = (by: number) => Float64Array.from(mean, (_, i) => mean[(i + by + size) % size]!);
  for (let by = 0; by < size; by++) {
    const p = pulsesIn(turn(by));
    if (p[0]?.from === 6 && p.length === 4 + shorts && p.every((q, k) => q.long === k < 4)) return { e: turn(by), pulses: p, frames: Math.floor(e.length / period) };
  }
  throw new Error("The frames do not line up");
}
const text = (x: number, y: number, s: string, more = "") => `<text x="${x.toFixed(1)}" y="${y}" ${more}>${s}</text>`;
/** The strength as a filled shape: gray everywhere, and in color where a pulse is. */
function shape({ e, pulses }: { e: Float64Array; pulses: Pulse[] }, left: number, bottom: number, height: number, perMs: number) {
  const top = Math.max(...e), at = (i: number) => (left + (i - 6) * MS * perMs).toFixed(1);
  const area = (from: number, to: number, fill: string) => `<path fill="${fill}" d="M${at(from)} ${bottom}${Array.from(e.slice(from, to + 1), (v, k) => `L${at(from + k)} ${(bottom - v / top * height).toFixed(1)}`).join("")}L${at(Math.min(to, e.length - 1))} ${bottom}Z"/>`;
  return area(0, e.length - 1, NOISE) + pulses.map((p) => area(p.from - 1, p.to, p.long ? LONG : SHORT)).join("");
}
function axis(left: number, top: number, bottom: number, perMs: number, end: number, every: number) {
  let s = "";
  for (let t = 0; t <= end; t += every) s += `<path stroke="${LINE}" d="M${left + t * perMs} ${top}V${bottom}"/>` + text(left + t * perMs, bottom + 18, t === end ? `${t} ms` : `${t}`, `text-anchor="middle" fill="${DIM}"`);
  return s;
}
const legend = (x: number, y: number) => ([["4 long pulses start a frame", LONG], ["short pulses say which move", SHORT], ["background noise", NOISE]] as const).map(([s, c], i) => `<rect x="${x + i * 220}" y="${y - 10}" width="12" height="12" rx="3" fill="${c}"/>` + text(x + i * 220 + 18, y, s, `fill="${DIM}"`)).join("");
const svg = (w: number, h: number, title: string, body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif" font-size="13" fill="${INK}"><title>${title}</title><rect width="${w}" height="${h}" fill="#fff"/>${body}</svg>\n`;
const take = async (name: string) => load(`${import.meta.dir}/takes/${name}.iq`);
const remote = async (move: string) => { const raw = await take(move); return frameOf(strength(raw, decode(raw, CENTER, RATE).freq, 64), PULSES[move]!); };
const halo = `stroke="#fff" stroke-width="5" paint-order="stroke"`, bold = `font-size="16" font-weight="600"`;

{ // every move
  const left = 120, perMs = 9, row = 44, first = 84, moves = Object.keys(PULSES).filter((m) => m !== "stop"), bottom = first + row * moves.length;
  let body = text(20, 30, "One frame of each move, as recorded from the remote", bold) + legend(20, 56) + axis(left, first - 4, bottom, perMs, 80, 10);
  for (const [i, move] of moves.entries()) {
    const f = await remote(move), y = first + row * (i + 1) - 8;
    body += text(20, y - 8, move) + shape(f, left, y, 28, perMs) + text(left + (f.e.length - 12) * MS * perMs + 8, y - 8, `${PULSES[move]}`, `font-weight="600" ${halo}`);
  }
  await Bun.write(`${import.meta.dir}/../images/code-moves.svg`, svg(880, bottom + 34, "One frame of each of the eight moves", body));
}
{ // the remote and the ESP32
  const left = 20, perMs = 42, height = 80, a = await remote("forward"), b = folded(strength(await take("esp32-forward"), 27145000, 128), PULSES.forward!), one = 190, two = 330;
  const x = (i: number) => left + (i - 6) * MS * perMs;
  let body = text(20, 30, "“Forward” from the remote and from the ESP32", bold) + legend(20, 56) + axis(left, 100, two, perMs, 20, 2);
  body += text(20, 90, "The remote, one frame", halo) + shape(a, left, one, height, perMs) + text(20, 230, `The ESP32, average of ${b.frames} frames`, halo) + shape(b, left, two, height, perMs);
  const size = (s: number, e: number, label: string) => `<path stroke="${DIM}" fill="none" d="M${s.toFixed(1)} ${one + 4}v5H${e.toFixed(1)}v-5"/>` + text((s + e) / 2, one + 22, label, `text-anchor="middle" fill="${DIM}" font-size="12" ${halo}`);
  const [p, q, r] = [a.pulses[1]!, a.pulses[8]!, a.pulses[11]!], next = a.pulses[12]!;
  body += size(x(p.from), x(p.to), "1.58 ms") + size(x(q.from), x(q.to), "0.52 ms") + size(x(r.to), x(next.from), "0.53 ms");
  await Bun.write(`${import.meta.dir}/../images/code-forward.svg`, svg(880, two + 34, "The move forward from the remote and from the ESP32", body));
}
