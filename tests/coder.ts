import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

export type Options = Parameters<typeof makeHouse>[0];

export const begin = async (options: Options = {}) => {
  const model = makeModel();
  closers.push(model.close);
  const house = await makeHouse({ claude: model.url, ...options });
  closers.push(house.close);

  const folder = (thread: string) => join(house.home, "threads", thread);
  /** Sends a script, and waits until it is done or needs an answer. */
  const send = (thread: string, script: string) =>
    house.line(["send", thread, `script: ${script}`, "--wait"]);
  const answer = (thread: string, value: string) => house.line(["answer", thread, value, "--wait"]);
  return { model, house, folder, send, answer };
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

export const slow = { timeout: 60_000 };
