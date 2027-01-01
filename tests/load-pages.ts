import { z } from "zod/mini";

// Many open pages, for `tests/load.ts`: `bun tests/load-pages.ts <url> <first> <pages> <threads> <lists>`.
// Each one shows a thread: its state, its last lines and the words that grow. The first ones show the
// list. They speak the words of the real page, and draw nothing, so one program can be many of them.
// Each second it says how late the words came.

const [url = "", first = "0", count = "0", threads = "1", lists = "0"] = process.argv.slice(2);
const cookie = process.env["COOKIE"] ?? "";

const late: number[] = [];
/** When each page heard something the last time. */
const heard = new Map<number, number>();
let broken = 0;

const frames = z.array(z.object({ i: z.number(), t: z.optional(z.string()) }));

type Part = { readonly cell: string; readonly read: string; asked: boolean; old: boolean };

const open = (at: number) => {
  const thread = `t${at % Number(threads)}`;
  const reads: readonly [cell: string, read: string, part: object][] =
    at < Number(lists)
      ? [["rows", "where", {}]]
      : [
          ["threads", "of", { id: thread }],
          ["lines", "where", { thread, page: 0 }],
          ["grows", "of", { thread }],
        ];
  const socket: WebSocket = Reflect.construct(WebSocket, [
    new URL("/rpc", url).href.replace("http", "ws"),
    { headers: { cookie } },
  ]);
  const parts = new Map<number, Part>();
  const asks = new Map<number, Part>();
  let last = 10;
  let had = Date.now();

  const say = (words: object[]) => socket.send(JSON.stringify(words));

  /** One question at a time for each part. */
  const ask = (part: Part) => {
    if (part.asked) {
      part.old = true;
      return;
    }
    last += 1;
    part.asked = true;
    asks.set(last, part);
    say([{ i: last, a: `${part.cell}.ask`, t: part.read, m: {} }]);
  };

  socket.addEventListener("open", () => {
    const words = reads.map(([cell, read, part], n) => {
      const t = JSON.stringify({ read, part });
      parts.set(n + 1, { cell, read: t, asked: false, old: false });
      return { i: n + 1, a: cell, t, m: {}, w: 1 };
    });
    say(words);
  });
  /** How old is the first word that this page did not have yet? */
  const clocks = (text: string) => {
    const fresh = [...text.matchAll(/(\d{13}) /g)].map(([, one]) => Number(one));
    const stamp = fresh.find((one) => one > had);
    if (stamp === undefined) return;

    had = fresh.at(-1) ?? had;
    const now = Date.now();
    late.push(now - stamp);
    heard.set(at, now);
  };

  const hears = (i: number, text: string) => {
    const answered = asks.get(i);
    if (!answered) return;

    asks.delete(i);
    answered.asked = false;
    if (answered.old) {
      answered.old = false;
      ask(answered);
    }
    if (!text.startsWith('{"ok":true')) broken += 1;
    if (answered.cell === "grows") clocks(text);
  };

  socket.addEventListener("message", ({ data }) => {
    for (const { i, t = "" } of frames.parse(JSON.parse(String(data)))) {
      const part = parts.get(i);
      if (part && t.startsWith('{"ok":true,"value":{"read"')) ask(part);
      hears(i, t);
    }
  });
  socket.addEventListener("close", () => setTimeout(open, 200 + Math.random() * 800, at));
  return new Promise((resolve) => socket.addEventListener("open", resolve));
};

const numbers = Array.from({ length: Number(count) }, (_, n) => Number(first) + n);

for (let n = 0; n < numbers.length; n += 50) {
  await Promise.all(numbers.slice(n, n + 50).map(open));
}

process.stdout.write(`${JSON.stringify({ open: numbers.length })}\n`);

setInterval(() => {
  const now = Date.now();
  const still = [...heard.values()].filter((at) => now - at > 3000).length;
  const row = { late: late.splice(0), still, heard: heard.size, broken };
  process.stdout.write(`${JSON.stringify(row)}\n`);
}, 1000);

process.on("SIGTERM", () => process.exit(0));
