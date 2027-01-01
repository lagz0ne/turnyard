import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Line, Thread } from "@/thread/shapes";

import { comment } from "./hub";
import { type Issue, keepIssue } from "./kept";
import { endText, questionText } from "./words";

// From a thread to GitHub: a question, and the end of a task. Only of tasks that came from there:
// an issue can be public, and what you write on the page is not for it.

type Op<T, I> = Operation.Handle<T, I>;

export const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({
  label: "bridge.state",
});

export const readSlot = tag<Op<Promise<readonly Line[]>, { thread: string; after: number }>>({
  label: "bridge.read",
});

/** Before the line: the clock of GitHub can be behind ours. */
const EARLY = 5 * 60_000;

const ours = operation({
  label: "bridge.ours",
  input: z.string(),
  run: (_, { input }) => input.startsWith("github-"),
});

/** The question of this line, when it still waits and its task came from there. */
const askedIn = operation({
  label: "bridge.askedIn",
  input: z.object({ line: z.custom<Line>(), thread: z.custom<Thread>() }),
  depends: { ours },
  run: ({ ours }, { input: { line, thread } }) => {
    const { body } = line;
    if (body.kind !== "question" || thread.question?.id !== body.question.id) return undefined;
    return ours.run({ input: thread.turn?.task.id ?? "" }) ? body.question : undefined;
  },
});

/** What the issue hears of a line. */
const newsOf = operation({
  label: "bridge.newsOf",
  input: z.object({ line: z.custom<Line>(), thread: z.custom<Thread>() }),
  depends: { ours, askedIn, endText, questionText },
  run: ({ ours, askedIn, endText, questionText }, { input: { line, thread } }) => {
    const { body } = line;
    if (body.kind === "close") {
      const { task, end, text } = body;
      if (!ours.run({ input: task })) return undefined;
      return { text: endText.run({ input: { end, text } }) };
    }

    const question = askedIn.run({ input: { line, thread } });
    if (!question) return undefined;
    return { text: questionText.run({ input: { question } }), question: question.id };
  },
});

/** Tells an issue each new line that is for it. */
export const tellIssue = operation({
  label: "bridge.tellIssue",
  input: z.object({ thread: z.string(), issue: z.custom<Issue>() }),
  depends: {
    state: stateSlot.required,
    read: readSlot.required,
    newsOf,
    comment,
    keepIssue,
  },
  run: async (deps, { input: { thread: id, issue }, signal }) => {
    const { state, read, newsOf, comment, keepIssue } = deps;
    const thread = await state.run({ input: { thread: id } });
    if (!thread || thread.last <= issue.told) return;

    let now = issue;
    for (const line of await read.run({ input: { thread: id, after: issue.told } })) {
      now = { ...now, told: line.n };
      const news = newsOf.run({ input: { line, thread } });
      if (!news) continue;

      const { repo, number } = issue;
      const mark = `${id} ${line.n}`;
      const since = line.at - EARLY;
      const input = { repo, number, mark, text: news.text, since };
      const got = await comment.run({ input, signal });
      if (news.question !== undefined && got !== undefined) {
        now = { ...now, asked: { question: news.question, comment: got } };
      }
      await keepIssue.run({ input: { thread: id, issue: now } });
    }
    await keepIssue.run({ input: { thread: id, issue: now } });
  },
});
