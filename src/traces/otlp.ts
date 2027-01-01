import { capsule, LEVELS, type Observe, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { countSlot } from "@/numbers/shape";

// Sends what the program did to a collector, in the words of OpenTelemetry: OTLP over HTTP, as JSON.
// The files have it all already, and no work waits for this. So a collector that is away for long
// misses the oldest rows.

/** The address of the collector, such as `http://127.0.0.1:4318`. */
const url = tag<string>({ label: "otlp.url" });

/** What it wants to see with each call, such as a key. */
const headers = tag<Readonly<Record<string, string>>>({ label: "otlp.headers" });

const wire = tag<typeof fetch>({ label: "otlp.wire" });

/** Who says it: the version of the program, and the name of this server or machine. */
const who = tag<{ readonly version: string; readonly name: string }>({ label: "otlp.who" });

/** So many rows wait for a collector that is away. */
const MOST = 20_000;

/** So many go out in one call. */
const ONCE = 500;

const SOON = 2000;

type Facts = Readonly<Record<string, unknown>>;

const valueOf = operation({
  label: "otlp.valueOf",
  input: z.unknown(),
  run: (_, { input }) => {
    if (typeof input === "boolean") return { boolValue: input };
    if (typeof input === "number") return { doubleValue: input };
    return { stringValue: typeof input === "string" ? input : JSON.stringify(input) };
  },
});

const factsOf = operation({
  label: "otlp.factsOf",
  input: z.custom<Facts>(),
  depends: { valueOf },
  run: ({ valueOf }, { input }) =>
    Object.entries(input)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => ({ key, value: valueOf.run({ input: value }) })),
});

const nano = operation({
  label: "otlp.nano",
  input: z.number(),
  run: (_, { input }) => String(BigInt(Math.round(input * 1000)) * 1000n),
});

const spanOf = operation({
  label: "otlp.spanOf",
  input: z.custom<Observe.Span>(),
  depends: { factsOf, nano },
  run: ({ factsOf, nano }, { input: span }) => ({
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
    name: span.name,
    kind: 1,
    startTimeUnixNano: nano.run({ input: span.start }),
    endTimeUnixNano: nano.run({ input: span.end ?? span.start }),
    attributes: factsOf.run({ input: span.attributes }),
    events: span.events.map(({ name, time, attributes }) => ({
      name,
      timeUnixNano: nano.run({ input: time }),
      attributes: factsOf.run({ input: attributes }),
    })),
    // The cause of a fault can have words of a person in it. So only the files of the thread say it.
    status: { code: span.status === "failed" ? 2 : 1 },
  }),
});

const logOf = operation({
  label: "otlp.logOf",
  input: z.custom<Observe.Log>(),
  depends: { factsOf, nano },
  run: ({ factsOf, nano }, { input: { time, level, message, attributes, span } }) => {
    const [severityNumber, severityText] =
      level >= LEVELS.error ? [17, "ERROR"] : level >= LEVELS.warn ? [13, "WARN"] : [9, "INFO"];
    return {
      timeUnixNano: nano.run({ input: time }),
      severityNumber,
      severityText,
      body: { stringValue: message },
      attributes: factsOf.run({ input: attributes }),
      traceId: span?.traceId,
      spanId: span?.spanId,
    };
  },
});

export type Row = Observe.Span | Observe.Log;

const post = operation({
  label: "otlp.post",
  input: z.object({ path: z.string(), body: z.custom<object>() }),
  depends: { url: url.required, headers: headers.required, wire: wire.required },
  run: async ({ url, headers, wire }, { input: { path, body }, signal }) => {
    const answer = await wire(`${url.replace(/\/$/, "")}/v1/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    await answer.body?.cancel();
    // It wants to hear it again later. With any other answer, the same rows would fail again.
    const later = answer.status === 429 || answer.status >= 500;
    if (later) throw new Error(`The collector says ${answer.status}.`);
  },
});

const sendOnce = operation({
  label: "otlp.sendOnce",
  input: z.object({ rows: z.custom<readonly Row[]>() }),
  depends: { who: who.required, factsOf, spanOf, logOf, post },
  run: async ({ who, factsOf, spanOf, logOf, post }, { input: { rows } }) => {
    const facts = {
      "service.name": "turnyard",
      "service.version": who.version,
      "service.instance.id": who.name,
    };
    const from = { attributes: factsOf.run({ input: facts }) };
    const scope = { name: "turnyard" };
    const spans = rows.flatMap((row) => ("message" in row ? [] : [spanOf.run({ input: row })]));
    const logRecords = rows.flatMap((row) => ("message" in row ? [logOf.run({ input: row })] : []));

    const traces = { resourceSpans: [{ resource: from, scopeSpans: [{ scope, spans }] }] };
    if (spans.length) await post.run({ input: { path: "traces", body: traces } });
    const logs = { resourceLogs: [{ resource: from, scopeLogs: [{ scope, logRecords }] }] };
    if (logRecords.length) await post.run({ input: { path: "logs", body: logs } });
  },
});

const waiting = resource({ label: "otlp.waiting", factory: (): { rows: Row[] } => ({ rows: [] }) });

const add = operation({
  label: "otlp.add",
  input: z.object({ rows: z.custom<readonly Row[]>() }),
  depends: { waiting, count: countSlot.required },
  run: ({ waiting, count }, { input: { rows } }) => {
    const all = [...waiting.rows, ...rows];
    waiting.rows = all.slice(-MOST);
    const value = all.length - waiting.rows.length;
    if (value) count.run({ input: { name: "lost", value } });
  },
});

/** Sends what waits. What the collector does not take now waits for the next time. */
const flush = operation({
  label: "otlp.flush",
  depends: { waiting, sendOnce },
  run: async ({ waiting, sendOnce }) => {
    while (waiting.rows.length) {
      const now = waiting.rows.slice(0, ONCE);
      const got = await sendOnce.settle({ input: { rows: now } });
      if (got.status !== "success") return;

      const sent = new Set(now);
      waiting.rows = waiting.rows.filter((row) => !sent.has(row));
    }
  },
});

/** Put it before `traces`, which has its last rows at the stop: the first part closes last. */
export const otlp = capsule({
  label: "otlp",
  config: {
    url: url.required,
    headers: headers.required,
    wire: wire.required,
    who: who.required,
    count: countSlot.required,
  },
  exports: { add },
  hooks: {
    async start({ next, settle, closing, clock, defer }) {
      const sends = { role: "worker", explain: "Sends the traces to a collector" } as const;
      await next();

      const loop = async () => {
        while (!closing.aborted) {
          await settle(flush, { signal: closing }, sends);
          await clock.sleep(SOON, closing).catch(() => undefined);
        }
      };
      const looping = loop();
      defer(async () => {
        await looping;
      });
    },
    async close({ settle, next }) {
      await settle(flush, {}, { role: "worker", explain: "Sends the last traces" });
      return next();
    },
  },
});
