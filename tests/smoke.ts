import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeCodexModel } from "./codex-model";
import { makeModel } from "./model";

// Runs a program file as you would: `bun tests/smoke.ts dist/turnyard [claude]`. With `claude`, it
// gets the real Claude Code and the real Codex from npm, with a model that plays a script.

const [file = "", agent = "script"] = process.argv.slice(2);
const home = await mkdtemp(join(tmpdir(), "turnyard-smoke-"));
/** The folder of a second machine, which joins the server. */
const far = await mkdtemp(join(tmpdir(), "turnyard-smoke-far-"));
const model = makeModel();
const codexModel = makeCodexModel();

const env = {
  ...process.env,
  TURNYARD_HOME: home,
  TURNYARD_PORT: "4719",
  TURNYARD_AGENT: agent,
  ANTHROPIC_BASE_URL: model.url,
  OPENAI_BASE_URL: codexModel.url,
};

/** One command, from an empty folder: nothing of this repository can help it. */
const call = (words: string, ...args: string[]) => callAt(home, words, ...args);

const callAt = async (at: string, words: string, ...args: string[]) => {
  const one = Bun.spawn([join(process.cwd(), file), ...args], {
    cwd: at,
    env: { ...env, TURNYARD_HOME: at },
    stdin: new Blob([words]),
    stdout: "pipe",
    stderr: "inherit",
  });
  const out = await new Response(one.stdout).text();
  process.stdout.write(out);
  return { out, code: await one.exited };
};

const must = (is: boolean, what: string) => {
  if (!is) throw new Error(`The program file does not work: ${what}.`);
};

must((await call("", "--version")).code === 0, "version");

if (agent === "claude") {
  must((await call("", "setup")).code === 0, "setup");
  must((await call("", "setup", "codex")).code === 0, "setup codex");
  must((await call("sk-ant-api03-false", "login", "work")).code === 0, "login");
  must((await call("sk-proj-false", "login", "openai")).code === 0, "login for Codex");
}

const projects = { home: { accounts: ["work", "openai"], machines: ["here", "desk"] } };
await writeFile(join(home, "turnyard.json"), JSON.stringify({ projects }));

const startFar = async () => {
  const machine = Bun.spawn([join(process.cwd(), file), "host"], {
    cwd: far,
    env: { ...env, TURNYARD_HOME: far },
    stdout: "pipe",
    stderr: "inherit",
  });
  await machine.stdout.getReader().read();
  return machine;
};

/** A second machine joins, and dies in the middle of its work. */
const trySecond = async () => {
  const { out } = await call("", "hosts", "--add", "desk");
  const [, url = "", code = ""] = /turnyard join (\S+) (\S+)/.exec(out) ?? [];
  must((await callAt(far, "", "join", url, code)).code === 0, "join");

  const first = await startFar();
  const script = ["--agent", "script", "--on", "desk", "say one; wait 2s; say two"];
  await call("", "send", "far", ...script);
  await Bun.sleep(1000);
  first.kill("SIGKILL");
  await first.exited;

  const second = await startFar();
  try {
    const last = await call("", "send", "far", "--wait", "say three");
    must(last.out.includes("three"), "a task on the second machine");
    const read = (await call("", "read", "far")).out.split("\n").map((row) => row.trim());
    must(read.filter((row) => row === "one").length === 1, "one time each word");
    must(read.filter((row) => row === "two").length === 1, "it goes on after a hard stop");
  } finally {
    second.kill();
    await second.exited;
  }
};

const server = Bun.spawn([join(process.cwd(), file), "serve"], {
  cwd: home,
  env,
  stdout: "pipe",
  stderr: "inherit",
});

try {
  await server.stdout.getReader().read();

  const page = await (await fetch("http://127.0.0.1:4719/")).text();
  const script = /src="([^"]+\.js)"/.exec(page)?.[1] ?? "none";
  const sent = await fetch(new URL(script, "http://127.0.0.1:4719/"));
  must(sent.ok && (await sent.text()).length > 10_000, "its page");

  const words =
    agent === "claude" ? "script: run echo hello > a && cat a; say Bye" : "say hello; push main";

  const { out, code } = await call("", "send", "a", "--wait", words);
  must(out.includes("hello") && code === (agent === "claude" ? 0 : 10), "a task");
  if (agent === "claude") {
    const other = await call("", "send", "b", "--agent", "codex", "--wait", words);
    must(other.out.includes("(codex ") && other.code === 0, "a task for Codex");
  }
  must((await readdir(home)).includes("turnyard.db"), "its data");
  await trySecond();
} finally {
  server.kill();
  await server.exited;
  await model.close();
  await codexModel.close();
}
