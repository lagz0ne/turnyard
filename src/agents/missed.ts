import { createHash } from "node:crypto";

import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Line } from "@/thread/shapes";

import { memoryOf, newsOf, noteOf } from "./words";

// What an agent did not hear yet. Each word has an id that goes into its session, so that a program
// that starts again hears it once.

/** The same id for the same words, so that they go to the session once. */
export const wordId = operation({
  label: "missed.wordId",
  input: z.object({ thread: z.string(), what: z.string() }),
  run: (_, { input: { thread, what } }) =>
    createHash("sha256")
      .update(JSON.stringify([thread, what]))
      .digest("hex")
      .slice(0, 32),
});

/** What the person said to the last question of the agent. */
const answerOf = operation({
  label: "missed.answerOf",
  input: z.object({ lines: z.custom<readonly Line[]>() }),
  run: (_, { input: { lines } }) => {
    const bodies = lines.map((line) => line.body);
    const asked = bodies.findLast(
      (body) => body.kind === "question" && body.question.about === "agent",
    );
    if (asked?.kind !== "question") return undefined;

    const { id, ask } = asked.question;
    const answer = bodies.findLast((body) => body.kind === "answer" && body.question === id);
    if (answer?.kind !== "answer") return undefined;
    return { id, text: `The answer to your question "${ask}": ${answer.value}` };
  },
});

export type Words = ReadonlyMap<string, string>;

/** All words of the person in these lines, each with its id. */
const wordsIn = operation({
  label: "missed.wordsIn",
  input: z.object({ thread: z.string(), lines: z.custom<readonly Line[]>() }),
  depends: { wordId, answerOf, noteOf },
  run: ({ wordId, answerOf, noteOf }, { input: { thread, lines } }): [string, string][] => {
    const tasks = lines.flatMap(({ body }) => (body.kind === "task" ? [body.task] : []));
    const all = tasks.map((task): [string, string] => {
      const note = noteOf.run({ input: { task, lines } }) ?? "";
      return [`task ${task.id}`, `${task.text}${note}`];
    });

    const answer = answerOf.run({ input: { lines } });
    if (answer) all.push([`answer ${answer.id}`, answer.text]);
    return all.map(([what, text]) => [wordId.run({ input: { thread, what } }), text]);
  },
});

/** All that it did not hear yet: new tasks, an answer, and news. */
export const missed = operation({
  label: "missed.words",
  input: z.object({
    thread: z.string(),
    lines: z.custom<readonly Line[]>(),
    /** The ids of what its session has already. */
    known: z.custom<ReadonlySet<string>>(),
    /** What the thread had before, for a session that knows nothing of it. */
    past: z.string(),
  }),
  depends: { wordsIn, memoryOf, newsOf },
  run: (deps, { input: { thread, lines, known, past }, random }): Words => {
    const all = deps.wordsIn.run({ input: { thread, lines } });
    const words = new Map(all.filter(([id]) => !known.has(id)));

    const news = deps.newsOf.run({ input: { lines } });
    if (news) words.set(random.uuid(), news);

    const [first] = words;
    if (!first) {
      const stopped = "You were stopped in the middle of this task.";
      return new Map([[random.uuid(), `${stopped} Look at what is done, and go on.`]]);
    }

    if (past) words.set(first[0], `${deps.memoryOf.run({ input: { past } })}${first[1]}`);
    return words;
  },
});
