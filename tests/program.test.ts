import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { seal } from "@/seal";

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

/** A sign-in of this folder, opened with its seal. */
const opened = async (home: string, name: string, folder = "accounts") => {
  const secret = (await readFile(join(home, "seal"), "utf8")).trim();
  const text = await readFile(join(home, folder, name), "utf8");
  const mine = seal({ secret });

  const scope = createScope({ capsules: [mine] });
  closers.push(() => scope.close());
  return scope.run(mine.open, { input: { name: `${folder}/${name}`, text } });
};

const program = async (more: Record<string, string> = {}) => {
  const home = await mkdtemp(join(tmpdir(), "turnyard-"));
  const env = {
    PATH: process.env.PATH,
    USER: "ann",
    TURNYARD_HOME: home,
    TURNYARD_PORT: String(await freePort()),
    ...more,
  };
  const start = (...args: string[]) =>
    Bun.spawn(["bun", "cmds/turnyard.ts", ...args], { env, stdout: "pipe", stderr: "pipe" });

  const call = (...args: string[]) => callWith("", ...args);
  /** A command that reads these words. */
  const callWith = async (words: string, ...args: string[]) => {
    const one = Bun.spawn(["bun", "cmds/turnyard.ts", ...args], {
      env,
      stdin: new Blob([words]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, note, code] = await Promise.all([
      new Response(one.stdout).text(),
      new Response(one.stderr).text(),
      one.exited,
    ]);
    return { out, note, code };
  };

  let chosen = false;
  const serve = async () => {
    const server = start("serve");
    closers.push(async () => {
      server.kill("SIGKILL");
      await server.exited;
    });
    const first = await server.stdout.getReader().read();
    expect(new TextDecoder().decode(first.value)).toContain("listening");

    // Once: after a new start, the project still follows it.
    if (!chosen) await call("project", "home", "--preset", "chat");
    chosen = true;

    return {
      die: async () => {
        server.kill("SIGKILL");
        await server.exited;
      },
    };
  };
  return { home, start, call, callWith, serve };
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

test("login keeps a token that only you can read", async () => {
  const { home, callWith } = await program();
  const saved = await callWith("sk-ant-oat01-false\n", "login", "work");
  expect(saved).toEqual({ code: 0, note: "", out: '"work" is signed in on this machine.\n' });

  const file = join(home, "accounts", "work");
  expect(await readFile(file, "utf8")).toMatch(/^sealed1 [\w-]+$/);
  expect(await opened(home, "work")).toBe("sk-ant-oat01-false");
  expect((await stat(file)).mode & 0o777).toBe(0o600);

  const other = await callWith("my words", "login", "work");
  expect(other).toEqual({
    code: 2,
    out: "",
    note: "This is no API key, and no token of `claude setup-token`.\n",
  });
  expect((await callWith("sk-ant-oat01-false", "login", "../key")).code).toBe(2);

  const proxy = ["--proxy", "http://127.0.0.1:8317"];
  expect((await callWith("door-key", "login", "mine", ...proxy, "--as", "work")).code).toBe(0);
  expect(await opened(home, "mine")).toBe(
    '{"url":"http://127.0.0.1:8317","key":"door-key","as":"work","agent":"claude"}',
  );
  expect(await callWith("door-key", "login", "mine", "--proxy", "here")).toMatchObject({
    code: 2,
    note: "This is no address of a proxy, no name, no agent or no key of it.\n",
  });
  expect(await opened(home, "work")).toBe("sk-ant-oat01-false");

  // A proxy has one key for each form of calls, so nobody needs to give it again.
  expect(await callWith("", "login", "mine", "--agent", "codex")).toEqual({
    code: 0,
    note: "",
    out: '"mine" pays for the calls of codex now.\n',
  });
  expect(await opened(home, "mine")).toBe(
    '{"url":"http://127.0.0.1:8317","key":"door-key","as":"work","agent":"codex"}',
  );
  expect(await callWith("", "login", "mine", "--agent", "pi")).toMatchObject({
    code: 2,
    note: "An account pays for the calls of claude or codex.\n",
  });
  expect(await callWith("", "login", "work", "--agent", "codex")).toMatchObject({
    code: 2,
    note: '"work" is no proxy on this machine. Only a proxy can pay for both.\n',
  });

  // The key for an MCP server lies in another place, so no model call can use it.
  expect(await callWith("tracker-key\n", "login", "tracker", "--server")).toMatchObject({
    code: 0,
    out: "Your agents can use tracker with it, as turnyard.json allows.\n",
  });
  const sealed = join(home, "servers", "tracker");
  expect(await opened(home, "tracker", "servers")).toBe("tracker-key");
  expect((await stat(sealed)).mode & 0o777).toBe(0o600);
  expect(await callWith("two words", "login", "tracker", "--server")).toMatchObject({
    code: 2,
    note: "This is no key.\n",
  });
  expect((await callWith("x", "login", "../x", "--server")).code).toBe(2);
});

test("a turnyard.json with a mistake stops the server", async () => {
  const { home, call } = await program();
  await writeFile(join(home, "turnyard.json"), '{ "projects": { "home": { "repos": "x" } } }');
  const { code, note } = await call("serve");

  expect(code).not.toBe(0);
  expect(note).toContain("turnyard.json: ");
  expect(note).toContain("projects.home");
});

test(
  "Claude Code goes on after a server that dies in its command",
  { timeout: 60_000 },
  async () => {
    const model = makeModel();
    closers.push(model.close);
    const { home, call, callWith, serve } = await program({
      TURNYARD_AGENT: "claude",
      ANTHROPIC_BASE_URL: model.url,
    });
    await writeFile(
      join(home, "turnyard.json"),
      '{ "projects": { "home": { "accounts": ["work"] } } }',
    );
    const server = await serve();
    // A sign-in works at once, also when the server runs already.
    await callWith("sk-ant-oat01-false", "login", "work");
    await call("send", "a", "script: run echo begins >> log && sleep 4 && echo ends >> log");
    const log = join(home, "threads", "a", "log");
    await expect
      .poll(() => readFile(log, "utf8").catch(() => ""), { timeout: 20_000 })
      .toBe("begins\n");

    await server.die();
    await serve();
    expect((await call("send", "a", "script: write after.txt x; say Bye", "--wait")).code).toBe(0);
    await Bun.sleep(4000);
    // The old container is gone with its command, and nobody ran the command again.
    expect(await readFile(log, "utf8")).toBe("begins\n");
    expect(await readFile(join(home, "threads", "a", "after.txt"), "utf8")).toBe("x");
    expect([...model.keys]).toEqual(["Bearer sk-ant-oat01-false"]);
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
  while (!seen.includes("- done.")) {
    const { value, done } = await text.read();
    if (done) throw new Error(`It ended too early: ${seen}`);
    seen += value;
  }
  follows.kill("SIGINT");
  expect(await follows.exited).toBe(130);
});

test("login to a ChatGPT plan needs the code, and a name", { timeout: 20_000 }, async () => {
  const { home, callWith } = await program({ HTTPS_PROXY: "http://127.0.0.1:9" });
  const bad = await callWith("", "login", "../key", "--chatgpt");
  expect(bad).toMatchObject({ code: 2 });
  expect(bad.note).toContain("Give the account a name of letters and numbers");

  // No network: the official Codex cannot get a code.
  const got = await callWith("", "login", "mine", "--chatgpt");
  expect(got).toMatchObject({ code: 2 });
  expect(got.note).toContain("You are not signed in. Try it again.");
  expect(await readdir(join(home, "accounts"))).toEqual([]);
});
