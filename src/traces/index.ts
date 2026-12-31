import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

import { capsule, LEVELS, type Observe, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { TRACE_DAYS } from "@/thread/numbers";

// What the program did, for a person who looks for a fault. One JSON file for each day. It has
// ids, names and times, and never the words of a task. The threads do not need it: when it breaks,
// the work goes on.

const dir = tag<string>({ label: "traces.dir" });

const DAY = 24 * 3600 * 1000;

type Row = Observe.Span | Observe.Log;

const save = operation({
  label: "traces.save",
  input: z.object({ rows: z.custom<readonly Row[]>() }),
  depends: { dir },
  run: async ({ dir }, { input: { rows }, clock }) => {
    const text = rows.map((row) => {
      if ("message" in row) {
        const { time, level, message, attributes, span } = row;
        return JSON.stringify({ time, level, message, ...attributes, traceId: span?.traceId });
      }

      const { traceId, spanId, parentSpanId, name, start, end = start, status, events } = row;
      const facts = events.length ? events.map((event) => event.attributes) : undefined;
      const ms = end - start;
      return JSON.stringify({ traceId, spanId, parentSpanId, name, start, ms, status, facts });
    });
    const day = new Date(clock.currentTimeMillis()).toISOString().slice(0, 10);
    await appendFile(join(dir, `${day}.jsonl`), `${text.join("\n")}\n`);
  },
});

const clean = operation({
  label: "traces.clean",
  depends: { dir },
  run: async ({ dir }, { clock }) => {
    await mkdir(dir, { recursive: true });
    const oldest = clock.currentTimeMillis() - TRACE_DAYS * DAY;
    for (const name of await readdir(dir)) {
      if (name.endsWith(".jsonl") && Date.parse(name.slice(0, 10)) < oldest) {
        await unlink(join(dir, name));
      }
    }
  },
});

/** The first part of a run that ends. The rest of its trace comes after it. */
const FIRST = "lease.open";

/** Put it before the parts that it must see. */
export const traces = capsule({
  label: "traces",
  config: { dir: dir.required },
  hooks: {
    async start({ tap, settle, next, closing, clock, defer }) {
      const files = { role: "worker", explain: "Writes the trace files" } as const;
      await settle(clean, {}, files);

      const rows: Row[] = [];
      const runs = new Set<string>();
      tap({
        // Only the runs and the calls to the outside. The rest repeats itself all day.
        export: (span) => {
          if (span.name === FIRST) runs.add(span.traceId);
          if (runs.has(span.traceId) || span.name === "harness.callOutside") rows.push(span);
          if (span.name === "host.run") runs.delete(span.traceId);
        },
        log: (entry) => rows.push(entry),
        level: LEVELS.info,
      });
      await next();

      const loop = async () => {
        while (!closing.aborted || rows.length) {
          await clock.sleep(1000, closing).catch(() => undefined);
          const now = rows.splice(0);
          if (now.length) await settle(save, { input: { rows: now } }, files);
        }
      };
      const looping = loop();
      defer(async () => {
        await looping;
      });
    },
  },
});
