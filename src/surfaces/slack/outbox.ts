import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Line, Thread } from "@/thread/shapes";

import { post, rewrite } from "./call";
import { keepPlace, type Place } from "./kept";
import { endText, questionNote } from "./words";

// From a thread to Slack: a question, and the end of a task. Only of tasks that came from there: others
// can read the channel, and what you write on the page is not for them.

type Op<T, I> = Operation.Handle<T, I>;

export const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({
  label: "slack.state",
});

export const readSlot = tag<Op<Promise<readonly Line[]>, { thread: string; after: number }>>({
  label: "slack.read",
});

/** Before the line: the clock of Slack can be behind ours. */
const EARLY = 5 * 60_000;

const ours = operation({
  label: "slack.ours",
  input: z.string(),
  run: (_, { input }) => input.startsWith("slack-"),
});

const newsShape = z.object({ line: z.custom<Line>(), thread: z.custom<Thread>() });

/** The question of this line, when it still waits and its task came from there. */
const askedIn = operation({
  label: "slack.askedIn",
  input: newsShape,
  depends: { ours },
  run: ({ ours }, { input: { line, thread } }) => {
    const { body } = line;
    if (body.kind !== "question" || thread.question?.id !== body.question.id) return undefined;
    return ours.run({ input: thread.turn?.task.id ?? "" }) ? body.question : undefined;
  },
});

/** What Slack hears of a line. */
const newsOf = operation({
  label: "slack.newsOf",
  input: newsShape,
  depends: { ours, askedIn, endText, questionNote },
  run: ({ ours, askedIn, endText, questionNote }, { input: { line, thread } }) => {
    const { body } = line;
    if (body.kind === "close") {
      const { task, end, text } = body;
      if (!ours.run({ input: task })) return undefined;
      return { note: { text: endText.run({ input: { end, text } }) } };
    }

    const question = askedIn.run({ input: { line, thread } });
    if (!question) return undefined;
    return { note: questionNote.run({ input: { question } }), question: question.id };
  },
});

/** You answered, here or in another place. So the buttons go away. */
const clear = operation({
  label: "slack.clear",
  input: z.object({ place: z.custom<Place>(), question: z.optional(z.string()) }),
  depends: { rewrite },
  run: async ({ rewrite }, { input: { place, question }, signal }): Promise<Place> => {
    const { asked, ...rest } = place;
    if (!asked || asked.question === question) return place;

    const text = `${asked.text}\n\n_This question is over._`;
    await rewrite.run({ input: { channel: place.channel, ts: asked.ts, text }, signal });
    return rest;
  },
});

/** Tells one thread in Slack each new line that is for it. */
export const tellPlace = operation({
  label: "slack.tellPlace",
  input: z.object({ thread: z.string(), place: z.custom<Place>() }),
  depends: {
    state: stateSlot.required,
    read: readSlot.required,
    newsOf,
    post,
    clear,
    keepPlace,
  },
  run: async (deps, { input: { thread: id, place }, signal }) => {
    const { state, read, newsOf, post, clear, keepPlace } = deps;
    const thread = await state.run({ input: { thread: id } });
    if (!thread || thread.last <= place.told) return;

    const keep = async ({ told, asked }: Place) => {
      const change = (had = place): Place => ({ ...had, told, asked });
      await keepPlace.run({ input: { thread: id, change } });
    };
    let now = await clear.run({ input: { place, question: thread.question?.id }, signal });
    for (const line of await read.run({ input: { thread: id, after: place.told } })) {
      now = { ...now, told: line.n };
      const news = newsOf.run({ input: { line, thread } });
      if (!news) continue;

      const { channel, root } = place;
      const where = { channel, root, mark: `${id} ${line.n}`, since: line.at - EARLY };
      const ts = await post.run({ input: { ...where, ...news.note }, signal });
      if (news.question !== undefined && ts !== undefined) {
        now = { ...now, asked: { question: news.question, ts, text: news.note.text } };
      }
      await keep(now);
    }
    await keep(now);
  },
});
