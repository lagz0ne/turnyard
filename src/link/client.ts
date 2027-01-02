import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Projects } from "@/host/projects";
import type { Caller } from "@/host/wishes";
import { type Used, usedShape } from "@/mediator/shapes";
import { factShape } from "@/thread/crew";
import { askShape, type HostHears, type HostSays } from "@/thread/harness";
import { type Grown, grownShape } from "@/thread/hint";
import type { Thread } from "@/thread/shapes";

import {
  offerAnswer,
  asks,
  type Call,
  doneAnswer,
  findAnswer,
  laterAnswer,
  entityAnswer,
  recallAnswer,
  screenAnswer,
  secretsAnswer,
  linesAnswer,
  LONG,
  goneAnswer,
  nextAnswer,
  noAnswer,
  pressedAnswer,
  saysAnswer,
  threadAnswer,
  VERSION,
  VERSION_HEADER,
  wordsAnswer,
} from "./contract";

// The machine's side of the link: the same calls as the ones of the server, over HTTPS. Each of them
// can fail at any time, and who calls them knows that.

const url = tag<string>({ label: "linkClient.url" });

const key = tag<string>({ label: "linkClient.key" });

const wire = tag<typeof fetch>({ label: "linkClient.wire" });

/** The time between two calls with the text that grows. */
const GATHER = 200;

/** The settings of the server are other ones now. */
const learnSlot = tag<Operation.Handle<void, { all: Projects }>>({ label: "linkClient.learn" });

/** Hears if the server answers. None: it does. */
const tell = tag<(trouble: string | undefined) => void>({ label: "linkClient.tell" });

/** An answer comes in this time, or never. */
const SLOW = LONG + 10_000;

/** What the person knows about the line, and the settings that this machine has. */
type LineState = {
  trouble: string | undefined;
  seen: string | undefined;
  /** The accounts that you paused. */
  paused: readonly string[];
};

const line = resource({
  label: "linkClient.line",
  factory: (): LineState => ({ trouble: "", seen: undefined, paused: [] }),
});

/** Says it once, when it changes. */
const note = operation({
  label: "linkClient.note",
  input: z.object({ trouble: z.optional(z.string()) }),
  depends: { line, tell: tell.required },
  run: ({ line, tell }, { input: { trouble } }) => {
    if (line.trouble === trouble) return;
    line.trouble = trouble;
    tell(trouble);
  },
});

const callShape = z.object({
  name: z.custom<Call>(),
  body: z.unknown(),
  until: z.optional(z.instanceof(AbortSignal)),
});

/** One try of a call. `again`: the same call can work some moments later. */
const once = operation({
  label: "linkClient.once",
  input: callShape,
  depends: { url: url.required, key: key.required, wire: wire.required },
  run: async ({ url, key, wire }, { input: { name, body, until }, signal }) => {
    const ends = [signal, AbortSignal.timeout(SLOW), ...(until ? [until] : [])];
    const sent = { method: "POST", body: JSON.stringify(body), signal: AbortSignal.any(ends) };
    const headers = {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      [VERSION_HEADER]: VERSION,
    };
    const got = await wire(`${url}/link/${name}`, { ...sent, headers })
      .then(async (answer) => ({ answer, text: await answer.text() }))
      .catch(() => undefined);
    if (!got) return { kind: "no", why: `No answer from ${url}.`, again: true } as const;

    const { answer, text } = got;
    if (answer.ok) return { kind: "ok", text } as const;

    const why = noAnswer.safeParse(text.startsWith("{") ? JSON.parse(text) : undefined).data?.why;
    return {
      kind: "no",
      why: `${url}: ${why ?? `it answers with ${answer.status}.`}`,
      again: answer.status >= 500,
    } as const;
  },
});

/** These calls change nothing, so a second try can do no harm. The other ones are for their
 * callers, who know more. */
const safe: readonly Call[] = ["read", "state", "find", "words", "offer", "gone", "secrets"];

/** A line that is away for so long costs no try of a task. */
const WAITS = [250, 500, 1000, 2000, 4000, 8000, 8000];

/** The line did not work. When nobody waits for the answer any more, that says nothing about it. */
const noteNo = operation({
  label: "linkClient.noteNo",
  input: z.object({ why: z.string(), ends: z.array(z.instanceof(AbortSignal)) }),
  depends: { note },
  run: ({ note }, { input: { why, ends } }) => {
    if (!ends.some((end) => end.aborted)) note.run({ input: { trouble: why } });
  },
});

/** One call to the server, with its answer as JSON. */
const call = operation({
  label: "linkClient.call",
  input: callShape,
  depends: { once, note, noteNo },
  run: async ({ once, note, noteNo }, { input, clock, signal }) => {
    const { name, until = signal } = input;
    const waits = safe.includes(name) ? [...WAITS] : [];
    for (;;) {
      const got = await once.run({ input });
      if (got.kind === "ok") {
        note.run({ input: {} });
        return z.json().parse(JSON.parse(got.text));
      }

      noteNo.run({ input: { why: got.why, ends: [signal, until] } });
      const wait = got.again ? waits.shift() : undefined;
      if (wait === undefined) throw new Error(got.why);

      await clock.sleep(wait, until);
    }
  },
});

