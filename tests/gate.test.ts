import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { codexPlan } from "@/agents/codex/plan";
import { accounts, type Coder, type SignIn } from "@/host/accounts";
import { gate } from "@/host/gate";
import { models } from "@/host/models";
import type { Word } from "@/host/payers";
import type { Caller } from "@/host/wishes";
import { seal } from "@/seal";
import { memory } from "@/stores/memory";

import { makeRenewer, signIn } from "./chatgpt";

// The gate by itself, with a provider that does what no real one should do.

const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const makeProvider = (answer: (request: Request) => Response | Promise<Response>) => {
  const got: { path: string; headers: Headers; body: string }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const { headers, url } = request;
      got.push({ path: new URL(url).pathname, headers, body: await request.clone().text() });
      return answer(request);
    },
  });
  closers.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}`, got, stop: () => server.stop(true) };
};

/** `plan` is what the official Codex gets, when it renews a ChatGPT plan. */
const begin = async (
  provider: string,
  plan: Record<string, string> = {},
  file = resolve("node_modules/.bin/codex"),
) => {
  const home = await mkdtemp(join(tmpdir(), "turnyard-gate-"));
  const dir = join(home, "gate");
  const official = capsule({
    label: "gate.official",
    exports: {
      load: operation({
        label: "gate.load",
        run: () => Promise.resolve({ file }),
      }),
    },
  });
  const plans = codexPlan({ program: official.load, env: plan });
  const closer = seal({ secret: "a seal for the tests, long enough" });
  const signIns = accounts({
    dir: join(home, "accounts"),
    close: closer.close,
    open: closer.open,
    enter: plans.enter,
    pass: plans.pass,
  });
  /** What the gate heard about each account. */
  const news: [string, Word][] = [];
  const broken = capsule({
    label: "gate.broken",
    exports: {
      /** Work that is not done yet when the server begins to close. */
      wait: operation({ label: "gate.waits", run: () => Bun.sleep(300) }),
      news: operation({
        label: "gate.heardNews",
        input: z.custom<{ account: string; signIn: SignIn; word: Word }>(),
        run: (_, { input: { account, word } }) => {
          news.push([account, word]);
          return Promise.resolve();
        },
      }),
      git: operation({
        label: "gate.brokenGit",
        input: z.custom<{ ask: IncomingMessage; answer: ServerResponse; thread: Caller }>(),
        run: (_, { input: { answer, thread } }): Promise<void> => {
          if (thread.id === "late") answer.writeHead(200).write("half");
          throw new Error("No repository here.");
        },
      }),
      has: operation({
        label: "gate.hasNone",
        input: z.object({ who: z.optional(z.custom<Caller>()), host: z.string() }),
        run: (_, { input: { host } }): Promise<boolean> =>
          host === "unsure.test"
            ? Promise.reject(new Error("Nobody knows."))
            : Promise.resolve(false),
      }),
      way: operation({
        label: "gate.noWay",
        input: z.object({
          pass: z.string(),
          who: z.custom<Caller>(),
          host: z.string(),
          asks: z.boolean(),
        }),
        run: (): Promise<string> => Promise.reject(new Error("There is no way.")),
      }),
      shut: operation({
        label: "gate.noShut",
        input: z.object({ pass: z.string() }),
        run: () => Promise.resolve(),
      }),
      tools: operation({
        label: "gate.brokenTools",
        input: z.custom<{ ask: IncomingMessage; answer: ServerResponse; thread: Caller }>(),
        run: (): Promise<void> => {
          throw new Error("No tools here.");
        },
      }),
    },
  });
  const stores = memory();
  const sends = models({
    providers: { claude: provider, codex: provider, chatgpt: `${provider}/plan/` },
    wire: fetch,
    signIn: signIns.read,
    news: broken.news,
    accounts: { small: { calls: 2 }, cheap: { models: ["deepseek/flash"] } },
    limits: stores.limits,
  });
  const door = gate({
    dir,
    signIn: signIns.read,
    send: sends.send,
    git: broken.git,
    tools: broken.tools,
    has: broken.has,
    way: broken.way,
    shut: broken.shut,
  });
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      official,
      plans,
      closer,
      signIns,
      broken,
      stores,
      sends,
      door,
    ],
  }).ready;
  closers.push(() => scope.close());

  const change = (name: string, agent: string) =>
    scope.run(signIns.change, { input: { name, agent } });
  const save = (
    name: string,
    token: string,
    proxy?: { url: string; as?: string; agent?: string },
  ) => scope.run(signIns.save, { input: { name, token, proxy } });
  const open = (account: string, id = "a", agent: Coder = "claude") =>
    scope.run(door.open, {
      input: { grant: { hosts: [], run: { account, agent, thread: { id, project: "home" } } } },
    });
  const call = (
    pass: string,
    path = "/v1/messages",
    as = `Bearer ${pass}`,
    key = "mine",
    body = "{}",
  ) =>
    fetch(`http://gate${path}`, {
      unix: join(dir, "gate.sock"),
      method: "POST",
      body,
      redirect: "manual",
      headers: { authorization: as, "x-api-key": key, "anthropic-beta": "b" },
    });
  const wait = () => scope.run(broken.wait);
  const leave = () => scope.close();
  const bare = (hosts: string[]) => scope.run(door.openWay, { input: { hosts } });
  const read = (name: string) => scope.run(signIns.read, { input: { name } });
  const enter = (name: string) => scope.run(signIns.enter, { input: { name } });
  return { home, save, change, open, call, bare, wait, leave, read, enter, news };
};

