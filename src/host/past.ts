import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Body, Line, Task, Thread } from "@/thread/shapes";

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

/** How to read the entries. */
export const WHO =
  "Each entry starts at the edge with who said it. A line that is moved in belongs to the entry above it, whatever it says.";

/** The words of one entry. All lines after the first one move in: so nobody can write an entry in
 * the name of somebody else. */
export const moveIn = operation({
  label: "past.moveIn",
  input: z.string(),
  run: (_, { input }) =>
    input.replaceAll(/\r\n?|[\v\f\u0085\u2028\u2029]/g, "\n").replaceAll(/\n(?=[^\n])/g, "\n  "),
});

/** Who wrote this task. */
const writerOf = operation({
  label: "past.writerOf",
  input: z.object({ task: z.custom<Task>() }),
  run: (_, { input: { task } }) => {
    if (task.results) return "Results";
    return task.other ? `The agent of the thread "${task.by}"` : "Person";
  },
});

/** One line, as an agent reads it. `who` worked in the thread. None: nobody needs it. */
export const wordsOf = operation({
  label: "past.wordsOf",
  input: z.object({ body: z.custom<Body>(), who: z.string() }),
  depends: { moveIn, writerOf },
  run: ({ moveIn, writerOf }, { input: { body, who } }) => {
    switch (body.kind) {
      case "task": {
        const { task } = body;
        return moveIn.run({ input: `${writerOf.run({ input: { task } })}: ${task.text}` });
      }
      case "text":
        return moveIn.run({ input: `${who}: ${body.text}` });
      case "did":
        return moveIn.run({ input: `${who} ran ${body.name}: ${body.input.slice(0, SHOWN)}` });
      case "question":
        return moveIn.run({ input: `${who} asked: ${body.question.ask}` });
      case "answer":
        return moveIn.run({ input: `Person: ${body.value}` });
      case "checked":
        return moveIn.run({
          input: `The check ${body.passed ? "passed" : "failed"} ${body.when} the work: ${body.run}`,
        });
      case "moved":
        return "(From here on, another machine does this work. It has the files of the last save. What Git ignores, such as installed packages, is not there.)";
      case "handoff":
        return moveIn.run({ input: `${who} went on in a fresh session. Next: ${body.next}` });
      case "close":
        return body.text && moveIn.run({ input: `${who}: ${body.text}` });
      case "run":
      case "session":
      case "work":
      case "wanted":
      case "outcome":
      case "saved":
      case "unsaved":
      case "joined":
      case "takes":
      case "changed":
      case "shared":
      case "back":
      case "used":
      case "summary":
      case "full":
      case "lacks":
      case "fault":
        return undefined;
    }
  },
});

/** The newest entries that fit. What is left of the first one moves in: its name is gone. */
export const newestOf = operation({
  label: "past.newestOf",
  input: z.object({ entries: z.array(z.string()), most: z.number() }),
  run: (_, { input: { entries, most } }) => {
    const all = entries.join("\n\n");
    return all.length > most
      ? `(The start is left out.)\n\n  ${all.slice(-most).trimStart()}`
      : all;
  },
});

/** These lines, without the ones that nobody needs. */
export const entriesIn = operation({
  label: "past.entriesIn",
  input: z.object({ lines: z.custom<readonly Pick<Line, "body">[]>(), who: z.string() }),
  depends: { wordsOf },
  run: ({ wordsOf }, { input: { lines, who } }) =>
    lines.flatMap(({ body }) => wordsOf.run({ input: { body, who } }) || []),
});

/** All that a thread had before now, without the tasks of the turn that runs. */
export const pastOf = operation({
  label: "host.past",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { linesAfter, entriesIn, newestOf },
  run: async ({ linesAfter, entriesIn, newestOf }, { input: { thread } }) => {
    const { id, origin, turn } = thread;
    const before = origin
      ? await linesAfter.run({ input: { ...origin, after: 0, task: origin.task } })
      : [];
    const own = await linesAfter.run({ input: { thread: id, after: 0 } });
    const from = turn?.from ?? Infinity;
    const old = [...before, ...own.filter(({ n, body }) => n < from || body.kind !== "task")];

    const entries = entriesIn.run({ input: { lines: old, who: "You" } });
    return entries.length ? `${WHO}\n\n${newestOf.run({ input: { entries, most: MOST } })}` : "";
  },
});
