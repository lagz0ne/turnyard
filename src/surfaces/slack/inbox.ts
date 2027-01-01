import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Changed } from "@/thread/change";
import type { Said } from "@/thread/said";

import { call, type Message, messagesAfter, nameOf, post } from "./call";
import {
  type App,
  type Kept,
  keepPlace,
  type Person,
  type Place,
  readKept,
  readPlaces,
} from "./kept";
import { orderOf, projectIn, taskText } from "./words";

// From Slack to a thread: a message of yours becomes a task, an answer or a stop. Slack sends it again
// when it did not hear us in 3 seconds, so its time is the number of the task.

type Op<T, I> = Operation.Handle<T, I>;

export const sendSlot = tag<
  Op<
    Promise<Changed>,
    {
      thread: string;
      id: string;
      by: string;
      text?: string | undefined;
      project?: string;
      outside?: boolean | undefined;
    }
  >
>({ label: "slack.send" });

export const tellSlot = tag<Op<Promise<Changed>, { thread: string; said: Said }>>({
  label: "slack.tell",
});

/** The names of all projects. */
export const projects = tag<readonly string[]>({ label: "slack.projects" });

export const eventShape = z.object({
  type: z.string(),
  subtype: z.optional(z.string()),
  bot_id: z.optional(z.string()),
  user: z.string(),
  text: z.string(),
  ts: z.string(),
  thread_ts: z.optional(z.string()),
  channel: z.string(),
  channel_type: z.optional(z.string()),
  files: z.optional(z.array(z.unknown())),
});

export type Event = z.infer<typeof eventShape>;

const hereShape = z.object({
  event: z.custom<Event>(),
  app: z.custom<App>(),
  person: z.custom<Person>(),
  thread: z.string(),
  place: z.custom<Place>(),
  words: z.string(),
  /** Only for a new thread. */
  project: z.optional(z.string()),
});

/** What other people, and you, wrote before this message. Our own words are not news. */
const isNews = operation({
  label: "slack.isNews",
  input: z.object({ message: z.custom<Message>(), before: z.string() }),
  run: (_, { input: { message, before } }) =>
    !message.bot_id && Boolean(message.text) && Number(message.ts) < Number(before),
});

/** Your words, with all that the agent does not know of the channel. */
const wordsFor = operation({
  label: "slack.wordsFor",
  input: z.object({
    event: z.custom<Event>(),
    place: z.custom<Place>(),
    words: z.string(),
  }),
  depends: { messagesAfter, isNews, nameOf, taskText },
  run: async (
    { messagesAfter, isNews, nameOf, taskText },
    { input: { event, place, words }, signal },
  ) => {
    if (place.alone || !words) return words;

    const { channel, root, read: after } = place;
    const all = await messagesAfter.run({ input: { channel, root, after }, signal });
    const said: { by: string; text: string }[] = [];
    for (const message of all) {
      if (!isNews.run({ input: { message, before: event.ts } })) continue;
      const { user = "", text = "" } = message;
      said.push({ by: await nameOf.run({ input: { user }, signal }), text });
    }

    return taskText.run({ input: { words, said } });
  },
});

/** A new task. The eyes on your message say that the thread has it. */
const start = operation({
  label: "slack.start",
  input: hereShape,
  depends: { send: sendSlot.required, wordsFor, keepPlace, call },
  run: async ({ send, wordsFor, keepPlace, call }, { input, signal, log }) => {
    const { event, person, thread, place, words, project } = input;
    if (event.files?.length) {
      return "I cannot take a file from Slack. Write the task without it, and add the file on the page.";
    }

    const { channel, ts } = event;
    const text = await wordsFor.run({ input: { event, place, words }, signal });
    // First the place: the thread can be done before the next step.
    await keepPlace.run({ input: { thread, change: (had) => had ?? place } });
    const got = await send.run({
      input: {
        thread,
        id: `slack-${channel}-${ts}`,
        by: person.name,
        text,
        ...(project === undefined ? {} : { project }),
        outside: place.alone ? undefined : true,
      },
    });
    if (got.kind === "no") return got.why;

    await keepPlace.run({ input: { thread, change: (had = place) => ({ ...had, read: ts }) } });
    const fields = { channel, timestamp: ts, name: "eyes" };
    const seen = await call.settle({ input: { method: "reactions.add", fields }, signal });
    if (seen.status !== "success") log.warn("slack: no eyes on a message", { thread });
    return undefined;
  },
});

/** An answer counts for the question that stood there when you wrote it. */
const answer = operation({
  label: "slack.answer",
  input: hereShape,
  depends: { tell: tellSlot.required },
  run: async ({ tell }, { input: { event, person, thread, place, words } }) => {
    const { asked } = place;
    if (!asked || Number(asked.ts) > Number(event.ts)) return "No question waits here.";
    if (!words) return "An answer needs words.";

    const { question } = asked;
    const said = { kind: "answer", question, value: words, by: person.name } as const;
    const got = await tell.run({ input: { thread, said } });
    return got.kind === "no" ? got.why : undefined;
  },
});