test("an account with models pays for no other one", async () => {
  const asked: string[] = [];
  const provider = Bun.serve({
    port: 0,
    fetch: async (ask) => {
      asked.push(await ask.text());
      return Response.json({});
    },
  });
  closers.push(() => provider.stop(true));
  const { save, open, call } = await begin("http://127.0.0.1:9");
  await save("cheap", "a-key", { url: provider.url.href });
  const { pass } = await open("cheap");
  const ask = (model: string) =>
    call(pass, "/v1/messages", `Bearer ${pass}`, "mine", JSON.stringify({ model }));

  expect((await ask("deepseek/flash")).status).toBe(200);
  const no = await ask("claude-opus-5-6");
  expect(no.status).toBe(403);
  expect(await no.text()).toContain("pays only for deepseek/flash, and not for claude-opus-5-6.");
  expect(asked).toEqual(['{"model":"deepseek/flash"}']);
});

test("an account has a name, and a key or the token of a plan", async () => {
  const { home, save, read } = await begin("http://127.0.0.1:9");
  expect(await save("work", " sk-ant-oat01-a\n")).toEqual({ kind: "saved" });
  expect(await read("work")).toEqual({ kind: "plan", token: "sk-ant-oat01-a", agent: "claude" });

  expect(await save("../work", "sk-ant-oat01-a")).toEqual({ kind: "bad name" });
  expect(await save("home", "my words")).toEqual({ kind: "bad token" });
  expect(await readdir(join(home, "accounts"))).toEqual(["work"]);
});

test("each pass uses its own account, and ends with its run", async () => {
  const { url, got } = makeProvider(() => Response.json({}));
  const { save, open, call } = await begin(url);
  await save("work", "sk-ant-oat01-work");
  await save("home", "sk-ant-oat01-home");

  const one = await open("work");
  const two = await open("home");
  expect((await call(one.pass)).status).toBe(200);
  expect((await call(two.pass)).status).toBe(200);
  expect(got.map(({ headers }) => headers.get("authorization"))).toEqual([
    "Bearer sk-ant-oat01-work",
    "Bearer sk-ant-oat01-home",
  ]);
  expect(got[0]?.headers.get("x-api-key")).toBeNull();
  expect(got[0]?.headers.get("anthropic-beta")).toBe("b");

  one.end();
  expect((await call(one.pass)).status).toBe(401);
  expect((await call(two.pass)).status).toBe(200);
});

