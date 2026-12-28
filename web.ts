// The control page: shows the ESP32's camera and drives the car with the arrow keys. Started by `bun car.ts web`.
import { connect, HOST, KIND, type Link } from "./link";
const PORT = Number(process.env.PORT ?? 8127);

export function web(drive: (link: Link, move: string, ms: number) => void, install: () => Promise<void>, moves: string[], otherRuns: () => Promise<boolean>) {
  let link: Link | undefined, state: Record<string, unknown> = { link: "connecting" }, loading = false, steering = "";
  const tell = (change: Record<string, unknown>) => { state = change; server.publish("all", JSON.stringify(state)); };
  const server = Bun.serve({
    port: PORT, hostname: "127.0.0.1",
    async fetch(req, server) {
      const { pathname, host } = new URL(req.url), origin = req.headers.get("origin");
      // Only this page may drive, not other websites open on this Mac
      if (!["localhost", "127.0.0.1"].includes(host.split(":")[0]!) || (origin && new URL(origin).host !== host)) return new Response("no", { status: 403 });
      if (pathname === "/ws") return server.upgrade(req) ? undefined : new Response("no", { status: 400 });
      if (pathname === "/load" && req.method === "POST") { void load(); return new Response(); }
      return pathname === "/" ? new Response(Bun.file(import.meta.dir + "/web/index.html")) : new Response("not found", { status: 404 });
    },
    websocket: {
      open(ws) { ws.subscribe("all"); ws.send(JSON.stringify(state)); },
      message(_, text) {
        const move = String(text);
        if (!link || state.link !== "car") return;
        if (moves.includes(move)) drive(link, move, 300); // the page repeats it every 100 ms
        else if (steering) drive(link, "", 0);
        steering = moves.includes(move) ? move : "";
      },
      close() { if (link && steering) drive(link, "", 0); steering = ""; },
    },
  });
  async function load() {
    if (loading) return;
    loading = true;
    link?.close();
    tell({ link: "loading" });
    const error = await install().then(() => undefined, (e) => String(e.message ?? e));
    loading = false;
    if (error) { console.log(error); tell({ link: "other", error }); }
  }
  (async () => { for (;; await Bun.sleep(1000)) {
    if (loading) continue;
    if (await otherRuns()) { tell({ link: "busy" }); continue; } // it would lose the ESP32 to this program
    let program = "", mine: Link | undefined;
    try {
      mine = await connect((kind, content) => {
        if (kind === KIND.stats) {
          const s = JSON.parse(content.toString());
          if (s.program !== "rc-car") { program = "other"; mine?.close(); return; }
          program = "car"; link = mine;
          tell({ link: "car", camera: s.camera, signal: s.signal, frames: s.frames, pulses: s.pulses });
        }
        if (kind === 22) server.publish("all", content);
      });
      await mine.closed;
    } catch {}
    link = undefined;
    if (loading) continue;
    if (program === "other") { tell({ ...(state.link === "other" ? state : {}), link: "other" }); await Bun.sleep(4000); }
    else tell({ link: program ? "connecting" : "offline" });
  } })();
  console.log(`http://localhost:${PORT} drives the car at ${HOST}`);
}
