import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Projects } from "@/host/projects";
import { type Used, usedShape } from "@/mediator/shapes";
import { askShape, type HostHears, type HostSays } from "@/thread/harness";
import { factShape } from "@/thread/looks";
import type { Thread } from "@/thread/shapes";

import {
  agentsAnswer,
  offerAnswer,
  asks,
  type Call,
  doneAnswer,
  findAnswer,
  linesAnswer,
  LONG,
  nextAnswer,
  noAnswer,
  pressedAnswer,
  saysAnswer,
  threadAnswer,
  VERSION,
  VERSION_HEADER,
} from "./contract";

// The machine's side of the link: the same calls as the ones of the server, over HTTPS. Each of them
// can fail at any time, and who calls them knows that.

const url = tag<string>({ label: "linkClient.url" });

const key = tag<string>({ label: "linkClient.key" });

const wire = tag<typeof fetch>({ label: "linkClient.wire" });

/** The settings of the server are other ones now. */
const learnSlot = tag<Operation.Handle<void, { all: Projects }>>({ label: "linkClient.learn" });

/** Hears if the server answers. None: it does. */
const tell = tag<(trouble: string | undefined) => void>({ label: "linkClient.tell" });

/** An answer comes in this time, or never. */
const SLOW = LONG + 10_000;

/** What the person knows about the line, and the settings that this machine has. */
type LineState = { trouble: string | undefined; seen: string | undefined };

const line = resource({
  label: "linkClient.line",
  factory: (): LineState => ({ trouble: "", seen: undefined }),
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
const safe: readonly Call[] = ["read", "state", "find", "agents", "offer"];

const WAITS = [250, 500, 1000, 2000];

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

      await clock.sleep(wait);
    }
  },
});

/** The next thread. New settings come first, and then the host asks again at once. */
const next = operation({
  label: "linkClient.next",
  input: z.extend(askShape, { host: z.string(), until: z.instanceof(AbortSignal) }),
  depends: { call, line, url: url.required, learn: learnSlot.required },
  run: async (deps, { input }): Promise<Thread | undefined> => {
    const { call, line, url, learn } = deps;
    const { places, offers, has, until } = input;
    const body = { places, offers, has, seen: line.seen };
    const got = nextAnswer.parse(await call.run({ input: { name: "next", body, until } }));
    switch (got.kind) {
      case "none":
        return undefined;
      case "thread":
        return got.thread;
      case "settings": {
        const all = Object.entries(got.projects).map(([name, project]) => {
          const repo = `${url}/link/git/${encodeURIComponent(name)}/code`;
          return [name, project.repo === undefined ? project : { ...project, repo }] as const;
        });
        learn.run({ input: { all: Object.fromEntries(all) } });
        line.seen = got.seen;
        return undefined;
      }
    }
  },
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

type Live = { readonly name: "grow" | "now"; readonly thread: string; readonly text: string };

/** The words that grow, and wait for the line. Nobody keeps them: the whole text comes as a word. */
const growing = resource({
  label: "linkClient.growing",
  factory: () => new Map<string, { waiting: Live[]; sends: Promise<void> }>(),
});

/** Sends what waits, one call at a time. What comes in that time goes together in the next one. */
const sendAll = operation({
  label: "linkClient.sendAll",
  input: z.object({ thread: z.string(), waiting: z.custom<Live[]>() }),
  depends: { call },
  run: async ({ call }, { input: { thread, waiting } }) => {
    for (let all = waiting.splice(0); all.length; all = waiting.splice(0)) {
      const grow = all.filter((one) => one.name === "grow");
      const last = all.findLast((one) => one.name === "now");
      const text = grow.map((one) => one.text).join("");

      if (grow.length) await call.settle({ input: { name: "grow", body: { thread, text } } });
      if (last) {
        await call.settle({ input: { name: "now", body: { thread, text: last.text } } });
      }
    }
  },
});

const sendLive = operation({
  label: "linkClient.sendLive",
  input: z.custom<Live>(),
  depends: { sendAll, growing },
  run: ({ sendAll, growing }, { input }) => {
    const { thread } = input;
    const open = growing.get(thread);
    if (open) return void open.waiting.push(input);

    const waiting = [input];
    const sends = sendAll.settle({ input: { thread, waiting } }).then(() => {
      growing.delete(thread);
    });
    growing.set(thread, { waiting, sends });
  },
});

const liveShape = z.object({ thread: z.string(), text: z.string() });

const grow = operation({
  label: "linkClient.grow",
  input: liveShape,
  depends: { sendLive },
  run: async ({ sendLive }, { input }) => sendLive.run({ input: { name: "grow", ...input } }),
});

const now = operation({
  label: "linkClient.now",
  input: liveShape,
  depends: { sendLive },
  run: async ({ sendLive }, { input }) => sendLive.run({ input: { name: "now", ...input } }),
});

const says = operation({
  label: "linkClient.says",
  input: z.object({ thread: z.string(), host: z.string(), says: z.custom<HostSays>() }),
  depends: { call, growing },
  run: async ({ call, growing }, { input: { thread, says } }): Promise<HostHears> => {
    // The whole text must not come before its last piece.
    if (says.kind === "write") await growing.get(thread)?.sends;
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

const agents = operation({
  label: "linkClient.agents",
  input: asks.agents,
  depends: { call },
  run: async ({ call }, { input }) =>
    agentsAnswer.parse(await call.run({ input: { name: "agents", body: input } })).agents,
});

const offer = operation({
  label: "linkClient.offer",
  input: asks.offer,
  depends: { call },
  run: async ({ call }, { input }) =>
    offerAnswer.parse(await call.run({ input: { name: "offer", body: input } })).tools,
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
    now,
    looked,
    pressed,
    state: stateOf,
    find,
    agents,
    offer,
    use,
  },
});