test("a last call while the server closes breaks nothing", async () => {
  const provider = makeProvider(() => Response.json({}));
  const { home, save, open, call, wait, leave } = await begin(provider.url);
  await save("work", "sk-ant-oat01-work");
  const { pass } = await open("work");
  expect((await call(pass)).status).toBe(200);
  const works = wait();

  const closes = leave();
  await Bun.sleep(100);

  // A call for the model, and a call for a way out.
  const starts = Date.now();
  await expect(call(pass)).rejects.toThrow();
  const socket = connect(join(home, "gate", "gate.sock"), () =>
    socket.write("CONNECT registry.npmjs.org:443 HTTP/1.1\r\nHost: a\r\n\r\n"),
  );
  expect(await text(socket)).toBe("");
  expect(Date.now() - starts).toBeLessThan(150);
  await Promise.all([works, closes]);
  expect(provider.got).toHaveLength(1);
});

test("the sign-in goes to the provider only", async () => {
  const other = makeProvider(() => Response.json({}));
  const { url, got } = makeProvider(() => Response.redirect(other.url, 307));
  const { save, open, call } = await begin(url);
  await save("work", "sk-ant-oat01-work");
  const { pass } = await open("work");

  expect((await call(pass)).status).toBe(307);
  expect(got).toHaveLength(1);
  for (const path of ["/v1/files", "//evil.test/v1/messages", "/v1/messages/../files"]) {
    expect((await call(pass, path)).status).toBe(403);
  }
  expect(got).toHaveLength(1);
  expect(other.got).toHaveLength(0);
});

test("with no sign-in or no provider the agent gets a clear answer", async () => {
  const { url, stop } = makeProvider(() => Response.json({}));
  const { home, save, open, call } = await begin(url);
  await expect(open("work")).rejects.toThrow("Run: turnyard login work");

  await save("work", "sk-ant-oat01-work");
  const { pass } = await open("work");
  expect((await call(pass)).status).toBe(200);
  await stop();
  const gone = await call(pass);
  expect(gone.status).toBe(502);
  expect(await gone.text()).not.toContain("sk-ant-oat01-work");

  // A sign-in with a broken file is not sent, and not shown.
  await writeFile(join(home, "accounts", "work"), "sk-ant\noat01-work");
  expect(await (await call(pass)).text()).not.toContain("oat01-work");
});

test("an API key goes out as a key, and a container shows its pass as one", async () => {
  const { url, got } = makeProvider(() => new Response("{}"));
  const { save, open, call } = await begin(url);
  await save("paid", "sk-ant-api03-paid");
  const { pass, kind } = await open("paid");

  expect(kind).toBe("key");
  expect((await call("", "/v1/messages", "", pass)).status).toBe(200);
  expect(got[0]?.headers.get("x-api-key")).toBe("sk-ant-api03-paid");
  expect(got[0]?.headers.get("authorization")).toBeNull();
});

test("a proxy gets its own key, and the name of the account before the model", async () => {
  const { url, got } = makeProvider(() => Response.json({}));
  const { save, open, call } = await begin("http://127.0.0.1:9");
  expect(await save("work", "door-key\n", { url: `${url}/one/`, as: "work" })).toEqual({
    kind: "saved",
  });
  const { pass, kind } = await open("work");
  const ask = (model: string) =>
    call("", "/v1/messages?beta=true", "", pass, `{"z":1,"model":"${model}","a":[2.50,"é"]}`);

  expect(kind).toBe("key");
  expect((await ask("claude-opus-5-6")).status).toBe(200);
  expect(got[0]?.path).toBe("/one/v1/messages");
  expect(got[0]?.headers.get("authorization")).toBe("Bearer door-key");
  expect(got[0]?.headers.get("x-api-key")).toBeNull();
  // The order of its parts stays, so the cache of the provider can work.
  expect(got[0]?.body).toBe('{"z":1,"model":"work/claude-opus-5-6","a":[2.5,"é"]}');

  // A container cannot choose another account.
  const other = await ask("home/claude-opus-5-6");
  expect(other.status).toBe(403);
  expect(await other.text()).toContain("A call cannot name an account.");
  expect(got).toHaveLength(1);
});

