import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { serve } from "@tinkered/bun";
import { exits } from "@tinkered/cli/test";
import { capsule, type Clock, createScope, operation } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, expect, test } from "vite-plus/test";

import { codexPlan } from "@/agents/codex/plan";
import { accounts } from "@/host/accounts";
import { models } from "@/host/models";
import { projects } from "@/host/projects";
import { linkGate } from "@/link/gate";
import { joins } from "@/link/joins";
import { linkKeys } from "@/link/keys";
import { records } from "@/records";
import { seal } from "@/seal";
import { memory } from "@/stores/memory";
import { papers } from "@/stores/papers";

// The API keys at the gate of the server, and a machine that uses them over the link.

const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const folder = () => mkdtemp(join(tmpdir(), "turnyard-keys-"));

const makeProvider = (answer: (request: Request) => Response | Promise<Response>) => {
  const got: { path: string; headers: Headers; body: string }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: async (request) => {
      const body = await request.clone().text();
      got.push({ path: new URL(request.url).pathname, headers: request.headers, body });
      return answer(request);
    },
  });
  closers.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}`, got };
};

const makeAccounts = (home: string, far?: ReturnType<typeof linkKeys>) => {
  const program = capsule({
    label: "keys.program",
    exports: {
      load: operation({ label: "keys.load", run: () => Promise.resolve({ file: "no" }) }),
    },
  });
  const plans = codexPlan({ program: program.load, env: {} });
  const closer = seal({ secret: "a seal for the tests, long enough" });
  const signIns = accounts({
    dir: join(home, "accounts"),
    close: closer.close,
    open: closer.open,
    enter: plans.enter,
    pass: plans.pass,
    far: far?.read,
  });
  return { signIns, parts: [program, plans, closer, signIns] };
};

/** A gate with its keys. `desk` is the machine that joined it. */
const makeGate = async (options: {
  provider: string;
  keys?: Record<string, string>;
  /** The gate that runs alone is there. */
  alone?: string;
  calls?: number;
  clock?: Clock.Handle;
}) => {
  const { provider, alone } = options;
  const home = await folder();
  const stores = memory();
  const paper = papers({ dir: home });
  const { signIns, parts } = makeAccounts(home);
  const written = records({ book: paper.book });
  const crew = joins({
    book: paper.book,
    url: "http://127.0.0.1",
    own: "here",
    record: written.write,
  });
  const work = projects({
    all: {
      shop: {
        machines: ["desk"],
        accounts: ["work", "small", "plan", "none"],
        hosts: [],
        push: "no",
        children: "no",
        image: "turnyard",
      },
      other: {
        machines: ["here"],
        accounts: ["private"],
        hosts: [],
        push: "no",
        children: "no",
        image: "turnyard",
      },
    },
  });
  const sends = models({
    providers: { claude: provider, codex: provider, chatgpt: provider },
    wire: fetch,
    signIn: signIns.read,
    accounts: { small: { calls: options.calls ?? 2 } },
    limits: stores.limits,
  });
  const way = linkGate({
    known: crew.known,
    projects: work.list,
    signIn: signIns.read,
    send: sends.send,
    alone,
  });
  const door = serve({
    port: 0,
    hostname: "127.0.0.1",
    handlers: [way],
    pages: {},
    paths: ["/gate/*", "/other"],
    stdout: { write: () => true },
  });
  const seen = exits({ file: process.env.TINKER_EXITS });
  const capsules = [seen, door, stores, paper, ...parts, written, crew, work, sends, way];
  const { clock } = options;
  const scope = await createScope(clock ? { capsules, clock } : { capsules }).ready;
  closers.push(() => scope.close());

  const save = (name: string, token: string) => scope.run(signIns.save, { input: { name, token } });
  const joinAs = async (name: string) => {
    const got = await scope.run(crew.invite, { input: { name } });
    if (got.kind === "no") throw new Error(got.why);
    return (await scope.run(crew.join, { input: { code: got.code } }))?.key ?? "";
  };

  for (const [name, token] of Object.entries(options.keys ?? {})) await save(name, token);
  const key = await joinAs("desk");
  const url = scope.resolve(serve.url).get()?.origin ?? "";
  return { url, key, save, close: () => scope.close() };
};

const makeMachine = async (
  url: string,
  key: string,
  options: {
    clock?: Clock.Handle;
    provider?: string;
    accounts?: Record<string, { calls: number }>;
    keys?: Record<string, string>;
  } = {},
) => {
  const { clock, provider = "http://127.0.0.1:9" } = options;
  const home = await folder();
  const far = linkKeys({ url, key, wire: fetch });
  const stores = memory();
  const { signIns, parts } = makeAccounts(home, far);
  const sends = models({
    providers: { claude: provider, codex: provider, chatgpt: provider },
    wire: fetch,
    signIn: signIns.read,
    accounts: options.accounts,
    limits: stores.limits,
  });
  const seen = exits({ file: process.env.TINKER_EXITS });
  const capsules = [seen, far, stores, ...parts, sends];
  const scope = await createScope(clock ? { capsules, clock } : { capsules }).ready;
  closers.push(() => scope.close());

  for (const [name, token] of Object.entries(options.keys ?? {})) {
    await scope.run(signIns.save, { input: { name, token } });
  }
  const read = (name: string) => scope.run(signIns.read, { input: { name } });
  const call = async (account: string, until = new AbortController().signal) => {
    const { got } = await scope.run(sends.send, {
      input: {
        account,
        agent: account === "gpt" ? "codex" : "claude",
        method: "POST",
        path: "/v1/messages",
        headers: { "anthropic-beta": "b", "x-turnyard-account": "private" },
        body: new TextEncoder().encode(`{"model":"m"}`),
        until,
      },
    });
    return got;
  };
  return { read, call };
};

/** The next piece of an answer, as text. None: it is over. */
const reading = ({ body }: Response) => {
  const reader = body?.getReader();
  return async () => {
    const got = await reader?.read();
    return got?.value && new TextDecoder().decode(got.value);
  };
};

const WORK = "sk-ant-api03-work";

test("a machine sees the API keys of its projects by name, and never the keys", async () => {
  const { url: provider } = makeProvider(() => Response.json({}));
  const keys = { work: WORK, plan: "sk-ant-oat01-plan", private: "sk-ant-api03-private" };
  const { url, key } = await makeGate({ provider, keys });
  const { read } = await makeMachine(url, key);

  const got = await read("work");
  expect(got).toMatchObject({ kind: "gate", url, as: "work", agent: "claude" });
  expect(JSON.stringify(got)).not.toContain(WORK);

  await expect(read("plan")).rejects.toThrow('Nobody signed in to "plan" here.');
  await expect(read("private")).rejects.toThrow('Nobody signed in to "private" here.');
  await expect(read("none")).rejects.toThrow('Nobody signed in to "none" here.');
});

test("the gate adds the key to a call, and the words of the model come as it writes them", async () => {
  let more = () => undefined as void;
  const { url: provider, got } = makeProvider(
    () =>
      new Response(
        new ReadableStream({
          start(out) {
            out.enqueue("data: one\n\n");
            more = () => {
              out.enqueue("data: two\n\n");
              out.close();
            };
          },
        }),
        { headers: { "content-type": "text/event-stream", "request-id": "r1" } },
      ),
  );
  const { url, key } = await makeGate({ provider, keys: { work: WORK } });
  const { call } = await makeMachine(url, key);

  const answer = await call("work");
  expect(answer.status).toBe(200);
  expect(answer.headers.get("request-id")).toBe("r1");
  const next = reading(answer);
  expect(await next()).toBe("data: one\n\n");
  more();
  expect(await next()).toBe("data: two\n\n");
  expect(await next()).toBeUndefined();

  expect(got).toMatchObject([{ path: "/v1/messages", body: `{"model":"m"}` }]);
  const sent = Object.fromEntries(got[0]?.headers ?? []);
  expect(sent).toMatchObject({ "x-api-key": WORK, "anthropic-beta": "b" });
  expect(Object.keys(sent)).not.toContain("authorization");
  expect(Object.keys(sent)).not.toContain("x-turnyard-account");
});

test("a no of the provider comes as it is", async () => {
  const { url: provider } = makeProvider(() =>
    Response.json({ error: "slow" }, { status: 429, headers: { "retry-after": "7" } }),
  );
  const { url, key } = await makeGate({ provider, keys: { work: WORK } });
  const { call } = await makeMachine(url, key);
  const answer = await call("work");

  expect(answer.status).toBe(429);
  expect(answer.headers.get("retry-after")).toBe("7");
  expect(await answer.json()).toEqual({ error: "slow" });
});

test("a provider that is off is a clear answer, and the agent asks again", async () => {
  const { url, key } = await makeGate({ provider: "http://127.0.0.1:9", keys: { work: WORK } });
  const { call } = await makeMachine(url, key);
  const answer = await call("work");

  expect(answer.status).toBe(502);
  expect(answer.headers.get("x-should-retry")).toBe("true");
  expect(await answer.text()).toContain("got no answer of the model");
});

test("a gate that breaks in the middle breaks the answer too", async () => {
  const { url: provider } = makeProvider(
    () =>
      new Response(
        new ReadableStream({
          async pull(out) {
            await Bun.sleep(20);
            out.enqueue("data: one\n\n");
          },
        }),
      ),
  );
  const { url, key, close } = await makeGate({ provider, keys: { work: WORK } });
  const { call } = await makeMachine(url, key);
  const answer = await call("work");

  const words = answer.text();
  await Promise.all([expect(words).rejects.toThrow(), close()]);
});

test("a long conversation goes through the gate of the server", async () => {
  const { url: provider, got } = makeProvider(() => Response.json({}));
  const { url, key } = await makeGate({ provider, keys: { work: WORK } });
  const answer = await fetch(`${url}/gate/v1/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "x-turnyard-account": "work" },
    body: JSON.stringify({ text: "a".repeat(8_000_000) }),
  });

  expect(answer.status).toBe(200);
  await answer.bytes();
  expect(got).toHaveLength(1);
});

