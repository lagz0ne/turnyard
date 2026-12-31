import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { makeModel } from "./model";

// The real program, on a real disk. It is stopped the hard way, as a machine that loses its power.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = z.object({ port: z.number() }).parse(server.address());
      server.close(() => resolve(port));
    });
  });

const program = async (more: Record<string, string> = {}) => {
  const home = await mkdtemp(join(tmpdir(), "turnyard-"));
  const env = {
    PATH: process.env.PATH,
    USER: "duke",
    TURNYARD_HOME: home,
    TURNYARD_PORT: String(await freePort()),
    ...more,
  };
  const start = (...args: string[]) =>
    Bun.spawn(["bun", "cmds/turnyard.ts", ...args], { env, stdout: "pipe", stderr: "pipe" });

  const call = async (...args: string[]) => {
    const one = start(...args);
    const [out, note, code] = await Promise.all([
      new Response(one.stdout).text(),
      new Response(one.stderr).text(),
      one.exited,
    ]);
    return { out, note, code };
  };

  const serve = async () => {
    const server = start("serve");
    closers.push(async () => {
      server.kill("SIGKILL");
      await server.exited;
    });
    const first = await server.stdout.getReader().read();
    expect(new TextDecoder().decode(first.value)).toContain("listening");
    return {
      die: async () => {
        server.kill("SIGKILL");
        await server.exited;
      },
    };
  };
  return { home, start, call, serve };
};

test("a task goes through the command line, asks twice, and is done", async () => {
  const { call, serve } = await program();
  await serve();

  const sent = await call("send", "shop", "push main; ask Which? | red | blue; say Bye", "--wait");
  expect(sent.code).toBe(10);
  expect(sent.out).toContain('? May it "push main"?');

  const may = await call("answer", "shop", "1", "--wait");
  expect(may.code).toBe(10);
  expect(may.out).toContain("done. Pushed main.");

  const list = await call("list");
  expect(list.out).toMatch(/needs you +shop/);
  const why = await call("why", "shop");
  expect(why.out).toContain("It waits for you: Which?");

  const last = await call("answer", "shop", "blue", "--wait");
  expect(last).toMatchObject({ code: 0, note: "" });
  expect(last.out).toContain('Done, with "blue".');

  expect(await call("read", "nobody")).toMatchObject({ code: 1, note: 'There is no "nobody".\n' });
  expect(await call("dance")).toMatchObject({ code: 2, out: "" });
});

test("a server that dies in the middle goes on where it was", { timeout: 30_000 }, async () => {
  const { home, call, serve } = await program();
  const words = Array.from({ length: 12 }, (_, i) => `say ${i}`).join("; ");
  let server = await serve();
  for (const thread of ["a", "b"]) await call("send", thread, `${words}; push ${thread}`);

  for (let deaths = 0; deaths < 4; deaths += 1) {
    await Bun.sleep(90);
    await server.die();
    server = await serve();
  }

  for (const thread of ["a", "b"]) {
    const waits = await call("send", thread, "say after", "--wait");
    expect(waits.code).toBe(10);
    expect((await call("answer", thread, "yes", "--wait")).code).toBe(0);

    const { out } = await call("read", thread, "--json");
    const kinds = z.object({ n: z.number(), body: z.looseObject({ kind: z.string() }) });
    const lines = out
      .trim()
      .split("\n")
      .map((line) => kinds.parse(JSON.parse(line)));
    expect(lines.map((line) => line.n)).toEqual(lines.map((_, i) => i + 1));

    const said = lines.filter(({ body }) => body.kind === "text").map(({ body }) => body.text);
    expect(said.slice(0, 12)).toEqual(Array.from({ length: 12 }, (_, i) => String(i)));
  }

  const pushes = (await readFile(join(home, "pushes.jsonl"), "utf8")).trim().split("\n");
  const names = pushes.map((line) => z.object({ input: z.string() }).parse(JSON.parse(line)).input);
  expect(names.toSorted()).toEqual(["a", "b"]);
});

test(
  "Claude Code goes on after a server that dies in its command",
  { timeout: 30_000 },
  async () => {
    const model = makeModel();
    closers.push(model.close);
    const { home, call, serve } = await program({
      TURNYARD_AGENT: "claude",
      ANTHROPIC_BASE_URL: model.url,
      CLAUDE_CODE_OAUTH_TOKEN: "not passed on",
    });
    await writeFile(join(home, "claude-token"), "false-token\n");
    const server = await serve();
    const command = "echo begins >> log; sleep 3; echo ends >> log";
    expect((await call("send", "a", `script: run ${command}`, "--wait")).code).toBe(10);
    await call("answer", "a", "yes");
    const log = join(home, "threads", "a", "log");
    await expect
      .poll(() => readFile(log, "utf8").catch(() => ""), { timeout: 5000 })
      .toBe("begins\n");

    await server.die();
    await serve();
    await call("send", "a", "script: write after.txt x; say Bye", "--wait");
    await Bun.sleep(3000);
    // The old program is gone with its command, and nobody ran the command again.
    expect(await readFile(log, "utf8")).toBe("begins\n");
    expect(await readFile(join(home, "threads", "a", "after.txt"), "utf8")).toBe("x");
    expect([...model.keys]).toEqual(["Bearer false-token"]);
  },
);

test("a second server cannot use the same folder", async () => {
  const { call, serve } = await program();
  await serve();
  const second = await call("serve");
  expect(second.code).not.toBe(0);
  expect(second.note).toContain("Another Turnyard uses this folder already");
});

test("Ctrl+C ends a command that follows", async () => {
  const { start, call, serve } = await program();
  await serve();
  await call("send", "a", "say one", "--wait");

  const follows = start("read", "a", "--follow");
  const text = follows.stdout.pipeThrough(new TextDecoderStream()).getReader();
  let seen = "";
  while (!seen.includes("- done.")) seen += (await text.read()).value ?? "";
  follows.kill("SIGINT");
  expect(await follows.exited).toBe(130);
});