test("a proxy with one account gets each call as it is", async () => {
  const { url, got } = makeProvider(() => Response.json({}));
  const { save, open, call } = await begin("http://127.0.0.1:9");
  expect(await save("work", "", { url })).toEqual({ kind: "bad token" });
  expect(await save("work", "door-key", { url: "my proxy" })).toEqual({ kind: "bad token" });
  expect(await save("work", "door-key", { url, as: "a/b" })).toEqual({ kind: "bad token" });
  await save("work", "door-key", { url });
  const { pass } = await open("work");

  const body = '{"model":"any/model", "b": 1}';
  expect((await call("", "/v1/messages", "", pass, body)).status).toBe(200);
  expect(got[0]?.body).toBe(body);
});

test("when Git breaks, the container hears why", async () => {
  const { url } = makeProvider(() => new Response("{}"));
  const { save, open, call } = await begin(url);
  await save("work", "sk-ant-oat01-work");
  const { pass } = await open("work");
  const got = await call(pass, "/git/git-receive-pack");
  expect(got.status).toBe(502);
  expect(await got.text()).toBe("No repository here.");

  const { pass: late } = await open("work", "late");
  await expect(call(late, "/git/git-receive-pack").then((one) => one.text())).rejects.toThrow();
});

test("a pass with no account gets only the listed addresses", async () => {
  const { url, got } = makeProvider(() => Response.json({}));
  const { home, call, bare } = await begin(url);
  const far = createServer((socket) => socket.end("far"));
  const port = await new Promise<number>((resolve) => {
    far.listen(0, "127.0.0.1", () =>
      resolve(z.object({ port: z.number() }).parse(far.address()).port),
    );
  });
  closers.push(() => far.close());

  const { pass } = await bare([`127.0.0.1:${port}`]);
  expect((await call(pass)).status).toBe(401);
  expect(got).toEqual([]);

  const through = async (to: string) => {
    const socket = connect(join(home, "gate", "gate.sock"));
    const words = Buffer.from(`run:${pass}`).toString("base64");
    socket.write(
      `CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\nProxy-Authorization: Basic ${words}\r\n\r\n`,
    );
    return text(socket);
  };
  expect(await through(`127.0.0.1:${port}`)).toMatch(/200 OK[^]*far$/);
  expect(await through("127.0.0.1:1")).toContain("403");
});

test("it counts the tokens of each answer, in pieces or as a whole", async () => {
  const usage = { input_tokens: 5, cache_creation_input_tokens: 20, cache_read_input_tokens: 300 };
  const start = { type: "message_start", message: { usage: { ...usage, output_tokens: 1 } } };
  const end = { type: "message_delta", usage: { output_tokens: 40 } };
  const text = [start, { type: "ping" }, end, { usage: "nonsense" }]
    .map((one) => `data: ${JSON.stringify(one)}\n\n`)
    .join("");
  const bytes = new TextEncoder().encode(`${text}data: {"usage" broken\n\n`);
  const inPieces = () =>
    new ReadableStream({
      start: (to) => {
        for (let at = 0; at < bytes.length; at += 7) to.enqueue(bytes.slice(at, at + 7));
        to.close();
      },
    });
  const provider = makeProvider(async (request) =>
    (await request.text()) === "whole"
      ? Response.json({ usage: { input_tokens: 1000, output_tokens: 2 } })
      : new Response(inPieces()),
  );
  const { save, open, call } = await begin(provider.url);
  await save("work", "sk-ant-api03-mine");
  const { pass, used } = await open("work");

  expect(used()).toEqual({ fresh: 0, written: 0, cached: 0, out: 0, size: 0 });
  // The agent gets all of it, as it was.
  const got = await call(pass);
  expect(await got.text()).toBe(new TextDecoder().decode(bytes));
  expect(used()).toEqual({ fresh: 5, written: 20, cached: 300, out: 40, size: 325 });

  await (await call(pass, undefined, undefined, undefined, "whole")).text();
  expect(used()).toEqual({ fresh: 1005, written: 20, cached: 300, out: 42, size: 1000 });
});

