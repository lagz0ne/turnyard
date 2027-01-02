import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { enter } from "./phone";
import { start } from "./program";
import { startNats, startPostgres } from "./stands";

// Many turns at once: `bun tests/load.ts dist/turnyard turns=1000 pages=5000 seconds=60 work=120`. Servers,
// machines and pages all run on this one computer. The agents are scripts that write the time, so a page
// knows how late it is. In the middle a server dies, if you say `kill=1`.

const told = new Map(
  process.argv
    .slice(3)
    .map((arg) => arg.split("=", 2))
    .map(([k = "", v]) => [k, Number(v)]),
);

const { turns, pages, lists, servers, hosts, seconds, kill } = {
  turns: told.get("turns") ?? 100,
  pages: told.get("pages") ?? 200,
  lists: told.get("lists") ?? 10,
  servers: told.get("servers") ?? 2,
  hosts: told.get("hosts") ?? 4,
  seconds: told.get("seconds") ?? 30,
  kill: told.get("kill") ?? 0,
};

const FRONT = 4780;
const folder = () => mkdtemp(join(tmpdir(), "turnyard-load-"));
const say = (what: string) => process.stdout.write(`${what}\n`);

const worst = (all: readonly number[], part: number) =>
  all.toSorted((a, b) => a - b)[Math.min(all.length - 1, Math.floor(all.length * part))] ?? 0;

const shows = (all: readonly number[]) =>
  `50% ${Math.round(worst(all, 0.5))} ms, 95% ${Math.round(worst(all, 0.95))} ms, 99% ${Math.round(worst(all, 0.99))} ms (${all.length})`;

// The proxy in front: each new connection goes to the next server that is there.
const ports = Array.from({ length: servers }, (_, n) => FRONT + 1 + n);
let turn = 0;

const passTo = (near: Socket, [port, ...rest]: number[]): void => {
  if (port === undefined) return void near.destroy();
  let there = false;
  const far = createConnection(port, "127.0.0.1", () => {
    there = true;
    near.pipe(far).pipe(near);
    far.on("close", () => near.destroy());
    near.on("close", () => far.destroy());
  });
  far.on("error", () => (there ? void near.destroy() : passTo(near, rest)));
};

const front = createServer((near) => {
  near.on("error", () => undefined);
  turn += 1;
  const at = turn % ports.length;
  passTo(near, [...ports.slice(at), ...ports.slice(0, at)]);
});

front.listen(FRONT, "127.0.0.1", 4096);

const post = startNats();
const stand = await startPostgres();
const url = `http://127.0.0.1:${FRONT}`;
const files = await folder();
const names = Array.from({ length: hosts }, (_, n) => `h${n}`);

const shared = {
  TURNYARD_POSTGRES: await stand.fresh(),
  TURNYARD_NATS: post.url,
  TURNYARD_FILES: files,
  TURNYARD_PUBLIC: url,
  TURNYARD_AGENT: "script",
};

const settings = JSON.stringify({ projects: { home: { machines: names, accounts: ["work"] } } });

const startServer = async (n: number) => {
  const home = await folder();
  await writeFile(join(home, "turnyard.json"), settings);
  const name = n === 0 ? "here" : `s${n}`;
  const env = {
    ...shared,
    TURNYARD_HOME: home,
    TURNYARD_PORT: String(ports[n]),
    TURNYARD_NAME: name,
  };
  return { home, pid: 0, ...(await start(env, "serve")) };
};

const quiet = async (env: Record<string, string>, ...args: string[]) => {
  const one = Bun.spawn([join(process.cwd(), process.argv[2] ?? ""), ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "inherit",
  });
  return new Response(one.stdout).text();
};

const all = [];
for (let n = 0; n < servers; n += 1) all.push(await startServer(n));
const home = all[0]?.home ?? "";
const you = { TURNYARD_HOME: home, TURNYARD_URL: url };

await quiet(you, "project", "home", "--preset", "chat");

const machines = [];

for (const name of names) {
  const code = /turnyard join \S+ (\S+)/.exec(await quiet(you, "hosts", "--add", name))?.[1] ?? "";
  const env = { TURNYARD_HOME: await folder(), TURNYARD_PLACES: String(Math.ceil(turns / hosts)) };
  await quiet(env, "join", url, code);
  machines.push(await start(env, "host"));
}

const key = (await readFile(join(home, "key"), "utf8")).trim();
const link = JSON.parse(await quiet(you, "phone", "load", "--json")).link;
const { cookie } = await enter(url, link);

