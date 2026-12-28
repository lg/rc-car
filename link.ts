// The Wi-Fi link to the ESP32, copied from the other project so that both programs answer to the same secret.
import { createHmac } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export const CACHE = join(homedir(), ".cache/rc-car");
export const HOST = process.env.ESP32_HOST ?? "192.168.1.142";
export const KIND = { usb: 1, note: 2, stats: 3, updateBegin: 4, updateData: 5, updateEnd: 6, restart: 7, speedTest: 8, lastWishes: 9, alive: 10, trace: 11, frames: 12 };

export type Link = { send: (kind: number, content?: Buffer) => void; closed: Promise<void>; close: () => void };

/** Connects and proves that this Mac knows the secret. The ESP32 talks to one program at a time, the newest. */
export async function connect(on: (kind: number, content: Buffer) => void): Promise<Link> {
  const secret = process.env.ESP32_SECRET ?? (await Bun.file(join(CACHE, "secrets.h")).text()).match(/LINK_SECRET "(\w+)"/)![1]!;
  let heard = Date.now(), rest = Buffer.alloc(0), known = false, waiting = Buffer.alloc(0);
  const opened = Promise.withResolvers<void>(), closed = Promise.withResolvers<void>();
  opened.promise.catch(() => {});
  // An attempt from when the ESP32 was away can still get through later. Without the answer, it cannot take over from a newer one
  let late = false;
  const wait = setTimeout(() => { late = true; opened.reject(new Error("no answer")); }, 4000);
  opened.promise.finally(() => clearTimeout(wait)).catch(() => {});
  const flush = () => { if (waiting.length) waiting = waiting.subarray(socket.write(waiting)); };
  const write = (bytes: Buffer) => { waiting = Buffer.concat([waiting, bytes]); flush(); };
  const socket = await Promise.race([opened.promise.then(() => new Promise<never>(() => {})), Bun.connect({ hostname: HOST, port: Number(process.env.ESP32_PORT ?? 8820), socket: {
    data(own, bytes) {
      if (late) return void own.terminate();
      heard = Date.now();
      rest = Buffer.concat([rest, bytes]);
      if (!known) {
        if (rest.length < 16) return;
        write(createHmac("sha256", secret).update(rest.subarray(0, 16)).digest());
        rest = rest.subarray(16);
        known = true;
        opened.resolve();
      }
      let at = 0;
      while (rest.length - at >= 5 && rest.length - at >= 5 + rest.readUInt32LE(at + 1)) {
        const end = at + 5 + rest.readUInt32LE(at + 1);
        on(rest[at]!, rest.subarray(at + 5, end));
        at = end;
      }
      rest = rest.subarray(at);
    },
    drain: flush,
    close() { opened.reject(new Error("the ESP32 hung up")); closed.resolve(); },
    error(_, e) { opened.reject(e); closed.resolve(); },
  } })]);
  // The ESP32 says something every second. When it loses power it cannot say goodbye.
  const quiet = setInterval(() => { if (Date.now() - heard > 3000) socket.terminate(); }, 500);
  closed.promise.then(() => clearInterval(quiet));
  await opened.promise;
  return {
    send(kind, content = Buffer.alloc(0)) {
      const head = Buffer.alloc(5);
      head[0] = kind;
      head.writeUInt32LE(content.length, 1);
      write(Buffer.concat([head, content]));
    },
    closed: closed.promise,
    close: () => socket.end(),
  };
}