test("Codex gets its own provider, its own paths, and its tokens count", async () => {
  const usage = {
    input_tokens: 320,
    input_tokens_details: { cached_tokens: 300 },
    output_tokens: 40,
  };
  const end = { type: "response.completed", response: { usage } };
  const { url, got } = makeProvider(() => new Response(`data: ${JSON.stringify(end)}\n\n`));
  const { save, open, call } = await begin(url);
  await save("work", "sk-proj-false");
  const { pass, kind, used } = await open("work", "a", "codex");

  expect(kind).toBe("key");
  expect((await call(pass)).status).toBe(403);
  expect(await (await call(pass, "/v1/responses")).text()).toContain("completed");
  expect(got.map(({ path }) => path)).toEqual(["/v1/responses"]);
  expect(got[0]?.headers.get("authorization")).toBe("Bearer sk-proj-false");
  expect(used()).toEqual({ fresh: 20, written: 0, cached: 300, out: 40, size: 320 });
});

test("a full account says when it has room, in its words or beside them", async () => {
  let answer = () => new Response("Slow down.", { status: 429, headers: { "retry-after": "60" } });
  const { url } = makeProvider(() => answer());
  const { save, open, call } = await begin(url);
  await save("work", "sk-proj-false");
  const { pass, resets } = await open("work", "a", "codex");
  expect(resets()).toBe(0);

  const before = Date.now();
  expect((await call(pass, "/v1/responses")).status).toBe(429);
  expect(resets()).toBeGreaterThanOrEqual(before + 60_000);

  answer = () => Response.json({ error: { resets_at: 4_000_000_000 } }, { status: 429 });
  const full = await call(pass, "/v1/responses");
  // The agent hears it too.
  expect(await full.json()).toEqual({ error: { resets_at: 4_000_000_000 } });
  expect(resets()).toBe(4_000_000_000_000);

  // Words that were cut off do not hide the time beside them.
  answer = () => new Response('{"error": {', { status: 429, headers: { "retry-after": "60" } });
  await call(pass, "/v1/responses");
  expect(resets()).toBeGreaterThanOrEqual(before + 60_000);
  expect(resets()).toBeLessThan(4_000_000_000_000);
});

test("the gate hears what each answer says about the account", async () => {
  let answer = () => Response.json({});
  const { url } = makeProvider(() => answer());
  const { save, open, call, news } = await begin(url);
  await save("work", "sk-ant-oat01-work");
  const { pass, resets } = await open("work");

  const hears = async (status: number, body = "{}", headers = {}) => {
    answer = () => new Response(body, { status, headers });
    await (await call(pass)).text();
    return news.splice(0);
  };
  const plan = {
    "anthropic-ratelimit-unified-status": "rejected",
    "anthropic-ratelimit-unified-reset": "4000000000",
  };

  expect(await hears(200)).toEqual([["work", { kind: "works" }]]);
  expect(await hears(401)).toEqual([["work", { kind: "refused" }]]);
  expect(await hears(403, "OAuth token has been revoked.")).toEqual([
    ["work", { kind: "refused" }],
  ]);
  const until = 4_000_000_000_000;
  expect(await hears(429, "{}", plan)).toEqual([["work", { kind: "full", until }]]);
  expect(resets()).toBe(until);
  // These say nothing about the account: a model that is not yours, too many calls, a fault.
  expect(await hears(403)).toEqual([]);
  expect(await hears(429, "{}", { "retry-after": "1" })).toEqual([]);
  expect(await hears(500)).toEqual([]);
});

test("a proxy is for one agent", async () => {
  const { url, got } = makeProvider(() => Response.json({}));
  const { save, open, call, change, read } = await begin("http://127.0.0.1:9");
  expect(await save("work", "door-key", { url, agent: "pi" })).toEqual({ kind: "bad token" });
  expect(await save("work", "door-key", { url, agent: "codex" })).toEqual({ kind: "saved" });

  const { pass } = await open("work", "a", "codex");
  expect((await call(pass, "/v1/responses")).status).toBe(200);
  expect((await call(pass, "/v1/chat/completions")).status).toBe(200);
  expect((await call(pass, "/v1/files")).status).toBe(403);

  // The same proxy, with the same key, can change to the calls of the other one.
  expect(await change("work", "pi")).toEqual({ kind: "bad agent" });
  expect(await change("none", "claude")).toEqual({ kind: "no proxy" });
  expect(await change("work", "claude")).toEqual({ kind: "saved" });
  expect(await read("work")).toEqual({
    kind: "proxy",
    url,
    key: "door-key",
    agent: "claude",
  });
  expect(got[0]?.headers.get("authorization")).toBe("Bearer door-key");
});

