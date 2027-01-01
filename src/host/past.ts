import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Body, Line, Thread } from "@/thread/shapes";

import { readSlot } from "./lease";

// A thread as text, for an agent that cannot go on with its own session: the session is lost, or
// the agent cannot branch it. Our lines are the history.

/** The end of a long past matters most. This is about 10,000 tokens. */
const MOST = 40_000;

/** A call shows this many characters. */
const SHOWN = 200;

/** The lines after one, until the end of a task. None: all of them. */
export const linesAfter = operation({
  label: "past.linesAfter",
  input: z.object({ thread: z.string(), after: z.number(), task: z.optional(z.string()) }),
  depends: { read: readSlot.required },
  run: async ({ read }, { input: { thread, after, task } }) => {
    const lines: Line[] = [];
    for (;;) {
      const next = await read.run({ input: { thread, after: lines.at(-1)?.n ?? after } });
      const last = next.findIndex(({ body }) => body.kind === "close" && body.task === task);
      if (last >= 0) return [...lines, ...next.slice(0, last + 1)];
      if (!next.length) return lines;
      lines.push(...next);
    }
  },
});

/** One line, as an agent reads it. `who` worked in the thread. None: nobody needs it. */
export const wordsOf = operation({
  label: "past.wordsOf",
  input: z.object({ body: z.custom<Body>(), who: z.string() }),
  run: (_, { input: { body, who } }) => {
    switch (body.kind) {
      case "task":
        return `${body.task.results ? "Results" : "Person"}: ${body.task.text}`;
      case "text":
        return `${who}: ${body.text}`;
      case "did":
        return `${who} ran ${body.name}: ${body.input.slice(0, SHOWN)}`;
      case "question":
        return `${who} asked: ${body.question.ask}`;
      case "answer":
        return `Person: ${body.value}`;
      case "moved":
        return "(From here on, another machine does this work. It has the files of the last save. What Git ignores, such as installed packages, is not there.)";
      case "close":
        return body.text && `${who}: ${body.text}`;
      case "run":
      case "session":
      case "work":
      case "wanted":
      case "outcome":
      case "saved":
      case "unsaved":
      case "joined":
      case "shared":
      case "back":
      case "used":
      case "summary":
      case "fault":
        return undefined;
    }
  },
});

/** All that a thread had before now, without the tasks of the turn that runs. */
export const pastOf = operation({
  label: "host.past",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { linesAfter, wordsOf },
  run: async ({ linesAfter, wordsOf }, { input: { thread } }) => {
    const { id, origin, turn } = thread;
    const before = origin
      ? await linesAfter.run({ input: { ...origin, after: 0, task: origin.task } })
      : [];
    const own = await linesAfter.run({ input: { thread: id, after: 0 } });
    const from = turn?.from ?? Infinity;
    const old = [...before, ...own.filter(({ n, body }) => n < from || body.kind !== "task")];

    const all = old
      .flatMap(({ body }) => wordsOf.run({ input: { body, who: "You" } }) || [])
      .join("\n\n");
    return all.length > MOST ? `(The start is left out.)\n${all.slice(-MOST)}` : all;
  },
});