const stop = operation({
  label: "slack.stop",
  input: hereShape,
  depends: { tell: tellSlot.required },
  run: async ({ tell }, { input: { thread } }) => {
    const got = await tell.run({ input: { thread, said: { kind: "stop" } } });
    return got.kind === "no" ? got.why : undefined;
  },
});

const messageShape = z.object({
  event: z.custom<Event>(),
  app: z.custom<App>(),
  person: z.custom<Person>(),
});

/** Does what you want. It answers why not. */
const obey = operation({
  label: "slack.obey",
  input: messageShape,
  depends: { readPlaces, projects: projects.required, orderOf, projectIn, start, answer, stop },
  run: async ({ readPlaces, projects, orderOf, projectIn, ...orders }, { input, signal }) => {
    const { event, app } = input;
    const { channel, thread_ts: root = event.ts } = event;
    const order = orderOf.run({ input: { text: event.text, bot: app.bot } });
    const had = Object.entries(await readPlaces.run()).find(
      ([, place]) => place.channel === channel && place.root === root,
    );
    if (had) {
      const [thread, place] = had;
      const here = { ...input, thread, place, words: order.words };
      const does = { task: orders.start, answer: orders.answer, stop: orders.stop };
      return does[order.name].run({ input: here, signal });
    }
    if (order.name !== "task") return "No thread of mine is here.";

    const to = projectIn.run({ input: { words: order.words, projects: [...projects] } });
    if (!to) {
      const first = projects[0] ?? "name";
      return `Name the project first, as in \`${first}: fix the login\`. There are: ${projects.join(", ")}.`;
    }

    const thread = `${to.project}-slack-${root.replace(".", "-")}`;
    const alone = event.channel_type === "im";
    const place = { channel, root, alone, told: 0, read: "0" };
    return orders.start.run({ input: { ...input, ...to, thread, place }, signal });
  },
});

const reply = operation({
  label: "slack.reply",
  input: z.object({ event: z.custom<Event>(), text: z.string() }),
  depends: { post },
  run: async ({ post }, { input: { event, text }, signal }) => {
    const { channel, ts, thread_ts: root = ts } = event;
    const input = { channel, root, mark: `reply ${ts}`, since: Number(ts) * 1000, text };
    await post.run({ input, signal });
  },
});

/** One message. Only yours count: to our app alone, or with its name in a channel. */
export const hear = operation({
  label: "slack.hear",
  input: z.object({ event: z.custom<Event>(), kept: z.custom<Kept>() }),
  depends: { obey, reply },
  run: async ({ obey, reply }, { input: { event, kept }, signal }) => {
    const { app, person } = kept;
    if (!app || !person || event.user !== person.id || event.bot_id) return;

    const text = await obey.run({ input: { event, app, person }, signal });
    if (text !== undefined) await reply.run({ input: { event, text }, signal });
  },
});

export const tapShape = z.object({
  type: z.literal("block_actions"),
  team: z.object({ id: z.string() }),
  user: z.object({ id: z.string() }),
  channel: z.object({ id: z.string() }),
  message: z.object({ ts: z.string(), thread_ts: z.optional(z.string()) }),
  actions: z.array(z.object({ value: z.optional(z.string()) })),
});

const valueShape = z.object({ question: z.string(), value: z.string() });

/** A tap on a button. Only you can say yes: another person hears that, and nobody else sees it. */
export const tapped = operation({
  label: "slack.tapped",
  input: z.object({ tap: tapShape }),
  depends: { readKept, readPlaces, tell: tellSlot.required, call },
  run: async ({ readKept, readPlaces, tell, call }, { input: { tap }, signal }) => {
    const { person } = await readKept.run();
    const { channel, message, user, actions } = tap;
    const found = Object.entries(await readPlaces.run()).find(
      ([, place]) => place.channel === channel.id && place.root === message.thread_ts,
    );
    if (!person || !found) return;

    const say = (text: string) => {
      const fields = { channel: channel.id, user: user.id, thread_ts: message.thread_ts, text };
      return call.run({ input: { method: "chat.postEphemeral", fields }, signal });
    };
    if (user.id !== person.id) {
      await say(`Only ${person.name} can answer this.`);
      return;
    }

    const { question, value } = valueShape.parse(JSON.parse(actions[0]?.value ?? ""));
    const said = { kind: "answer", question, value, by: person.name } as const;
    const got = await tell.run({ input: { thread: found[0], said } });
    if (got.kind === "no") await say(got.why);
  },
});
