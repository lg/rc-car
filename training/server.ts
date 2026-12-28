import { decode } from "./decode";
const RATE = 1024000, CENTER = 27400000, BPS = RATE * 2, GAIN = process.env.GAIN ?? "20", FAKE = !!process.env.FAKE, RECEIVER = process.env.RECEIVER ?? "", PORT = +(process.env.PORT ?? 8127);
if (!FAKE && !RECEIVER) throw new Error("Set RECEIVER to the SSH name of the computer with the RTL-SDR dongle, or FAKE=1 for a simulated remote");
const dir = import.meta.dir + (FAKE ? "/fake" : "/takes");
const MOVES = ["idle", "forward", "backward", "left", "right", "forward-left", "forward-right", "backward-left", "backward-right", "button"];
let ring: Uint8Array[] = [], size = 0, last = 0;
const push = (c: Uint8Array) => { ring.push(c); size += c.length; last = Date.now(); while (size - ring[0].length > 5 * BPS) size -= ring.shift()!.length; };
const tail = (secs: number) => { const all = new Uint8Array(size); let o = 0; for (const c of ring) { all.set(c, o); o += c.length; }
  const want = Math.floor(secs * RATE) * 2; return all.subarray(Math.max(0, Math.floor((size - want) / 2) * 2)); };
let fakeMove = "idle", usb = "", started = 0, proc: ReturnType<typeof Bun.spawn> | undefined;
if (FAKE) { // simulated remote: 4 long pulses then a count of short ones
  const counts: Record<string, number> = { forward: 10, backward: 40, left: 58, right: 64, "forward-left": 28, "forward-right": 34, "backward-left": 52, "backward-right": 46, button: 22 };
  let t = 0; const step = 102400, w = 2 * Math.PI * (27.145e6 - CENTER) / RATE;
  setInterval(() => { const c = new Uint8Array(step * 2), n = counts[fakeMove] ?? 0, period = (8 + n) * RATE / 1000;
    for (let i = 0; i < step; i++, t++) { const p = (t % period) * 1000 / RATE, on = n > 0 && (p < 8 ? p % 2 < 1.5 : p % 1 < .5), z = () => (Math.random() - .5) * 8;
      c[2 * i] = 127.5 + (on ? 40 * Math.cos(w * t) : 0) + z(); c[2 * i + 1] = 127.5 + (on ? 40 * Math.sin(w * t) : 0) + z(); } push(c); }, 100);
} else (async () => { for (;;) {
  const q = await Bun.$`ssh -o ConnectTimeout=10 -o BatchMode=yes ${RECEIVER} ${'for d in /sys/bus/usb/devices/*; do [ "$(cat $d/serial 2>/dev/null)" = 00000001 ] && cat $d/speed; done'}`.quiet().nothrow();
  const speed = q.stdout.toString().trim(); usb = q.exitCode === 255 ? "Can't reach the receiver laptop" : speed === "480" ? "" : speed ? "Loose USB connection: unplug the dongle and push it back in firmly" : "Dongle not found: plug it back in";
  if (usb) { await Bun.sleep(1500); continue; }
  started = Date.now();
  proc = Bun.spawn(["ssh", "-o", "ConnectTimeout=10", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=5", RECEIVER,
    `docker rm -f rc-stream >/dev/null 2>&1; exec docker run --rm --name rc-stream --log-driver none --cpuset-cpus 0-3 --device /dev/bus/usb --entrypoint rtl_sdr $(docker inspect -f '{{.Config.Image}}' shipfeeder) -d 00000001 -f ${CENTER} -s ${RATE} -g ${GAIN} -`], { stdout: "pipe", stderr: Bun.file(import.meta.dir + "/stream.log") });
  for await (const c of proc.stdout as ReadableStream<Uint8Array>) push(c);
  console.log("stream ended, retrying"); ring = []; size = 0; await Bun.sleep(1500);
} })();
setInterval(() => { if (!FAKE && proc && !usb && Date.now() - Math.max(last, started) > 10000) { started = Date.now(); console.log("no data, restarting stream"); proc.kill(); } }, 1000);
async function quit() { if (!FAKE) { proc?.kill(); await Bun.$`ssh -o BatchMode=yes ${RECEIVER} "docker rm -f rc-stream"`.quiet().nothrow(); } process.exit(0); }
process.on("SIGTERM", quit); process.on("SIGINT", quit);
Bun.serve({ port: PORT, hostname: "127.0.0.1", async fetch(req) {
  const u = new URL(req.url), origin = req.headers.get("origin");
  if (!["localhost", "127.0.0.1"].includes(u.hostname) || (origin && new URL(origin).host !== u.host)) return new Response("no", { status: 403 }); // only this page
  const move = u.searchParams.get("move") ?? "";
  if (u.pathname === "/") return new Response(Bun.file(import.meta.dir + "/index.html"));
  if (u.pathname === "/level") { const live = Date.now() - last < 1500 && size > BPS; const d = live ? decode(tail(.25), CENTER, RATE, 30) : null; return Response.json({ live, usb, heard: d?.heard ?? false, snr: d?.snr ?? 0 }); }
  if (req.method !== "POST") return new Response("not found", { status: 404 });
  if (u.pathname === "/hold" && MOVES.includes(move)) { fakeMove = move; return Response.json({}); }
  if (u.pathname === "/decode" && MOVES.includes(move)) {
    if (Date.now() - last > 1500 || size < 3 * BPS) return Response.json({ live: false });
    const raw = tail(2.5), d = decode(raw, CENTER, RATE); fakeMove = "idle";
    await Bun.write(`${dir}/${move}.iq.gz`, Bun.gzipSync(raw));
    console.log(move, JSON.stringify(d)); return Response.json({ live: true, ...d }); }
  if (u.pathname === "/done") { console.log("SESSION DONE"); setTimeout(quit, 1500); return Response.json({}); }
  return new Response("not found", { status: 404 });
} });
console.log("listening on", PORT);
