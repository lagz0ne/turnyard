import { mkdtemp, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { call, start } from "./program";
import { startNats, startPostgres } from "./stands";

// An update with no stop: `bun tests/update.ts dist/turnyard`. Two servers behind one address stop and
// start again, one after the other. A machine works all the time, and somebody reads what it writes.

const must = (is: boolean, what: string) => {
  if (!is) throw new Error(`The update stopped the work: ${what}.`);
};

const folder = () => mkdtemp(join(tmpdir(), "turnyard-update-"));
const FRONT = 4763;
const PORTS = [4761, 4762];

/** What a proxy does: each connection goes to the first server that is there. */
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
  passTo(near, PORTS);
}).listen(FRONT, "127.0.0.1");

const post = startNats();
const stand = await startPostgres();
const [one, two, far] = await Promise.all([folder(), folder(), folder()]);
const url = `http://127.0.0.1:${FRONT}`;

const shared = {
  TURNYARD_POSTGRES: await stand.fresh(),
  TURNYARD_NATS: post.url,
  TURNYARD_FILES: await folder(),
  TURNYARD_PUBLIC: url,
  TURNYARD_AGENT: "script",
};

const first = { ...shared, TURNYARD_HOME: one, TURNYARD_PORT: String(PORTS[0]) };

const second = {
  ...shared,
  TURNYARD_HOME: two,
  TURNYARD_PORT: String(PORTS[1]),
  TURNYARD_NAME: "two",
};

const projects = { home: { machines: ["here", "two", "desk"], accounts: ["work"] } };

for (const dir of [one, two]) {
  await writeFile(join(dir, "turnyard.json"), JSON.stringify({ projects }));
}

try {
  let a = await start(first, "serve");
  let b = await start(second, "serve");
  const you = { TURNYARD_HOME: one, TURNYARD_URL: url };
  await call(you, "project", "home", "--preset", "chat");
  const { out } = await call(you, "hosts", "--add", "desk");
  const code = /turnyard join \S+ (\S+)/.exec(out)?.[1] ?? "";
  const desk = { TURNYARD_HOME: far };
  must((await call(desk, "join", url, code)).code === 0, "join");
  const machine = await start(desk, "host");

  const words = Array.from({ length: 12 }, (_, n) => `w${n}`);
  const script = words.map((word) => `say ${word}`).join("; wait 1s; ");
  const reads = call(you, "send", "r", "--on", "desk", "--wait", script);
  await Bun.sleep(2500);
  const took = [await a.stop()];
  a = await start(first, "serve");
  await Bun.sleep(1500);
  took.push(await b.stop());
  b = await start(second, "serve");
  took.push(await a.stop());

  const read = await reads;
  const rows = read.out.split("\n").map((row) => row.trim());
  must(read.code === 0, "the one who reads hears the end");
  for (const word of words) {
    must(rows.filter((row) => row === word).length === 1, `"${word}" is there once`);
  }
  must(
    rows.filter((row) => row.startsWith("(script")).length === 1,
    "the agent works on in one run",
  );
  console.log(`The servers stopped in ${took.map((ms) => `${Math.round(ms)} ms`).join(", ")}.`);
  must(Math.max(...took) < 20_000, "a server stops in 20 seconds");

  await machine.stop();
  await b.stop();
} finally {
  post.end();
  await stand.end();
  front.close();
}

process.exit(0);
