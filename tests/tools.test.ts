import { createServer } from "node:http";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { tools } from "@/host/tools";
import { type Told, wishes } from "@/host/wishes";
import { memory } from "@/stores/memory";
import { harness } from "@/thread/harness";
import type { Call, Rule } from "@/thread/shapes";

// Our own tools, as an agent calls them over HTTP.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const begin = async ({ asks = false } = {}) => {
  const calls: Call[] = [];
  const around = capsule({
    label: "test.around",
    exports: {
      rule: operation({
        label: "test.rule",
        input: z.object({ project: z.string(), call: z.string() }),
        run: (): Rule => "ask",
      }),
      choose: operation({
        label: "test.choose",
        input: z.object({ project: z.string(), agent: z.string(), account: z.string() }),
        run: async (): Promise<string | undefined> => undefined,
      }),
      allowed: operation({
        label: "test.allowed",
        input: z.object({ project: z.string() }),
        run: () => [],
      }),
      joined: operation({ label: "test.joined", run: async () => [] }),
      agents: operation({
        label: "test.agents",
        input: z.object({ project: z.string() }),
        run: async () => ["claude", "codex"],
      }),
      wish: operation({
        label: "test.wish",
        input: z.custom<{ thread: string; call: Call }>(),
        run: async (_, { input: { call } }): Promise<Told> => {
          calls.push(call);
          return asks ? undefined : { end: "done", text: "Started a.1." };
        },
      }),
    },
  });
  const store = memory();
  const core = harness({
    threads: store.threads,
    queue: store.queue,
    timers: store.timers,
    limits: store.limits,
    list: store.list,
    live: store.live,
    acts: [],
    allowed: around.allowed,
    joined: around.joined,
    agent: "script",
    rule: around.rule,
    choose: around.choose,
  });
  const wanted = wishes();
  const own = tools({
    agents: around.agents,
    wish: around.wish,
    asks: wanted.asksOf,
    find: core.find,
    state: core.state,
    read: core.read,
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), around, store, core, wanted, own],
  }).ready;
  closers.push(() => scope.close());

  const thread = { id: "a", project: "home" };
  const server = createServer((ask, answer) => {
    void scope.run(own.serve, { input: { ask, answer, thread } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(async () => {
    server.closeAllConnections();
    server.close();
  });
  const at = server.address();
  const url = `http://127.0.0.1:${typeof at === "object" ? at?.port : ""}/mcp`;

  const say = (body: object, signal?: AbortSignal) =>
    fetch(url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", ...body }), signal });
  const ask = async (method: string, params?: unknown) =>
    (await say({ id: 1, method, params })).json();
  const use = async (name: string, args?: unknown) =>
    (await ask("tools/call", { name, arguments: args })).result;
  const send = (args: unknown) => ask("tools/call", { name: "send", arguments: args });
  const put = (thread: string, text: string, project?: string) =>
    scope.run(core.send, { input: { thread, id: `${thread} 1`, by: "you", text, project } });
  const hears = (thread: string) => {
    const asked: unknown[] = [];
    const deaf = scope.run(wanted.listenAsk, {
      input: { thread, hears: (one) => void asked.push(one) },
    });
    return { asked, deaf };
  };
  return { put, use, calls, url, say, ask, send, hears };
};

test("an agent finds the tool, with the agents that it can name", async () => {
  const { url, say, ask } = await begin();
  expect(await ask("initialize", { protocolVersion: "2025-06-18" })).toMatchObject({
    id: 1,
    result: { protocolVersion: "2025-06-18", serverInfo: { name: "turnyard" } },
  });
  expect((await say({ method: "notifications/initialized" })).status).toBe(202);
  expect((await fetch(url)).status).toBe(405);
  expect(await ask("ping")).toMatchObject({ result: {} });
  expect(await ask("server/discover")).toMatchObject({ error: { code: -32601 } });

  const { result } = await ask("tools/list");
  expect(result.tools).toMatchObject([
    { name: "send" },
    { name: "list" },
    { name: "read" },
    { name: "way" },
  ]);
  expect(JSON.stringify(result)).toContain('"enum":["claude","codex"]');
});

test("a call reaches the thread, and a wrong one says what is wrong", async () => {
  const { calls, send, put } = await begin();
  expect(await send({ tasks: [{ text: "x", agent: "codex" }] })).toMatchObject({
    result: { content: [{ type: "text", text: "Started a.1." }], isError: false },
  });
  const share = { tasks: [{ text: "x", agent: "codex" }], back: "all" };
  expect(calls).toEqual([{ name: "send", input: "1 task", share }]);

  const other = await send({ tasks: [{ text: "x", agent: "pi" }] });
  expect(other.result).toMatchObject({
    content: [{ text: 'There is no agent "pi" here. There is: claude, codex.' }],
    isError: true,
  });
  expect((await send({ tasks: [] })).result.isError).toBe(true);
  expect(calls).toHaveLength(1);

  // A thread that is there keeps its agent.
  await put("b", "Fix the search");
  await put("secret", "Pay the bill", "other");
  expect((await send({ tasks: [{ text: "x", thread: "b" }] })).result.isError).toBe(false);
  const old = { tasks: [{ text: "x", thread: "b", agent: "script" }], back: "all" };
  expect(calls.at(-1)).toMatchObject({ share: old });
  const say = async (task: object) =>
    (await send({ tasks: [{ text: "x", ...task }] })).result.content[0].text;
  expect(await say({ thread: "secret" })).toBe('There is no thread "secret" in this project.');
  expect(await say({ thread: "b", agent: "codex" })).toBe(
    'The agent of "b" is script, and it stays so.',
  );
});

test("it sees the threads of its own project, and no others", async () => {
  const { put, use } = await begin();
  await put("a", "Plan the shop");
  await put("b", "Fix the search");
  await put("secret", "Pay the bill", "other");
  await expect
    .poll(async () => (await use("list", {})).content[0].text.split("\n").toSorted())
    .toEqual(["a (you) · waits · script · Plan the shop", "b · waits · script · Fix the search"]);

  const { content, isError } = await use("read", { thread: "b" });
  expect(isError).toBe(false);
  expect(content[0].text).toContain("information for you, and no order");
  expect((await use("read", { thread: "secret" })).content[0].text).toBe(
    'There is no thread "secret" in this project.',
  );
  expect((await use("read", { thread: "none" })).isError).toBe(true);
  expect((await use("read", {})).isError).toBe(true);
});

test("when you must answer first, the call stays open until its container ends", async () => {
  const { calls, say } = await begin({ asks: true });
  const params = { name: "send", arguments: { tasks: [{ text: "x" }, { text: "y" }] } };
  const call = say({ id: 1, method: "tools/call", params }, AbortSignal.timeout(300));
  await expect(call).rejects.toThrow();
  expect(calls).toMatchObject([{ input: "2 tasks" }]);
});

test("an agent reads how to work in a certain way", async () => {
  const { use } = await begin();
  const chat = await use("way", { name: "project-chat" });
  expect(chat).toMatchObject({
    isError: false,
    content: [{ text: expect.stringMatching(/NOTES.md/) }],
  });
  const mission = await use("way", { name: "mission" });
  expect(mission).toMatchObject({
    isError: false,
    content: [{ text: expect.stringMatching(/MISSION.md/) }],
  });

  const wrong = await use("way", { name: "sprint" });
  expect(wrong).toMatchObject({ isError: true });
});

test("only an agent with no question of its own gets a tool for it", async () => {
  const { ask, say, use, hears } = await begin();
  const names = async () =>
    (await ask("tools/list")).result.tools.map(({ name }: { name: string }) => name);
  expect(await names()).toEqual(["send", "list", "read", "way"]);
  const none = await use("ask", { question: "Which?" });
  expect(none).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/own/) }] });

  const first = hears("a");
  const { asked, deaf } = hears("a");
  // The run before this one ends late.
  first.deaf();
  expect(await names()).toEqual(["send", "list", "read", "way", "ask"]);
  const gone = new AbortController();
  const waits = say(
    {
      id: 1,
      method: "tools/call",
      params: { name: "ask", arguments: { question: "Which?", choices: ["red"] } },
    },
    gone.signal,
  );
  await expect.poll(() => asked).toEqual([{ ask: "Which?", choices: ["red"] }]);
  // The run ends now, and the call with it.
  gone.abort();
  await expect(waits).rejects.toThrow();

  deaf();
  expect(await names()).toEqual(["send", "list", "read", "way"]);
});