test("a ChatGPT plan has its own place, and the call names it there", async () => {
  const { url, got } = makeProvider(() => Response.json({}));
  const { home, open, call } = await begin(url);
  const pass = await signIn(join(home, "accounts", "mine"), 864_000);

  const { pass: own } = await open("mine", "a", "codex");
  expect((await call(own, "/v1/responses")).status).toBe(200);
  const [one] = got;
  expect(one?.path).toBe("/plan/responses");
  expect(one?.headers.get("authorization")).toBe(`Bearer ${pass}`);
  expect(one?.headers.get("chatgpt-account-id")).toBe("acct-1");
});

test("the official Codex renews a plan, once for all calls", { timeout: 20_000 }, async () => {
  const renewer = makeRenewer();
  closers.push(renewer.close);
  const { home, read } = await begin("http://127.0.0.1:9", renewer.env);
  const old = await signIn(join(home, "accounts", "mine"), 30);

  const all = await Promise.all([read("mine"), read("mine"), read("mine")]);
  const passes = all.map((one) => (one.kind === "chatgpt" ? one.token : one.kind));
  expect(new Set(passes).size).toBe(1);
  expect(passes).not.toContain(old);
  const asked = renewer.asked.length;
  await read("mine");
  expect(renewer.asked).toHaveLength(asked);
});

test("a plan that ended says how to sign in again", { timeout: 20_000 }, async () => {
  const renewer = makeRenewer();
  closers.push(renewer.close);
  renewer.end();
  const { home, open } = await begin("http://127.0.0.1:9", renewer.env);
  await signIn(join(home, "accounts", "mine"), -30);

  await expect(open("mine", "a", "codex")).rejects.toThrow("run: turnyard login mine --chatgpt");
});

test("who does not sign in to a plan has no account", { timeout: 20_000 }, async () => {
  const { home, save, enter } = await begin("http://127.0.0.1:9", {
    HTTPS_PROXY: "http://127.0.0.1:9",
  });
  await save("mine", "sk-proj-a");
  expect(await enter("../mine")).toEqual({ kind: "bad name" });
  expect(await enter("mine")).toEqual({ kind: "not in" });
  expect(await readdir(join(home, "accounts"))).toEqual(["mine"]);
});

test("a new plan takes the place of the old account of that name", async () => {
  const given = await mkdtemp(join(tmpdir(), "turnyard-plan-"));
  const pass = await signIn(given, 864_000);
  // You cannot sign in to the real one in a test, so this program only leaves what it leaves.
  const file = join(given, "codex");
  const lines = ["#!/bin/sh", '[ "$1 $2" = "login --device-auth" ] || exit 1'];
  const copy = `exec cp "${given}/auth.json" "$CODEX_HOME/"`;
  await writeFile(file, [...lines, copy, ""].join("\n"), { mode: 0o755 });

  const env = { PATH: process.env.PATH ?? "" };
  const { home, save, enter, read } = await begin("http://127.0.0.1:9", env, file);
  await save("mine", "sk-proj-a");
  expect(await enter("mine")).toEqual({ kind: "saved" });
  const plan = { kind: "chatgpt", token: pass, id: "acct-1", agent: "codex" };
  expect(await read("mine")).toEqual(plan);
  expect(await enter("mine")).toEqual({ kind: "saved" });
  expect(await readdir(join(home, "accounts"))).toEqual(["mine"]);

  await save("mine", "sk-proj-b");
  expect(await read("mine")).toEqual({ kind: "key", token: "sk-proj-b", agent: "codex" });
});