test("nobody else gets in, and a machine gets only its accounts and only model calls", async () => {
  const { url: provider, got } = makeProvider(() => Response.json({}));
  const { url, key } = await makeGate({ provider, keys: { work: WORK, private: WORK } });
  const ask = (path: string, account: string, pass = key) =>
    fetch(url + path, {
      method: "POST",
      headers: { authorization: `Bearer ${pass}`, "x-turnyard-account": account },
      body: "{}",
    });

  expect((await ask("/gate/v1/messages", "work", "no")).status).toBe(403);
  expect((await ask("/gate/keys", "", "no")).status).toBe(403);
  expect(await (await ask("/gate/v1/messages", "private")).text()).toContain(
    'The server has no API key \\"private\\" for this machine.',
  );
  expect(await (await ask("/gate/v1/files", "work")).text()).toContain("only model calls");
  expect((await fetch(`${url}/gate/v1/messages`, { method: "POST" })).status).toBe(403);
  expect(got).toEqual([]);

  expect(await (await fetch(`${url}/gate/health`)).text()).toBe("ok\n");
  expect((await fetch(`${url}/other`)).status).toBe(404);
});

test("when the gate runs alone, the server sends each machine there", async () => {
  const { url: provider } = makeProvider(() => Response.json({ hi: 1 }));
  const gate = await makeGate({ provider, keys: { work: WORK } });
  const server = await makeGate({ provider, alone: gate.url });
  // Both know this machine from the same store. Here the keys stand for that.
  const { read } = await makeMachine(gate.url, gate.key);
  expect(await read("work")).toMatchObject({ kind: "gate", url: gate.url });

  const asked = await fetch(`${server.url}/gate/keys`, {
    headers: { authorization: `Bearer ${server.key}` },
  });
  expect(await asked.json()).toEqual({ at: gate.url });
});