// How long one turn works. Real ones take minutes: with short ones, most of the load is the starts.
const WORK = told.get("work") ?? 30;
const script = Array.from({ length: WORK / 5 }, () => "tick 5s").join("; ");
const sent: number[] = [];
const failed: string[] = [];
const tasks = new Map<string, number>();

const send = async (n: number) => {
  const id = crypto.randomUUID();
  const began = performance.now();
  for (let again = 0; again < 20; again += 1) {
    const got = await fetch(`${url}/threads/t${n}/tasks`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "idempotency-key": id,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: script }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    if (got?.ok) {
      sent.push(performance.now() - began);
      tasks.set(`t${n}`, (tasks.get(`t${n}`) ?? 0) + 1);
      return;
    }
    if (got && got.status < 500) break;
    await Bun.sleep(250);
  }
  failed.push(`t${n}`);
};

// What the programs use.
const usage = async () => {
  const text = await new Response(
    Bun.spawn(["ps", "-eo", "pid,times,rss,args"], { stdout: "pipe" }).stdout,
  ).text();
  const rows = text.split("\n").map((row) => row.trim().split(/\s+/));
  const sum = (test: (args: string) => boolean) => {
    const mine = rows.filter(([, , , ...args]) => test(args.join(" ")));
    return {
      cpu: mine.reduce((total, [, cpu]) => total + Number(cpu), 0),
      mb: Math.round(mine.reduce((total, [, , rss]) => total + Number(rss), 0) / 1024),
    };
  };
  return {
    servers: sum((args) => /turnyard(\.ts)? serve$/.test(args)),
    machines: sum((args) => args.endsWith("turnyard host")),
    pages: sum((args) => args.includes("load-pages")),
    postgres: sum((args) => args.startsWith("postgres")),
    nats: sum((args) => args.startsWith("nats-server")),
    front: sum((args) => args.includes("tests/load.ts")),
  };
};

// The tasks, spread over ten seconds, and then again and again.
let over = false;

const loops = Array.from({ length: turns }, async (_, n) => {
  await Bun.sleep((10_000 * n) / turns);
  // One task works, and the next one waits behind it.
  await send(n);
  while (!over) {
    await send(n);
    await Bun.sleep(WORK * 1000);
  }
});

const readers = [];
const perReader = 2500;
let opened = 0;
type Told = { at: number; still: number; heard: number; broken: number };
const seen: Told[] = [];

// How late each word was, counted by milliseconds: in an hour it is millions of them.
let calmNow = false;
const late = new Uint32Array(60_000);
let words = 0;

/** So late was this part of the words, or less. */
const lateBy = (part: number) => {
  let left = Math.ceil(words * part);
  return Math.max(
    0,
    late.findIndex((many) => (left -= many) <= 0),
  );
};

for (let n = 0; n < pages; n += perReader) {
  const many = Math.min(perReader, pages - n);
  const reader = Bun.spawn(
    [
      "bun",
      ...(process.env["PROFILE"] ? ["--cpu-prof", "--cpu-prof-dir=/tmp/prof/pages"] : []),
      "tests/load-pages.ts",
      url,
      `${n}`,
      `${many}`,
      `${turns}`,
      `${lists}`,
    ],
    { env: { ...process.env, COOKIE: cookie }, stdout: "pipe", stderr: "inherit" },
  );
  readers.push(reader);
  void (async () => {
    let rest = "";
    for await (const bytes of reader.stdout.pipeThrough(new TextDecoderStream())) {
      const rows = (rest + bytes).split("\n");
      rest = rows.pop() ?? "";
      for (const row of rows) {
        const got = JSON.parse(row);
        if ("open" in got) opened += got.open;
        else {
          const { late: lates, ...rest } = got;
          seen.push({ at: performance.now(), ...rest });
          for (const ms of calmNow ? lates : []) {
            const at = Math.min(late.length - 1, Math.max(0, Math.round(ms)));
            late[at] = (late[at] ?? 0) + 1;
            words += 1;
          }
        }
      }
    }
  })();
}

const began = performance.now();
while (opened < pages && performance.now() - began < 120_000) await Bun.sleep(200);
say(`${opened} pages are open after ${Math.round((performance.now() - began) / 100) / 10} s.`);
await Bun.sleep(Math.max(0, 15_000 - (performance.now() - began)));

const from = performance.now();
const before = await usage();
let killed = 0;
calmNow = true;

// A long run says each minute what it uses, so that a slow leak shows.
const minutes = setInterval(async () => {
  const now = await usage();
  const last = seen.slice(-Math.ceil(pages / perReader));

  const text = Object.entries(now).map(([name, { mb }]) => `${name} ${mb} MB`);
  const still = last.reduce((total, one) => total + one.still, 0);
  const at = Math.round((performance.now() - from) / 60_000);
  say(`Minute ${at}: ${text.join(", ")}. ${still} pages stood still, ${sent.length} tasks sent.`);
}, 60_000);

