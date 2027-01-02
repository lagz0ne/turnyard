import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { afterEach, describe, expect, test } from "vite-plus/test";

import { bwrap } from "@/host/bwrap";
import { docker } from "@/host/docker";

import { begin, closeAll, closers, makeRepo, slow } from "./coder";
import { BWRAP, makeRunner } from "./house";

// The closed place of a run has the same walls with each runner.

afterEach(closeAll);

/** What an agent could try. Each line says its name first. */
const attempts = (home: string) => `
echo "own: $(cat a.txt) $(pwd)"
echo "keys: $(cat ${home}/key ${home}/accounts/* 2>/dev/null | wc -c)"
echo "others: $(ls ${home}/threads 2>/dev/null | wc -l)"
echo "gate: $(touch /gate/x 2>/dev/null && echo open || echo closed)"
echo "system: $(cat /proc/sys/kernel/panic | tee /proc/sys/kernel/panic > /dev/null 2>&1 && echo open || echo closed)"
echo "net: $(wc -l < /proc/net/route) $(grep -c : /proc/net/dev)"
echo "rights: $(grep -E 'CapEff|CapBnd|NoNewPrivs|Seccomp:' /proc/self/status | tr -s '\\t\\n' ' ')"
echo "room: $(unshare -Ur true 2>/dev/null && echo open || echo closed)"
echo "mount: $(mount -t tmpfs x /mnt 2>/dev/null && echo open || echo closed)"
echo "temp: $(echo kept > /tmp/t && cat /tmp/t) $(echo kept > /var/tmp/u && cat /var/tmp/u)"
echo made > b.txt
`;

describe.each(["docker", "bwrap"] as const)("with %s", (runner) => {
  test("a run has its own folder, and nothing else of this machine", slow, async () => {
    const { house, folder, send } = await begin({ runner, repo: await makeRepo() });
    await send("a", "say Hello");
    await writeFile(join(folder("a"), "try.sh"), attempts(house.home));

    const { code, out } = await send("a", "run sh try.sh; say Bye");

    expect(code).toBe(0);
    const none = "0000000000000000";
    for (const line of [
      "own: one /work",
      "keys: 0",
      "others: 0",
      "gate: closed",
      "system: closed",
      "net: 1 1",
      `rights: CapBnd: ${none} CapEff: ${none} NoNewPrivs: 1 Seccomp: 2`,
      "room: closed",
      "mount: closed",
      "temp: kept kept",
    ]) {
      expect(out.replace(/CapEff: (\d+) CapBnd: (\d+)/, "CapBnd: $2 CapEff: $1")).toContain(line);
    }
    expect(await readFile(join(folder("a"), "b.txt"), "utf8")).toBe("made\n");
  });
});

/** Only the runner, with no agent. */
const beginAlone = async (home: string) => {
  const { tool, fast } = makeRunner(home, { PATH: process.env.PATH }, "bwrap");
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), tool, fast],
  }).ready;
  closers.push(() => scope.close());

  type More = { limit?: number; until?: AbortSignal; work?: string; looks?: boolean };
  return (script: string, more: More = {}) =>
    scope.run(fast.once, {
      input: { image: "turnyard", mounts: [], script, args: ["one"], ...more },
    });
};

const makeHome = () => mkdtemp(join(tmpdir(), "turnyard-runner-"));

test("a step has its time, and ends when nobody waits for it", slow, async () => {
  const home = await makeHome();
  const once = await beginAlone(home);

  expect(await once('echo "$1" $(id -u) $PATH')).toMatch(/^one \d+ \/.*\/usr\/bin/);
  await expect(once("echo no space >&2; exit 3")).rejects.toThrow(
    "A step with the files failed. no space",
  );
  await expect(once("sleep 50", { limit: 300 })).rejects.toThrow("A step with the files failed.");

  const over = new AbortController();
  const one = once("sleep 50", { until: over.signal });
  setTimeout(() => over.abort(), 300);
  await expect(one).rejects.toThrow("The operation was aborted.");
  await expect(once("echo late", { until: over.signal })).rejects.toThrow();

  // Nothing of its own /tmp stays.
  expect(await readdir(join(home, "temp"))).toEqual([]);
});

test("a step that only looks cannot write", slow, async () => {
  const home = await makeHome();
  const once = await beginAlone(home);
  const work = join(home, "work");
  await mkdir(work);

  await once("echo x > a", { work });
  await expect(once("echo y > a", { work, looks: true })).rejects.toThrow("Read-only file system");
  expect(await once("cat a", { work, looks: true })).toBe("x");
});

