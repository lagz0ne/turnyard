import { cp, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeModel } from "./model";
import { call, start } from "./program";
import { startNats, startPostgres } from "./stands";

// The gate runs alone: `bun tests/alone.ts dist/turnyard`. Only the gate has the API key. Two servers work
// with the real Claude Code, and the gate dies and comes back.

const must = (is: boolean, what: string) => {
  if (!is) throw new Error(`The gate alone does not work: ${what}.`);
};

const KEY = "sk-ant-api03-alone";
const model = makeModel();
const post = startNats();
const stand = await startPostgres();

const [gateHome, one, two, files] = await Promise.all(
  ["gate", "one", "two", "files"].map((name) => mkdtemp(join(tmpdir(), `turnyard-alone-${name}-`))),
);

const settings = {
  projects: { home: { machines: ["here", "two"], accounts: ["work"] } },
  accounts: { work: { calls: 1 } },
};

for (const dir of [gateHome, one, two]) {
  await writeFile(join(String(dir), "turnyard.json"), JSON.stringify(settings));
}

const shared = { TURNYARD_POSTGRES: await stand.fresh() };

const atGate = {
  ...shared,
  TURNYARD_HOME: gateHome,
  TURNYARD_PORT: "4761",
  TURNYARD_NAME: "gate",
  ANTHROPIC_BASE_URL: model.url,
};

const atServer = (home: string | undefined, port: string, name: string) => ({
  ...shared,
  TURNYARD_NATS: post.url,
  TURNYARD_FILES: files,
  TURNYARD_GATE: "http://127.0.0.1:4761",
  TURNYARD_HOME: home,
  TURNYARD_PORT: port,
  TURNYARD_NAME: name,
  TURNYARD_AGENT: "claude",
  // A call that does not go through the gate gets nothing.
  ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
});

const first = atServer(one, "4762", "here");
const second = atServer(two, "4763", "two");

await writeFile(join(String(gateHome), "pasted"), KEY);

const login = Bun.spawn([join(process.cwd(), String(process.argv[2])), "login", "work"], {
  env: { ...process.env, ...atGate },
  stdin: Bun.file(join(String(gateHome), "pasted")),
  stdout: "inherit",
});

must((await login.exited) === 0, "login");

// Claude Code comes from npm, once for both.
must((await call(first, "setup")).code === 0, "setup");
await cp(join(String(one), "claude-code"), join(String(two), "claude-code"), { recursive: true });

let gate = await start(atGate, "gate");
const [here, there] = [await start(first, "serve"), await start(second, "serve")];
await call(first, "project", "home", "--preset", "chat");

const ask = (thread: string, on: string, script: string) =>
  call(first, "send", thread, `script: ${script}`, "--on", on, "--wait");

try {
  const got = await Promise.all([ask("a", "here", "say One"), ask("b", "two", "say Two")]);
  must(got[0].out.includes("One") && got[1].out.includes("Two"), "both servers");
  must([...model.keys].join() === KEY, "the key of the gate pays");
  for (const home of [one, two]) {
    must(!(await readdir(String(home))).includes("accounts"), "no server has an account");
  }

  // The gate dies in the middle of an answer. The agent asks again until it is back.
  const works = ask("c", "here", "spell one two three four five six seven eight nine ten; say End");
  await Bun.sleep(1500);
  await gate.stop("SIGKILL");
  await Bun.sleep(500);
  gate = await start(atGate, "gate");
  must((await works).out.includes("End"), "the task goes on after a hard stop of the gate");

  process.stdout.write("The gate alone works.\n");
} finally {
  await Promise.all([here.stop(), there.stop(), gate.stop()]);
  await stand.end();
  post.end();
  await model.close();
}
