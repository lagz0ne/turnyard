import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { outlet } from "@/host/outlet";
import type { Caller, Told } from "@/host/wishes";
import type { Rights } from "@/presets/shapes";
import { type Asked, type Sent, USE } from "@/secrets/shapes";
import type { Call } from "@/thread/shapes";

import { makeRights } from "./rights";

// The way out to an address with a secret, by itself: who may ask, how much, and what a program hears.

const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const HOST = "api.shop.test";

type Right = NonNullable<Rights["secrets"]>;

const makeWho = (right?: Partial<Right>, more: Partial<Caller> = {}): Caller => ({
  id: "a",
  project: "home",
  role: makeRights({
    secrets: right && { use: ["any"], approval: "required", maxCalls: 9, ...right },
  }),
  ...more,
});

const makeOutlet = async (
  answers: {
    send?: (asked: Asked) => Promise<Sent>;
    wish?: (call: Call) => Promise<Told>;
  } = {},
) => {
  const home = await mkdtemp(join(tmpdir(), "turnyard-outlet-"));
  const asked: Asked[] = [];
  const wishes: Call[] = [];
  const around = capsule({
    label: "test.around",
    exports: {
      mine: operation({
        label: "test.mine",
        input: z.custom<{ who: Caller }>(),
        run: async () => [
          { name: "SHOP_KEY", hosts: [HOST], standIn: "standin-shop-key-1", isOpen: false },
        ],
      }),
      send: operation({
        label: "test.send",
        input: z.custom<Asked>(),
        run: async (_, { input }): Promise<Sent> => {
          asked.push(input);
          return (await answers.send?.(input)) ?? { kind: "got", got: new Response("fine") };
        },
      }),
      wish: operation({
        label: "test.wish",
        input: z.custom<{ thread: string; call: Call }>(),
        run: async (_, { input: { call } }): Promise<Told> => {
          wishes.push(call);
          return answers.wish?.(call);
        },
      }),
    },
  });
  const dir = join(home, "ways");
  const door = join(home, "gate");
  const out = outlet({
    ...{ dir, door },
    ...{ mine: around.mine, send: around.send, wish: around.wish },
  });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), around, out],
  }).ready;
  closers.push(() => scope.close());

  const open = (who = makeWho({}), asks = true, pass = "p") =>
    scope.run(out.open, { input: { pass, who, host: HOST, asks } });
  /** As a program in a container does it, when the gate gave it this way. */
  const call = async (path: string, body?: Uint8Array) => {
    const ca = await readFile(join(door, "ca.pem"));
    return new Promise<{ status?: number; text: string }>((resolve, reject) => {
      const method = body ? "POST" : "GET";
      const ask = request({ socketPath: path, servername: HOST, ca, method }, (got) => {
        const { statusCode: status } = got;
        void text(got).then((words) => resolve({ status, text: words }), reject);
      });
      ask.once("error", reject);
      ask.end(body);
    });
  };
  return {
    ...{ asked, wishes, dir, open, call },
    close: (pass = "p") => scope.run(out.close, { input: { pass } }),
    end: () => scope.close(),
    envFor: (who: Caller) => scope.run(out.envFor, { input: { who } }),
    has: (who?: Caller, host = HOST) => scope.run(out.has, { input: { who, host } }),
  };
};

test("only a thread with the right gets the names, and a way out", async () => {
  const { envFor, has } = await makeOutlet();
  const right = makeWho({});
  expect(await envFor(right)).toMatchObject({
    SHOP_KEY: "standin-shop-key-1",
    NODE_EXTRA_CA_CERTS: "/gate/ca.pem",
  });
  expect([await has(right), await has(right, "other.test")]).toEqual([true, false]);

  for (const who of [makeWho(), makeWho({}, { outside: true })]) {
    expect([await envFor(who), await has(who)]).toEqual([{}, false]);
  }
  expect(await has()).toBe(false);
});

test("two requests at once ask you one time, and go out after your yes", async () => {
  const told = Promise.withResolvers<Told>();
  let isOpen = false;
  const { open, call, wishes, asked } = await makeOutlet({
    send: async () =>
      isOpen
        ? { kind: "got", got: new Response("sold") }
        : { kind: "ask", name: "SHOP_KEY", hosts: [HOST] },
    wish: () => told.promise,
  });
  const path = await open();
  expect(await open()).toBe(path);

  const both = [call(path), call(path)];
  await expect.poll(() => asked.length).toBe(2);
  expect(wishes).toEqual([
    {
      name: USE,
      input: "SHOP_KEY",
      note: expect.stringContaining(`For ${HOST}.`),
      data: JSON.stringify({ project: "home", thread: "a", hosts: [HOST] }),
    },
  ]);

  isOpen = true;
  told.resolve({ end: "done", text: "" });
  expect(await Promise.all(both)).toEqual([
    { status: 200, text: "sold" },
    { status: 200, text: "sold" },
  ]);
});

test.each([
  ["your no has words", true, { end: "declined", text: "Not today." }, "Not today."],
  ["your no has none", true, { end: "declined", text: "" }, "The person said no to SHOP_KEY."],
  ["nobody can hear it", false, undefined, "did not say yes to SHOP_KEY in this thread yet"],
])("when %s, the program hears why", async (_, asks, told, why) => {
  const { open, call, wishes } = await makeOutlet({
    send: async () => ({ kind: "ask", name: "SHOP_KEY", hosts: [HOST] }),
    wish: async () => told,
  });
  const got = await call(await open(makeWho({}), asks));
  expect(got.status).toBe(403);
  expect(got.text).toContain(why);
  expect(wishes).toHaveLength(asks ? 1 : 0);
});

test("the request ends with its run, when the question goes to you", async () => {
  const { open, call, close, wishes, dir } = await makeOutlet({
    send: async () => ({ kind: "ask", name: "SHOP_KEY", hosts: [HOST] }),
  });
  const waits = call(await open()).catch(() => "cut off");
  await expect.poll(() => wishes.length).toBe(1);
  await close();
  expect(await waits).toBe("cut off");
  expect(await readdir(dir)).toEqual([]);

  // Nothing is left to close.
  expect(await close()).toBeUndefined();
});

test("so many requests, and not more, and each so large", async () => {
  const { open, call, close, asked } = await makeOutlet();
  const path = await open(makeWho({ maxCalls: 2 }));
  const large = await call(path, new Uint8Array(65 * 1024 * 1024)).catch(() => "cut off");
  if (large !== "cut off") expect(large).toMatchObject({ status: 413 });

  expect(await call(path, new Uint8Array([1, 2]))).toEqual({ status: 200, text: "fine" });
  const third = await call(path);
  expect(third.status).toBe(429);
  expect(third.text).toContain("permits 2 requests");
  expect(asked.map(({ body }) => [...body])).toEqual([[1, 2]]);

  // The next start counts again.
  await close();
  expect(await call(await open(makeWho({ maxCalls: 1 })))).toMatchObject({ status: 200 });
});

test("a fault on the way says nothing about what was in the request", async () => {
  const { open, call, end } = await makeOutlet({
    send: () => Promise.reject(new Error("real/key+with=signs-4711")),
  });
  expect(await call(await open())).toEqual({
    status: 502,
    text: JSON.stringify({ error: `Turnyard: The request to ${HOST} failed on the way.` }),
  });
  await end();
});
