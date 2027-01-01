import { createServer } from "node:http";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { tools } from "@/host/tools";
import type { Told } from "@/host/wishes";
import type { Call } from "@/thread/shapes";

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
  const own = tools({ agents: around.agents, wish: around.wish });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), around, own],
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
  const send = (args: unknown) => ask("tools/call", { name: "send", arguments: args });
  return { calls, url, say, ask, send };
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
  expect(result.tools).toHaveLength(1);
  expect(result.tools[0]).toMatchObject({ name: "send" });
  expect(JSON.stringify(result)).toContain('"enum":["claude","codex"]');
});

test("a call reaches the thread, and a wrong one says what is wrong", async () => {
  const { calls, send } = await begin();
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
});

test("when you must answer first, the call stays open until its container ends", async () => {
  const { calls, say } = await begin({ asks: true });
  const params = { name: "send", arguments: { tasks: [{ text: "x" }, { text: "y" }] } };
  const call = say({ id: 1, method: "tools/call", params }, AbortSignal.timeout(300));
  await expect(call).rejects.toThrow();
  expect(calls).toMatchObject([{ input: "2 tasks" }]);
});
