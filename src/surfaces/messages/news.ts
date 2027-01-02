import { operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Alarm } from "@/alarms/shape";
import type { Head } from "@/entities/shapes";
import type { Row } from "@/stores/slots";
import type { Body, Line, Thread } from "@/thread/shapes";
import { awaits, orderOf } from "@/thread/view";

// What is worth a message: a thread asks you something, all its work is done, or something is wrong
// with Turnyard. The work for another thread is no news: that thread hears it, and tells you when
// all is done.

type Op<T, I> = Operation.Handle<T, I>;

export const findSlot = tag<Op<Promise<readonly Row[]>, { project?: string | undefined }>>({
  label: "messages.find",
});

export const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({
  label: "messages.state",
});

export const readSlot = tag<
  Op<Promise<readonly Line[]>, { thread: string; after: number; most?: number | undefined }>
>({ label: "messages.read" });

export const alarmsSlot = tag<Op<Promise<readonly Alarm[]>, void>>({ label: "messages.alarms" });

/** The records of all projects. */
export const recordsSlot = tag<Op<Promise<readonly Head[]>, { project?: string | undefined }>>({
  label: "messages.records",
});

/** The line with the news is one of the last ones. */
const LAST = 100;
/** A message has room for about this many letters. */
const LONG = 300;

export type News = {
  /** You hear each news of one key once. For a thread it is its id. */
  readonly key: string;
  /** None: it is about a record, or about all threads. */
  readonly thread?: string;
  /** What a tap opens, when it is no thread. None: the list. */
  readonly path?: string;
  /** The number of its line, and its time. */
  readonly n: number;
  readonly at: number;
  readonly title: string;
  readonly text: string;
};

/** The thread has no news in this step. So look again only after the next one. */
const looked = resource({ label: "messages.looked", factory: () => new Map<string, number>() });

const cut = operation({
  label: "messages.cut",
  input: z.string(),
  run: (_, { input }) => (input.length > LONG ? `${input.slice(0, LONG - 1)}…` : input),
});

/** The words of a line that is news: this question, or with no question the end of a task. */
const wordsOf = operation({
  label: "messages.wordsOf",
  input: z.object({ body: z.custom<Body>(), question: z.optional(z.string()) }),
  run: (_, { input: { body, question } }) => {
    if (question === undefined) {
      return body.kind === "close" && body.end === "done" ? body.text : undefined;
    }
    return body.kind === "question" && body.question.id === question
      ? body.question.ask
      : undefined;
  },
});

/** It works, or it waits for what other threads give back. */
const isBusy = operation({
  label: "messages.isBusy",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { awaits },
  run: ({ awaits }, { input: { thread } }) =>
    thread.turn !== undefined || thread.waiting.length > 0 || awaits.run({ input: { thread } }),
});

/** The question that waits, or the end of the last task. */
const newsIn = operation({
  label: "messages.newsIn",
  input: z.object({ thread: z.custom<Thread>(), lines: z.custom<readonly Line[]>() }),
  depends: { cut, wordsOf, isBusy, orderOf },
  run: (deps, { input: { thread, lines } }): News | undefined => {
    const { cut, wordsOf, isBusy, orderOf } = deps;
    const { id, title, question } = thread;
    if (!question && isBusy.run({ input: { thread } })) return undefined;

    const [found] = lines.toReversed().flatMap((line) => {
      const text = wordsOf.run({ input: { body: line.body, question: question?.id } });
      return text === undefined ? [] : [{ ...line, text }];
    });
    if (!found) return undefined;

    const { n, at, text, body } = found;
    if (body.kind === "close" && orderOf.run({ input: { thread, task: body.task } })) {
      return undefined;
    }

    const name = cut.run({ input: title });
    return {
      key: id,
      thread: id,
      n,
      at,
      title: question ? name : `Done: ${name}`,
      text: cut.run({ input: text }),
    };
  },
});

/** The news of one thread, when you were not told. */
const newsOf = operation({
  label: "messages.newsOf",
  input: z.object({ row: z.custom<Row>(), told: z.number() }),
  depends: { state: stateSlot.required, read: readSlot.required, looked, newsIn },
  run: async ({ state, read, looked, newsIn }, { input: { row, told } }) => {
    const thread = await state.run({ input: { thread: row.id } });
    if (!thread) return undefined;

    const after = Math.max(told, thread.last - LAST);
    const lines = await read.run({ input: { thread: row.id, after, most: LAST } });
    const news = newsIn.run({ input: { thread, lines } });
    // The list can be older than the thread. Then it comes again.
    if (!news) looked.set(row.id, row.rev);
    return news;
  },
});

/** What is wrong now. Each alarm comes once. */
const alarmNews = operation({
  label: "messages.alarmNews",
  input: z.object({ told: z.record(z.string(), z.number()), since: z.number() }),
  depends: { alarms: alarmsSlot.required },
  run: async ({ alarms }, { input: { told, since: from } }): Promise<News[]> =>
    (await alarms.run())
      .map(({ id, since, title, text }) => ({
        key: `alarm ${id}`,
        n: since,
        at: since,
        title,
        text,
      }))
      .filter(({ key, n }) => n > from && n > (told[key] ?? 0)),
});

/** The records that wait for you. Each one comes again only after a new line. */
const recordNews = operation({
  label: "messages.recordNews",
  input: z.object({ told: z.record(z.string(), z.number()), since: z.number() }),
  depends: { records: recordsSlot.required, cut },
  run: async ({ records, cut }, { input: { told, since } }): Promise<News[]> =>
    (await records.run({ input: {} })).flatMap(
      ({ project, key: name, title, need, last, changed }) => {
        const key = `record ${project} ${name}`;
        if (need === undefined || changed <= since || last <= (told[key] ?? 0)) return [];
        const path = `/r/${encodeURIComponent(project)}/${name}`;
        return [{ key, path, n: last, at: changed, title: cut.run({ input: title }), text: need }];
      },
    ),
});

/** All that you were not told, the oldest first. Nothing from before `since`. */
export const findNews = operation({
  label: "messages.findNews",
  input: z.object({ told: z.record(z.string(), z.number()), since: z.number() }),
  depends: { find: findSlot.required, looked, newsOf, alarmNews, recordNews },
  run: async ({ find, looked, newsOf, alarmNews, recordNews }, { input }) => {
    const { told, since } = input;
    const rows = (await find.run({ input: {} })).filter(
      ({ id, rev, at, state }) =>
        (state === "needs you" || state === "rests") && at > since && rev > (looked.get(id) ?? -1),
    );
    const all = await Promise.all(
      rows.map((row) => newsOf.run({ input: { row, told: told[row.id] ?? 0 } })),
    );
    const news = [
      ...all.filter((one) => one !== undefined),
      ...(await alarmNews.run({ input })),
      ...(await recordNews.run({ input })),
    ];
    return news.toSorted((a, b) => a.at - b.at);
  },
});
