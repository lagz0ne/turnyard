import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

import { capsule, LEVELS, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { TRACE_DAYS } from "@/thread/numbers";

import type { Row } from "./otlp";

// What the program did, for a person who looks for a fault. One JSON file for each day. It has
// ids, names and times, and never the words of a task. The threads do not need it: when it breaks,
// the work goes on.

const dir = tag<string>({ label: "traces.dir" });

/** A collector gets them too. */
const alsoSlot = tag<Operation.Handle<void, { rows: readonly Row[] }>>({ label: "traces.also" });

const DAY = 24 * 3600 * 1000;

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

const LAST = "host.run";

const held = resource({
  label: "traces.held",
  factory: () => ({
    /** What is not in the file yet. */
    rows: new Array<Row>(),
    /** What the collector did not get yet. */
    far: new Array<Row>(),
    /** The parts of each run that goes on. A collector gets a run as a whole: then it can keep the slow
     * ones, and the ones with a fault. */
    runs: new Map<string, Row[]>(),
  }),
});

/** Writes what came since the last time. */
const saveAll = operation({
  label: "traces.saveAll",
  depends: { held, save, also: alsoSlot.optional },
  run: async ({ held, save, also }) => {
    const rows = held.rows.splice(0);
    const far = held.far.splice(0);
    if (also.present && far.length) also.value.run({ input: { rows: far } });
    if (rows.length) await save.run({ input: { rows } });
  },
});

/** The runs that this stop ends. */
const endRuns = operation({
  label: "traces.endRuns",
  depends: { held },
  run: ({ held: { far, runs } }) => {
    for (const run of runs.values()) {
      for (const row of run) far.push(row);
    }
    runs.clear();
  },
});

/** Put it before the parts that it must see. */
export const traces = capsule({
  label: "traces",
  config: {
    dir: dir.required,
    /** None: only the files. */
    also: alsoSlot.optional,
  },
  hooks: {
    async start({ tap, load, settle, next, closing, clock, defer }) {
      const files = { role: "worker", explain: "Writes the trace files" } as const;
      await settle(clean, {}, files);

      const { rows, far, runs } = await load(held, files);
      tap({
        // Only the runs and the calls to the outside. The rest repeats itself all day.
        export: (span) => {
          if (span.name === FIRST) runs.set(span.traceId, []);
          const run = runs.get(span.traceId);
          if (!run && span.name !== "harness.callOutside") return;

          rows.push(span);
          (run ?? far).push(span);
          if (run && span.name === LAST) {
            for (const row of run) far.push(row);
            runs.delete(span.traceId);
          }
        },
        log: (entry) => {
          rows.push(entry);
          far.push(entry);
        },
        level: LEVELS.info,
      });
      await next();

      const loop = async () => {
        while (!closing.aborted) {
          await settle(saveAll, {}, files);
          await clock.sleep(1000, closing).catch(() => undefined);
        }
      };
      const looping = loop();
      defer(async () => {
        await looping;
      });
    },
    async close({ settle, next }) {
      const last = { role: "worker", explain: "Writes the last trace rows" } as const;
      await settle(endRuns, {}, last);
      await settle(saveAll, {}, last);
      return next();
    },
  },
});