if (kill) {
  await Bun.sleep((seconds * 1000) / 2);
  calmNow = false;
  killed = performance.now();

  await all.at(-1)?.stop("SIGKILL");
  say("One server is dead.");
  await Bun.sleep((seconds * 1000) / 2);
} else await Bun.sleep(seconds * 1000);

calmNow = false;
clearInterval(minutes);
const after = await usage();

const statesOf = () =>
  fetch(`${url}/threads`, { headers: { authorization: `Bearer ${key}` } })
    .then((got) => got.json())
    .then(({ threads }: { threads: { state: string }[] }) => threads.map(({ state }) => state));

const states = await statesOf();

const took = (performance.now() - from) / 1000;

const counts = Map.groupBy(states, (state) => state);
say(`At the end: ${[...counts].map(([state, all]) => `${all.length} ${state}`).join(", ")}.`);
say(`Sent: ${shows(sent)}. Not sent: ${failed.length}.`);
const calm = seen.filter(({ at }) => at > from && (!killed || at < killed));
const [half, most, nearly] = [0.5, 0.95, 0.99].map(lateBy);
say(`Words on a page: 50% ${half} ms, 95% ${most} ms, 99% ${nearly} ms (${words}).`);
// Nobody calls that live.
const slow = words === 0 || lateBy(0.5) > 2000;
if (slow) say("The words come too late.");

if (killed) {
  const later = seen.filter(({ at }) => at > killed);
  const normal = worst(
    calm.map(({ still }) => still),
    0.9,
  );
  const moves = later.findLast(({ still }) => still > normal + 2)?.at ?? killed;
  say(
    `After a server died, all pages moved again in ${Math.round((moves - killed) / 100) / 10} s.`,
  );
}

say(
  `Pages that stood still for 3 s: ${worst(
    calm.map(({ still }) => still),
    0.5,
  )} in the middle, ${Math.max(0, ...calm.map(({ still }) => still))} at most, of ${pages - lists}.`,
);

say(`Answers that were no answers: ${Math.max(0, ...seen.map(({ broken }) => broken))}.`);

for (const [name, now] of Object.entries(after)) {
  const was = Object.entries(before).find(([other]) => other === name)?.[1];
  say(
    `${name.padEnd(9)} ${((100 * (now.cpu - (was?.cpu ?? 0))) / took).toFixed(0).padStart(4)}% of one processor, ${now.mb} MB`,
  );
}

// Each task ended, once.
over = true;
for (const reader of readers) reader.kill();
await Promise.race([Promise.all(loops), Bun.sleep(35_000)]);
// With more turns than this computer can carry, some tasks still wait.
const ends = performance.now();

while (performance.now() - ends < 1_200_000) {
  if ((await statesOf()).every((state) => state === "rests")) break;
  await Bun.sleep(3000);
}

say(`All was done after ${Math.round((performance.now() - ends) / 1000)} s more.`);

const auth = { authorization: `Bearer ${key}` };
let wrong: string[] = [];
const ticks: number[] = [];

for (let again = 0; again < 20; again += 1) {
  wrong = [];
  for (const [thread, count] of tasks) {
    const got = await fetch(`${url}/threads/${thread}/lines?after=0`, { headers: auth }).then((a) =>
      a.json(),
    );
    const lines: { body: { kind: string; text?: string } }[] = got.lines ?? got;
    for (const { body } of again ? [] : lines) {
      if (body.kind === "text" && body.text) ticks.push(body.text.trim().split(" ").length);
    }
    const ends = lines.filter(({ body }) => body.kind === "close").length;
    if (ends !== count) wrong.push(`${thread}: ${ends} of ${count}`);
  }
  if (!wrong.length) break;
  await Bun.sleep(3000);
}

say(`The agents wrote ${(worst(ticks, 0.5) / 5).toFixed(1)} times in a second.`);
const total = [...tasks.values()].reduce((a, b) => a + b, 0);

say(
  `Tasks: ${total}. Threads with a wrong number of ends: ${wrong.length} ${wrong.slice(0, 5).join(", ")}`,
);

await Promise.all(machines.map((machine) => machine.stop()));
await Promise.all(all.slice(0, kill ? -1 : undefined).map((server) => server.stop()));
post.end();
await stand.end();
front.close();
process.exit(wrong.length || failed.length || slow ? 1 : 0);