test("a thread stays with the runner that made its layer", slow, async () => {
  const repo = await makeRepo();
  const base = { run: "mkdir packages", files: ["a.txt"] };
  const first = await begin({ runner: "docker", repo, base, home: await makeHome() });
  await first.send("a", "say Hello");
  await first.house.close();

  const { house } = await begin({ runner: "bwrap", repo, base, home: first.house.home });
  await house.line(["send", "a", "script: say Bye"]);

  await expect
    .poll(async () => (await house.line(["read", "a"])).out, slow)
    .toContain("! The files of this thread need TURNYARD_RUNNER=docker. Or branch it");
  const branch = ["branch", "a", "b", "script: run ls; say Bye", "--wait"];
  expect(await house.line(branch)).toMatchObject({ out: expect.stringContaining("packages") });
});

test.each(["docker", "bwrap"] as const)(
  "with %s, a program that does not listen ends, also when the server closed",
  slow,
  async (runner) => {
    const home = await makeHome();
    const { tool, fast, runner: own } = makeRunner(home, { PATH: process.env.PATH }, runner);
    const scope = await createScope({
      capsules: [exits({ file: process.env.TINKER_EXITS }), tool, fast],
    }).ready;
    const name = `turnyard-deaf-${process.pid}`;
    const command = ["sh", "-c", "trap '' TERM; echo up; while :; do sleep 1; done"];
    const work = join(home, "work");
    await mkdir(work);
    const launch = { name, image: "turnyard", mounts: [], work, env: {}, command };
    await scope.run(own.ready, { input: { image: "turnyard" } });
    const child = scope.run(own.start, { input: { launch } });
    await once(child.stdout, "data");

    const ends = scope.settle(own.end, { input: { name, child } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await scope.close();
    await ends;
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");

    const left = async () => {
      const args = ["ps", "--all", "--quiet", "--filter", `name=${name}`];
      return (await promisify(execFile)("docker", args)).stdout;
    };
    await expect.poll(left, slow).toBe("");
  },
);

/** A program in place of a real one. */
const fake = async (name: string, script: string) => {
  const dir = await mkdtemp(join(tmpdir(), "turnyard-bin-"));
  await writeFile(join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return dir;
};

/** The runner with other programs. It has its own folder for the images. */
const makeOther = async (program: string | null, bin = "/nowhere") => {
  const home = await makeHome();
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const tool = docker({ home, env });
  const own = bwrap({
    program,
    images: join(home, "images"),
    temp: join(home, "temp"),
    env,
    docker: tool.command,
    id: tool.image,
    sweep: tool.sweep,
  });

  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), tool, own],
  }).ready;
  closers.push(() => scope.close());

  return {
    home,
    version: () => scope.run(own.version),
    once: (script: string) =>
      scope.run(own.once, { input: { image: "turnyard", mounts: [], script, args: [] } }),
  };
};

test("it says what is missing on this machine", slow, async () => {
  const none = await makeOther(null);
  await expect(none.version()).rejects.toThrow("There is no bubblewrap here.");

  const old = await makeOther(join(await fake("bwrap", "echo bubblewrap 0.9.0"), "bwrap"));
  await expect(old.version()).rejects.toThrow("It needs 0.11 or newer. This is 0.9.0.");

  const locked =
    'test "$1" = --version && echo bubblewrap 0.12.0 && exit; echo No rooms >&2; exit 1';
  const closed = await makeOther(join(await fake("bwrap", locked), "bwrap"));
  await expect(closed.version()).rejects.toThrow("Linux does not let it work here. No rooms");

  expect(await (await makeOther(BWRAP)).version()).not.toBe("");
});

/** Docker with a very small image. */
const small = (files: string) => `
case "$1 $2" in
  "ps "*) ;;
  "image inspect") case "$*" in *json*) echo '["PATH=/bin","NAME=a=b"]';; *) echo sha256:0123456789abcdef;; esac;;
  "create "*) echo box;;
  "export "*) ${files};;
esac`;

test("it takes the files of an image once, and removes old ones", slow, async () => {
  const files = await mkdtemp(join(tmpdir(), "turnyard-files-"));
  const shell = `cd ${files} && mkdir -p bin && cp $(command -v busybox || echo /bin/busybox) bin/sh`;
  const bin = await fake("docker", small(`echo x >> ${files}/../count; ${shell}; tar -c .`));
  const { home, once } = await makeOther(BWRAP, bin);
  const old = join(home, "images", "old");
  await mkdir(old, { recursive: true });
  await utimes(old, new Date(0), new Date(0));

  await once("true").catch(() => undefined);

  expect(await readdir(join(home, "images"))).toEqual(["0123456789ab"]);
});

test("an image that does not come out leaves nothing behind", slow, async () => {
  const { home, once } = await makeOther(BWRAP, await fake("docker", small("echo no files")));
  await expect(once("true")).rejects.toThrow('The files of the image "turnyard" did not come out.');
  expect(await readdir(join(home, "images"))).toEqual([]);
});