/** The next threads. New settings come first, and then the host asks again at once. */
const next = operation({
  label: "linkClient.next",
  input: z.extend(askShape, { host: z.string(), until: z.instanceof(AbortSignal) }),
  depends: { call, line, url: url.required, learn: learnSlot.required },
  run: async (deps, { input }): Promise<Thread[]> => {
    const { call, line, url, learn } = deps;
    const { places, offers, has, until } = input;
    const body = { places, offers, has, seen: line.seen };
    const got = nextAnswer.parse(await call.run({ input: { name: "next", body, until } }));
    switch (got.kind) {
      case "threads":
        return got.threads;
      case "settings": {
        const all = Object.entries(got.projects).map(([name, project]) => {
          const repo = `${url}/link/git/${encodeURIComponent(name)}/code`;
          return [name, project.repo === undefined ? project : { ...project, repo }] as const;
        });
        learn.run({ input: { all: Object.fromEntries(all) } });
        line.paused = got.paused;
        line.seen = got.seen;
        return [];
      }
    }
  },
});

const paused = operation({
  label: "linkClient.paused",
  depends: { line },
  run: async ({ line }) => line.paused,
});

const wait = operation({
  label: "linkClient.wait",
  input: z.object({ thread: z.string(), rev: z.number(), until: z.instanceof(AbortSignal) }),
  depends: { call },
  run: async ({ call }, { input: { until, ...body }, clock }): Promise<Thread | undefined> => {
    while (!until.aborted) {
      const began = clock.currentTimeMillis();
      const got = await call.run({ input: { name: "wait", body, until } });
      const { thread } = threadAnswer.parse(got);
      if (thread) return thread;
      // An answer that comes at once says that the thread is not here any more. A beat hears that.
      if (clock.currentTimeMillis() - began < 1000) await clock.sleep(1000, until);
    }
    return undefined;
  },
});

const read = operation({
  label: "linkClient.read",
  input: asks.read,
  depends: { call },
  run: async ({ call }, { input }) =>
    linesAnswer.parse(await call.run({ input: { name: "read", body: input } })).lines,
});

/** Makes one piece of all pieces of the same thread. */
const joinGrown = operation({
  label: "linkClient.joinGrown",
  input: z.object({ all: z.array(grownShape) }),
  run: (_, { input }) => {
    const one = new Map<string, Grown>();
    for (const { thread, text, whole, now } of input.all) {
      const had = one.get(thread);
      const all = whole ?? (had?.whole === undefined ? undefined : had.whole + text);
      one.set(thread, { thread, text: (had?.text ?? "") + text, whole: all, now });
    }
    return [...one.values()];
  },
});

const sendGrown = operation({
  label: "linkClient.sendGrown",
  input: z.object({ all: z.array(grownShape), took: z.optional(z.number()) }),
  depends: { call, joinGrown },
  run: async ({ call, joinGrown }, { input: { all: pieces, took } }) => {
    const all = joinGrown.run({ input: { all: pieces } });
    // It can get lost.
    await call.settle({ input: { name: "grow", body: { all, took } } });
  },
});

/** What the agents here write, until the server has it: of all threads together, and then it gathers
 * for a moment. Nobody keeps it: the whole text comes as a word. It belongs to the machine and not to
 * the run that wrote first, or the words of all others would stop with that run. */
const growing = resource({
  label: "linkClient.growing",
  depends: { sendGrown },
  factory: ({ sendGrown }, { clock }) => {
    let waiting: Grown[] = [];
    let sends: Promise<unknown> = Promise.resolve();
    let runs = false;
    /** Since when the oldest piece waits, and how long the ones before it were on their way. */
    let since = 0;
    let took: number | undefined;

    const send = async (all: Grown[]) => {
      const from = since;
      sends = sendGrown.settle({ input: { all, took } });
      await sends;
      took = clock.currentTimeMillis() - from;
    };

    const sendAll = async () => {
      runs = true;
      while (waiting.length) {
        await send(waiting.splice(0));
        await clock.sleep(GATHER);
      }
      runs = false;
    };

    return {
      add: (all: Grown[]) => {
        if (!waiting.length) since = clock.currentTimeMillis();
        waiting.push(...all);
        if (!runs) void sendAll();
      },
      /** The server has each piece of this thread that it can get. */
      sent: async (thread: string) => {
        const mine = waiting.filter((one) => one.thread === thread);
        waiting = waiting.filter((one) => one.thread !== thread);
        await sends;
        if (mine.length) await sendGrown.settle({ input: { all: mine } });
      },
    };
  },
});

const grow = operation({
  label: "linkClient.grow",
  input: z.object({ all: z.array(grownShape) }),
  depends: { growing },
  run: async ({ growing }, { input: { all } }) => growing.add(all),
});

