import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// How we talk with `codex app-server`: one JSON message on each line, both ways.

const messageShape = z.object({
  id: z.optional(z.union([z.number(), z.string()])),
  method: z.optional(z.string()),
  params: z.optional(z.unknown()),
  result: z.optional(z.unknown()),
  error: z.optional(z.object({ message: z.string() })),
});

/** What the program says by itself. With an id, it waits for an answer. */
export type News = {
  readonly id?: number | string | undefined;
  readonly method: string;
  readonly params: unknown;
};

export type Answer =
  | { readonly kind: "ok"; readonly result: unknown }
  | { readonly kind: "no"; readonly why: string };

export type Wire = {
  readonly call: (method: string, params: unknown) => Promise<Answer>;
  readonly tell: (method: string) => void;
  /** What comes next. None: the program ended. */
  readonly next: () => Promise<News | undefined>;
  /** Its last words on the error output. */
  readonly trouble: () => string;
};

type Waiting = Map<number | string, (answer: Answer) => void>;

/** A line is an answer to a call of ours, or news. */
const hearLine = operation({
  label: "codex.hearLine",
  input: z.object({ line: z.string(), waiting: z.custom<Waiting>() }),
  run: (_, { input: { line, waiting } }): News | undefined => {
    const { id, method, params, result, error } = messageShape.parse(JSON.parse(line));
    if (method !== undefined) return { id, method, params };
    if (id === undefined) return undefined;

    waiting.get(id)?.(error ? { kind: "no", why: error.message } : { kind: "ok", result });
    waiting.delete(id);
    return undefined;
  },
});

const ENDED = "Codex ended before it answered.";

/** Reads all lines, until the program ends. */
const readAll = operation({
  label: "codex.readAll",
  input: z.object({
    program: z.custom<ChildProcessWithoutNullStreams>(),
    waiting: z.custom<Waiting>(),
    into: z.custom<WritableStreamDefaultWriter<News>>(),
  }),
  depends: { hearLine },
  run: async ({ hearLine }, { input: { program, waiting, into } }) => {
    try {
      for await (const line of createInterface({ input: program.stdout })) {
        const news = line.trim() ? hearLine.run({ input: { line, waiting } }) : undefined;
        if (news) await into.write(news);
      }
    } finally {
      for (const answer of waiting.values()) answer({ kind: "no", why: ENDED });
      waiting.clear();
      await into.close();
    }
  },
});

/** The error output of a program can hold this much for us. */
const KEPT = 1000;

export const connect = operation({
  label: "codex.connect",
  input: z.object({ program: z.custom<ChildProcessWithoutNullStreams>() }),
  depends: { readAll },
  run: ({ readAll }, { input: { program } }): Wire => {
    const waiting: Waiting = new Map();
    const news = new TransformStream<News, News>(undefined, undefined, {
      highWaterMark: Infinity,
    });
    const from = news.readable.getReader();
    let count = 0;
    let trouble = "";
    let over = false;

    // A program that ends does not read any more. Its end comes as the end of its lines.
    program.stdin.on("error", () => undefined);
    program.stderr.on("data", (bytes: Buffer) => {
      trouble = (trouble + bytes.toString()).slice(-KEPT);
    });
    program.on("error", (error) => {
      trouble = error.message;
    });
    const reading = readAll.settle({
      input: { program, waiting, into: news.writable.getWriter() },
    });
    void reading.then(() => (over = true));

    return {
      call: (method, params) =>
        new Promise((resolve) => {
          if (over) {
            resolve({ kind: "no", why: ENDED });
            return;
          }
          const id = (count += 1);
          waiting.set(id, resolve);
          program.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
        }),
      tell: (method) => void program.stdin.write(`${JSON.stringify({ method })}\n`),
      next: async () => (await from.read()).value,
      trouble: () => trouble.trim(),
    };
  },
});
