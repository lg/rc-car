#!/usr/bin/env bun
// Drives the toy car through the ESP32. The ESP32 is on loan from another project, whose program stays in the other slot and returns after any restart.
import { $ } from "bun";
import { join } from "node:path";
import { CACHE, connect, KIND, type Link } from "./link";
import { web } from "./web";
const TOOLS = join(CACHE, "esp-idf-tools"), BUILD = join(CACHE, "build");
export const PULSES: Record<string, number> = { stop: 4, forward: 10, "forward-left": 28, "forward-right": 34, backward: 40, "backward-right": 46, "backward-left": 52, left: 58, right: 64 };
const DRIVE = 20, TUNE = 21, [command, ...args] = process.argv.slice(2);
const numbers = (...n: number[]) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeUInt32LE(v, i * 4)); return b; };
const find = (pattern: string) => join(TOOLS, [...new Bun.Glob(pattern).scanSync({ cwd: TOOLS, onlyFiles: false })][0] ?? pattern);

/** Extra words go to idf.py, like `flash -p <port>`. */
async function build() {
  const python = find("python_env/*/bin/python"), idf = join(CACHE, "esp-idf");
  const paths = [join(python, ".."), ...["tools/xtensa-esp-elf/*/xtensa-esp-elf/bin", "tools/cmake/*/CMake.app/Contents/bin", "tools/ninja/*"].map(find)];
  const env = { ...process.env, IDF_TOOLS_PATH: TOOLS, IDF_PATH: idf, IDF_PYTHON_ENV_PATH: join(python, "../.."), ESP_ROM_ELF_DIR: find("tools/esp-rom-elfs/*") + "/", PATH: [...paths, process.env.PATH].join(":") };
  await $`${python} ${idf}/tools/idf.py -C ${import.meta.dir}/esp32 -B ${BUILD} -D SDKCONFIG=${BUILD}/../sdkconfig build ${args}`.env(env);
}
/** Waits for the car program's stats, or fails when the other project's program answers. */
async function car() {
  const first = Promise.withResolvers<any>(); let stats: any;
  const link = await connect((kind, content) => { if (kind === KIND.stats) { stats = JSON.parse(content.toString()); first.resolve(stats); } });
  await Promise.race([first.promise, link.closed, Bun.sleep(3000)]);
  if (stats?.program !== "rc-car") { link.close(); throw new Error(stats ? "The ESP32 runs the other project's program. Use install first." : "The ESP32 said nothing"); }
  return { link, stats: () => stats };
}
/** Whether the other project's Mac program is using the ESP32. */
async function otherRuns() {
  return fetch("http://127.0.0.1:8811/state", { signal: AbortSignal.timeout(2000) }).then(() => true, (e) => !["ConnectionRefused", "ECONNREFUSED"].includes(e.code));
}
const drive = (link: Link, move: string, ms: number) => link.send(DRIVE, numbers(PULSES[move] ?? 0, ms));
/** Puts the car program in the spare slot, through the updater in the other project's program. */
async function install() {
  for (let left = 2; ; left--) try { return await installOnce(); } catch (e) {
    if (!left || !(e instanceof Error && /did not finish|hung up|no answer/.test(e.message))) throw e;
    console.log(`${e.message} Trying again.`);
    await Bun.sleep(3000);
  }
}
async function installOnce() {
  if (await otherRuns()) throw new Error("The other project is using the ESP32. Stop it first.");
  await car().then(async ({ link }) => { // only the other project's program can take a new one
    console.log("Going back to the other project's program first");
    link.send(KIND.restart);
    await link.closed;
    await Bun.sleep(6000);
  }, () => {});
  const program = Buffer.from(await Bun.file(join(BUILD, "rc-car.bin")).arrayBuffer()); let done = false;
  const link = await connect((kind, content) => { if (kind === KIND.note && content.includes("Update")) { console.log(content.toString()); done ||= content.includes("Update: done"); } });
  link.send(KIND.updateBegin);
  for (let at = 0; at < program.length; at += 4096) link.send(KIND.updateData, program.subarray(at, at + 4096));
  link.send(KIND.updateEnd);
  await link.closed;
  if (!done) throw new Error("The update did not finish. The ESP32 keeps its old program.");
}
async function main() {
  if (command === "build") return build();
  if (command === "install") return install();
  if (command === "web") { web(drive, install, Object.keys(PULSES).filter((m) => m !== "stop"), otherRuns); return new Promise<void>(() => {}); }
  if (command === "status") { const c = await car(); console.log(JSON.stringify(c.stats())); return c.link.close(); }
  if (command === "release") { const c = await car(); c.link.send(KIND.restart); return void (await c.link.closed); }
  if (command === "drive") { // drive forward:1 left:0.5 [mhz=27.3]
    const c = await car(), before = c.stats().frames;
    let lost = false;
    c.link.closed.then(() => { lost = true; });
    const check = () => { if (lost) throw new Error("Lost the ESP32. It talks to one program at a time, so stop the control page first."); };
    try {
      for (const step of args) {
        const mhz = step.match(/^mhz=([\d.]+)$/);
        if (mhz) {
          if (!(+mhz[1]! >= 26.96 && +mhz[1]! <= 27.28)) throw new Error("The frequency has to be 26.96 to 27.28 MHz");
          c.link.send(DRIVE, numbers(0, 0)); // it only changes the frequency when it is quiet
          await Bun.sleep(250);
          check();
          c.link.send(TUNE, numbers(Math.round(+mhz[1]! * 1e6)));
          continue;
        }
        const [move = "", secs = "1"] = step.split(":"), ms = Math.round(+secs * 1000);
        if (!(ms > 0 && ms <= 10000)) throw new Error(`Bad time in ${step}`);
        if (move !== "wait" && !PULSES[move]) throw new Error(`Unknown move ${move}. Moves: ${Object.keys(PULSES).join(", ")}, wait`);
        console.log(move, `${ms} ms`);
        // Asks for a little at a time, so the car stops when this program or the Wi-Fi does
        for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(Math.min(100, Math.max(0, end - Date.now())))) {
          check();
          if (move !== "wait") c.link.send(DRIVE, numbers(PULSES[move]!, Math.min(400, end - Date.now())));
        }
      }
        } finally { c.link.send(DRIVE, numbers(0, 0)); }
    await Bun.sleep(900);
    check();
    console.log(`sent ${c.stats().frames - before} frames at ${(c.stats().hz / 1e6).toFixed(4)} MHz`);
    return c.link.close();
  }
  console.log("Usage: bun car.ts build [flash -p <port>] | install | web | status | drive <move:seconds>... | release (go back to the other project's program)");
}
if (import.meta.main) await main().then(() => process.exit(0), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