test("the machine keeps what it knows while the gate is off, and hears of a new key", async () => {
  const clock = makeTestClock({ now: 1_000_000 });
  const { url: provider } = makeProvider(() => Response.json({}));
  const gate = await makeGate({ provider, keys: { work: WORK } });
  const { read } = await makeMachine(gate.url, gate.key, { clock });
  const [first, same] = await Promise.all([read("work"), read("work")]);
  expect(same).toEqual(first);

  await gate.save("work", "sk-ant-api03-new");
  expect(await read("work")).toEqual(first);
  clock.setTime(clock.currentTimeMillis() + 60_000);
  const second = await read("work");
  expect(second).toMatchObject({ kind: "gate", as: "work" });
  expect(second).not.toEqual(first);

  await gate.close();
  clock.setTime(clock.currentTimeMillis() + 60_000);
  expect(await read("work")).toEqual(second);

  const late = await makeMachine(gate.url, gate.key);
  await expect(late.read("work")).rejects.toThrow();
  const stranger = await makeGate({ provider });
  const out = await makeMachine(stranger.url, "no");
  await expect(out.read("work")).rejects.toThrow("says 403");
});

test("an account has so many calls at once as you allow, and the next ones wait in a line", async () => {
  const waits: (() => void)[] = [];
  const { url: provider, got } = makeProvider(
    () => new Promise((done) => waits.push(() => done(Response.json({})))),
  );
  const keys = { work: WORK, small: "sk-ant-api03-small" };
  const { url, key } = await makeGate({ provider, keys });
  const { call } = await makeMachine(url, key);

  const calls = [call("small"), call("small"), call("small")];
  await expect.poll(() => got.length).toBe(2);
  // Another account has its own places.
  const free = call("work");
  await expect.poll(() => got.length).toBe(3);

  // The place comes back when the whole answer is out.
  waits.shift()?.();
  await (await Promise.race(calls)).text();
  await expect.poll(() => got.length).toBe(4);

  for (const done of waits) done();
  const rest = await Promise.all([...calls, free]);
  expect(rest.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
});

test("the limit of an account counts only at the gate that has its key", async () => {
  const waits: (() => void)[] = [];
  const { url: provider, got } = makeProvider(
    () => new Promise((done) => waits.push(() => done(Response.json({})))),
  );
  const { url, key } = await makeGate({ provider, keys: { work: WORK } });
  // The machine has the same settings as the server.
  const { call } = await makeMachine(url, key, { accounts: { work: { calls: 1 } } });

  const calls = [call("work"), call("work")];
  await expect.poll(() => got.length).toBe(2);
  for (const done of waits) done();
  expect((await Promise.all(calls)).map(({ status }) => status)).toEqual([200, 200]);
});

test("a call that leaves the line gets no place, and lets the next one in", async () => {
  const waits: (() => void)[] = [];
  const { url: provider, got } = makeProvider(
    () => new Promise((done) => waits.push(() => done(Response.json({})))),
  );
  // The limit is on this machine, so no network is between.
  const own = { provider, accounts: { mine: { calls: 1 } }, keys: { mine: WORK } };
  const { call } = await makeMachine("http://127.0.0.1:9", "no", own);
  const first = call("mine");
  await expect.poll(() => got.length).toBe(1);

  const left = new AbortController();
  const gone = call("mine", left.signal);
  const last = call("mine");
  left.abort();
  await expect(gone).rejects.toThrow();
  await expect(call("mine", left.signal)).rejects.toThrow();
  expect(got.length).toBe(1);

  waits[0]?.();
  await (await first).text();
  await expect.poll(() => got.length).toBe(2);
  waits[1]?.();
  expect((await last).status).toBe(200);
});

test("a gate that closes lets a call go on for a moment only", async () => {
  const { url: provider, got } = makeProvider(() => new Promise(() => undefined));
  const { url, key, close } = await makeGate({ provider, keys: { work: WORK } });
  const { call } = await makeMachine(url, key);
  const answer = call("work");
  await expect.poll(() => got.length).toBe(1);

  await Promise.all([expect(answer).rejects.toThrow(), close()]);
});

test("a silent model does not end the call, and who waits too long comes back later", async () => {
  const clock = makeTestClock({ now: 1_000_000 });
  const waits: (() => void)[] = [];
  const { url: provider, got } = makeProvider(
    () => new Promise((done) => waits.push(() => done(Response.json({ ok: true })))),
  );
  const keys = { small: "sk-ant-api03-small" };
  const { url, key } = await makeGate({ provider, keys, calls: 1, clock });
  const ask = () =>
    fetch(`${url}/gate/v1/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "x-turnyard-account": "small" },
      body: "{}",
    });

  const first = await ask();
  await expect.poll(() => got.length).toBe(1);
  const second = await ask();
  const pieces = first.body?.getReader();
  const timer = setInterval(() => clock.setTime(clock.currentTimeMillis() + 5_000), 2);
  closers.push(() => clearInterval(timer));

  // An empty piece: still here.
  expect([...((await pieces?.read())?.value ?? [])].slice(0, 4)).toEqual([0, 0, 0, 0]);
  expect(await second.text()).toContain('All places of the account \\"small\\" are taken.');
  expect(got.length).toBe(1);

  clearInterval(timer);
  waits[0]?.();
  await pieces?.cancel();
});
