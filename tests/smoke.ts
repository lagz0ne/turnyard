import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeModel } from "./model";

// Runs a program file as you would: `bun tests/smoke.ts dist/turnyard [claude]`. With `claude`, it
// gets the real Claude Code from npm, and talks to a model that plays a script.

const [file = "", agent = "script"] = process.argv.slice(2);
const home = await mkdtemp(join(tmpdir(), "turnyard-smoke-"));
const model = makeModel();

const env = {
  ...process.env,
  TURNYARD_HOME: home,
  TURNYARD_PORT: "4719",
  TURNYARD_AGENT: agent,
  ANTHROPIC_BASE_URL: model.url,
};

/** One command, from an empty folder: nothing of this repository can help it. */
const call = async (words: string, ...args: string[]) => {
  const one = Bun.spawn([join(process.cwd(), file), ...args], {
    cwd: home,
    env,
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
  must((await call("sk-ant-api03-false", "login", "work")).code === 0, "login");
  const projects = { home: { account: "work" } };
  await writeFile(join(home, "turnyard.json"), JSON.stringify({ projects }));
}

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
  must((await readdir(home)).includes("turnyard.db"), "its data");
} finally {
  server.kill();
  await server.exited;
  await model.close();
}
