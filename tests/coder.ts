import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as rest } from "node:timers/promises";

import { makeHouse } from "./house";
import { makeModel } from "./model";

// A house with the real Claude Code and a model that plays a script.

export const closers: (() => unknown)[] = [];

export const closeAll = async () => {
  for (const close of closers.splice(0).toReversed()) await close();
};

export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd }).toString();

export const makeRepo = async () => {
  const repo = await mkdtemp(join(tmpdir(), "turnyard-repo-"));

  git(repo, "init", "--quiet");
  await writeFile(join(repo, "a.txt"), "one\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "one");

  return repo;
};

/** The small agent that speaks ACP, for `turnyard.json`. It does one thing that is not usual. */
export const makeOdd = async (mode: string, more = {}) => {
  // Its folder has other files on a real machine, and no container may see them.
  const dir = await mkdtemp(join(tmpdir(), "turnyard-odd-"));
  const file = join(dir, "odd-agent.mjs");
  await copyFile("tests/odd-agent.mjs", file);
  await chmod(file, 0o755);
  return { command: [file, mode], ...more };
};

/** Our own small agent, as one file. */
export const makeLoop = async () => {
  const dir = await mkdtemp(join(tmpdir(), "turnyard-own-"));
  const out = join(dir, "loop.js");

  execFileSync("bun", ["build", "cmds/loop.ts", "--target=bun", `--outfile=${out}`]);
  await writeFile(out, `#!/usr/bin/env bun\n${await readFile(out, "utf8")}`);
  await chmod(out, 0o755);
  return out;
};

export type Options = Parameters<typeof makeHouse>[0];

export const begin = async (options: Options = {}) => {
  const model = makeModel();
  closers.push(model.close);
  const house = await makeHouse({ claude: model.url, ...options });
  closers.push(house.close);

  const folder = (thread: string) => join(house.home, "threads", thread);
  /** Sends a script, and waits until it is done or needs an answer. */
  const send = (thread: string, script: string, ...flags: string[]) =>
    house.line(["send", thread, `script: ${script}`, "--wait", ...flags]);
  const answer = (thread: string, value: string) => house.line(["answer", thread, value, "--wait"]);
  return { model, house, folder, send, answer };
};

/** The time of a server, which the test can move on. */
export const makeLate = () => {
  let more = 0;
  const clock = {
    currentTimeMillis: () => Date.now() + more,
    currentTimeNanos: () => BigInt(Date.now() + more) * 1_000_000n,
    sleep: (ms: number, signal?: AbortSignal) => rest(ms, undefined, { signal }),
  };
  return { clock, pass: (ms: number) => (more += ms) };
};

type House = Awaited<ReturnType<typeof makeHouse>>;

/** The words that grow in a thread, each with the time when it came. */
export const watchWords = async (house: House, thread: string) => {
  const gone = new AbortController();
  closers.push(() => gone.abort());
  const got = await fetch(new URL(`threads/${thread}/lines`, house.url), {
    headers: { ...house.auth, accept: "text/event-stream" },
    signal: gone.signal,
  });
  const words: { at: number; text: string }[] = [];

  const read = async () => {
    const text = new TextDecoder();

    for await (const bytes of got.body ?? []) {
      for (const [, word = '""'] of text.decode(bytes).matchAll(/event: grow\ndata: (.*)\n/g)) {
        words.push({ at: performance.now(), text: String(JSON.parse(word)) });
      }
    }
  };

  read().catch(() => undefined);
  return words;
};

/** The containers of this house that are there. */
export const containers = (home: string) =>
  execFileSync("docker", ["ps", "--all", "--quiet", "--filter", `label=turnyard=${home}`])
    .toString()
    .trim();

/** Breaks the place where the agent of this house works, as a full memory does. */
export const breakPlace = (home: string) => {
  const box = containers(home);
  if (box) return execFileSync("docker", ["kill", box]);
  return execFileSync("pkill", ["-KILL", "-P", String(process.pid), "bwrap"]);
};

export const slow = { timeout: 120_000 };