const says = operation({
  label: "linkClient.says",
  input: z.object({ thread: z.string(), host: z.string(), says: z.custom<HostSays>() }),
  depends: { call, growing },
  run: async ({ call, growing }, { input: { thread, says } }): Promise<HostHears> => {
    // The whole text must not come before its last piece.
    if (says.kind === "write") await growing.sent(thread);
    const got = await call.run({ input: { name: "says", body: { thread, says } } });
    return saysAnswer.parse(got);
  },
});

const looked = operation({
  label: "linkClient.looked",
  input: z.object({ host: z.string(), facts: z.array(factShape), press: z.number() }),
  depends: { call },
  run: async ({ call }, { input: { facts, press } }) => {
    doneAnswer.parse(await call.run({ input: { name: "looked", body: { facts, press } } }));
  },
});

/** Gives the numbers of this machine to the server. */
const counted = operation({
  label: "linkClient.counted",
  input: asks.counted,
  depends: { call },
  run: async ({ call }, { input }) => {
    doneAnswer.parse(await call.run({ input: { name: "counted", body: input } }));
  },
});

/** Waits for a press that this machine did not hear yet. After this time it answers the old one. */
const pressed = operation({
  label: "linkClient.pressed",
  input: z.object({
    host: z.string(),
    after: z.number(),
    most: z.number(),
    until: z.instanceof(AbortSignal),
  }),
  depends: { call },
  run: async ({ call }, { input: { after, most, until }, clock }) => {
    const end = clock.currentTimeMillis() + most;
    while (clock.currentTimeMillis() < end) {
      const got = await call.run({ input: { name: "pressed", body: { after }, until } });
      const { press } = pressedAnswer.parse(got);
      if (press > after) return press;
    }
    return after;
  },
});

const stateOf = operation({
  label: "linkClient.stateOf",
  input: asks.state,
  depends: { call },
  run: async ({ call }, { input }) =>
    threadAnswer.parse(await call.run({ input: { name: "state", body: input } })).thread,
});

const find = operation({
  label: "linkClient.find",
  input: z.object({ project: z.optional(z.string()) }),
  depends: { call },
  run: async ({ call }, { input }) =>
    findAnswer.parse(await call.run({ input: { name: "find", body: input } })).rows,
});

const words = operation({
  label: "linkClient.words",
  input: asks.words,
  depends: { call },
  run: async ({ call }, { input }) =>
    wordsAnswer.parse(await call.run({ input: { name: "words", body: input } })).text,
});

const offer = operation({
  label: "linkClient.offer",
  input: asks.offer,
  depends: { call },
  run: async ({ call }, { input }) =>
    offerAnswer.parse(await call.run({ input: { name: "offer", body: input } })).tools,
});

const gone = operation({
  label: "linkClient.gone",
  depends: { call },
  run: async ({ call }) => goneAnswer.parse(await call.run({ input: { name: "gone", body: {} } })),
});

const later = operation({
  label: "linkClient.later",
  input: asks.later,
  depends: { call },
  run: async ({ call }, { input }) =>
    laterAnswer.parse(await call.run({ input: { name: "later", body: input } })).why,
});

const recall = operation({
  label: "linkClient.recall",
  input: asks.recall,
  depends: { call },
  run: async ({ call }, { input }) =>
    recallAnswer.parse(await call.run({ input: { name: "recall", body: input } })),
});

const entity = operation({
  label: "linkClient.entity",
  input: asks.entity,
  depends: { call },
  run: async ({ call }, { input }) =>
    entityAnswer.parse(await call.run({ input: { name: "entity", body: input } })),
});

const screen = operation({
  label: "linkClient.screen",
  input: asks.screen,
  depends: { call },
  run: async ({ call }, { input }) =>
    screenAnswer.parse(await call.run({ input: { name: "screen", body: input } })),
});

/** What an agent here may know of the secrets. */
const secrets = operation({
  label: "linkClient.secrets",
  input: z.object({ who: z.custom<Caller>() }),
  depends: { call },
  run: async ({ call }, { input: { who } }) => {
    const body = { thread: who.id };
    return secretsAnswer.parse(await call.run({ input: { name: "secrets", body } })).secrets;
  },
});

/** A tool of another server. The call is made there, so its sign-in never comes here. */
const use = operation({
  label: "linkClient.use",
  input: asks.use,
  depends: { call },
  run: async ({ call }, { input }): Promise<Used> => {
    const got = await call.settle({ input: { name: "use", body: input } });
    if (got.status === "success") return usedShape.parse(got.value);
    return { kind: "no", why: "The server gave no answer. The call may have happened." };
  },
});

export const linkClient = capsule({
  label: "linkClient",
  config: {
    /** The server, and the key that it gave to this machine. */
    url: url.required,
    key: key.required,
    wire: wire.required,
    learn: learnSlot.required,
    tell: tell.required,
  },
  exports: {
    next,
    wait,
    read,
    says,
    grow,
    looked,
    counted,
    pressed,
    state: stateOf,
    find,
    words,
    offer,
    gone,
    later,
    recall,
    entity,
    screen,
    secrets,
    use,
    paused,
  },
});
