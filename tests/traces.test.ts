import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import type { Name } from "@/numbers/shape";
import { traces } from "@/traces";
import { collector } from "@/traces/collector";
import type { Row } from "@/traces/otlp";

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

type Call = { path: string; key: string | null; body: string };

const note: Row = { time: 1, level: 1, message: "slow", attributes: {}, span: undefined };

/** A collector that can be away. */
const makeCollector = () => {
  const calls: Call[] = [];
  const is = { status: 200 };
  const wire = async (to: string | URL | Request, options?: RequestInit) => {
    const request = new Request(to, options);
    const body = await request.text();
    if (is.status !== 200) return new Response(null, { status: is.status });

    calls.push({ path: new URL(request.url).pathname, key: request.headers.get("x-key"), body });
    return new Response("{}");
  };
  return { calls, is, wire: Object.assign(wire, { preconnect: fetch.preconnect }) };
};

const callOutside = operation({
  label: "harness.callOutside",
  run: (_, { log, obs }) => {
    obs.event("went out", { thread: "a", tries: 2, late: true, tags: ["x"], none: undefined });
    log.warn("slow", { ms: 5 });
    log.error("broken");
    log("a note");
  },
});

const fails = operation({
  label: "harness.callOutside",
  run: () => {
    throw new Error("the secret words");
  },
});

const open = operation({ label: "lease.open", run: () => undefined });

/** A run of an agent, as the traces know it: this one starts first, and ends last. */
const work = operation({
  label: "host.run",
  input: z.object({ until: z.custom<Promise<void>>() }),
  depends: { open },
  run: async ({ open }, { input: { until } }) => {
    open.run();
    await until;
  },
});

const makeWork = capsule({ label: "work", exports: { callOutside, fails, work } });

const begin = async (url?: string) => {
  const far = makeCollector();
  const seen = exits({ file: process.env.TINKER_EXITS });
  const before = createScope({ capsules: [seen] });
  const who = { version: "1.2.3", name: "two" };
  const counted: unknown[] = [];
  const count = operation({
    label: "test.count",
    input: z.custom<{ name: Name; value: number }>(),
    run: (_, { input }) => void counted.push(input),
  });
  const input = { url, headers: "x-key=a%20b, nothing", who, wire: far.wire, count };
  const { add, parts } = await before.run(collector, { input });
  await before.close();

  const dir = await mkdtemp(join(tmpdir(), "turnyard-traces-"));
  const work = makeWork();
  const capsules = [
    exits({ file: process.env.TINKER_EXITS }),
    ...parts,
    traces({ dir, also: add }),
    work,
  ];
  const scope = await createScope({ capsules }).ready;
  return { scope, far, dir, work, add, counted };
};

const files = async (dir: string) =>
  (await Promise.all((await readdir(dir)).map((name) => readFile(join(dir, name), "utf8")))).join(
    "",
  );

test("a collector gets the spans and the notes, without the words of a fault", async () => {
  const { scope, far, dir, work } = await begin("http://collector:4318/");
  scope.run(work.callOutside);
  expect(() => scope.run(work.fails)).toThrow("secret");
  await scope.close({ graceful: true });

  expect(far.calls.map(({ path }) => path)).toEqual(["/v1/traces", "/v1/logs"]);
  expect(far.calls[0]?.key).toBe("a b");
  const all = far.calls.map(({ body }) => body).join("");
  expect(all).toContain('{"key":"service.instance.id","value":{"stringValue":"two"}}');
  expect(all).toMatch(/"traceId":"[0-9a-f]{32}","spanId":"[0-9a-f]{16}"/);
  expect(all).toMatch(/"startTimeUnixNano":"\d{19}"/);
  expect(all).toContain('{"key":"tries","value":{"doubleValue":2}}');
  expect(all).toContain('{"key":"late","value":{"boolValue":true}}');
  expect(all).toContain('{"key":"tags","value":{"stringValue":"[\\"x\\"]"}}');
  expect(all).toContain('"status":{"code":2}');
  expect(all).toContain('"severityText":"WARN","body":{"stringValue":"slow"}');
  expect(all).toContain('"severityText":"ERROR"');
  expect(all).toContain('"severityText":"INFO"');
  expect(all).not.toContain("secret");
  expect(await files(dir)).toContain("harness.callOutside");
});

test("a collector that is away gets all of it later, once", { timeout: 20_000 }, async () => {
  const { scope, far, dir, work } = await begin("http://collector:4318");
  far.is.status = 503;
  scope.run(work.callOutside);
  await expect.poll(() => files(dir).catch(() => ""), { timeout: 5000 }).toContain("slow");
  await Bun.sleep(2500);
  expect(far.calls).toEqual([]);

  far.is.status = 200;
  await expect.poll(() => far.calls.length, { timeout: 5000 }).toBe(2);
  await scope.close({ graceful: true });
  expect(far.calls).toHaveLength(2);
});

test("what the collector does not take for too long gets lost, and it is counted", async () => {
  const { scope, far, add, counted } = await begin("http://collector:4318");
  far.is.status = 503;
  const rows = Array.from({ length: 20_003 }, () => note);
  if (add) scope.run(add, { input: { rows } });
  expect(counted).toEqual([{ name: "lost", value: 3 }]);

  await scope.close({ graceful: true });
});

test("a collector gets a run as a whole, when it ends", { timeout: 20_000 }, async () => {
  const { scope, far, dir, work } = await begin("http://collector:4318");
  const { promise, resolve } = Promise.withResolvers<void>();
  const run = scope.run(work.work, { input: { until: promise } });
  await expect.poll(() => files(dir).catch(() => ""), { timeout: 5000 }).toContain("lease.open");
  await Bun.sleep(2200);
  expect(far.calls).toEqual([]);

  resolve();
  await run;
  await expect.poll(() => far.calls.length, { timeout: 5000 }).toBe(1);
  expect(far.calls[0]?.body).toMatch(/lease\.open.*host\.run/);

  const next = Promise.withResolvers<void>();
  const cut = scope.run(work.work, { input: { until: next.promise } });
  const end = scope.close({ graceful: true });
  next.resolve();
  await cut;
  await end;
  expect(far.calls.at(-1)?.body).toContain("lease.open");
  expect(far.calls).toHaveLength(2);
});

test("with no collector, the traces stay in the files", async () => {
  const { scope, far, dir, work } = await begin();
  scope.run(work.callOutside);
  await scope.close({ graceful: true });
  expect(far.calls).toEqual([]);
  expect(await files(dir)).toContain("slow");
});
