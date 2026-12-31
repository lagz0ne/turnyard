import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { openBell } from "@/stores/bell";
import { limitsSlot, listSlot, liveSlot, queueSlot, threadsSlot, timersSlot } from "@/stores/slots";

import { actSlot, calls, change, type Changed, hosts } from "./change";
import { LEASE, REPAIR } from "./numbers";
import { relayRound } from "./relay";
import type { Effect, Line, Rule, Thread, Word } from "./shapes";
import { why } from "./why";

// What the surfaces and the hosts can call.

/** Your rule for each kind of call. One that is not here asks. */
const rules = tag<Readonly<Record<string, Rule>>>({ label: "harness.rules", default: {} });

/** The agent of a thread, when the task does not name one. */
const agent = tag<string>({ label: "harness.agent" });

const newTask = z.object({
  thread: z.string().check(z.minLength(1)),
  id: z.string().check(z.minLength(1)),
  by: z.string(),
  text: z.string().check(z.minLength(1)),
  how: z.optional(z.enum(["next", "now"])),
  notBefore: z.optional(z.number()),
  /** For a thread that is new. */
  project: z.optional(z.string()),
  agent: z.optional(z.string()),
});

/** Puts a task in a thread, and makes the thread when it is new. */
export const send = operation({
  label: "harness.send",
  input: newTask,
  depends: { threads: threadsSlot.required, change, usual: agent },
  run: async ({ threads, change, usual }, { input, clock }): Promise<Changed> => {
    const { thread, project = "home", agent = usual, how = "next", ...task } = input;
    const had = await threads.has({ id: thread, task: task.id });
    const at = clock.currentTimeMillis();
    return change.run({
      input: {
        id: thread,
        input: { kind: "send", task: { ...task, how, at }, had, project, agent },
      },
    });
  },
});

export const saidShape = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("answer"),
    question: z.string(),
    value: z.string(),
    by: z.string(),
  }),
  z.object({ kind: z.literal("stop") }),
  z.object({ kind: z.literal("go") }),
  z.object({
    kind: z.literal("edit"),
    task: z.string(),
    text: z.string().check(z.minLength(1)),
  }),
  z.object({ kind: z.literal("move"), task: z.string(), before: z.optional(z.string()) }),
  z.object({ kind: z.literal("drop"), task: z.string() }),
]);

export type Said = z.infer<typeof saidShape>;

/** What a person says to a thread that is there. */
export const tell = operation({
  label: "harness.tell",
  input: z.object({ thread: z.string(), said: saidShape }),
  depends: { change },
  run: ({ change }, { input: { thread, said } }) =>
    change.run({ input: { id: thread, input: said } }),
});

/** Takes the next thread for a host, when both are there: a thread and a free place. */
const takeNext = operation({
  label: "harness.takeNext",
  input: z.object({ host: z.string() }),
  depends: {
    queue: queueSlot.required,
    limits: limitsSlot.required,
    hosts: hosts.required,
    change,
  },
  run: async (deps, { input: { host }, clock }): Promise<Thread | undefined> => {
    const { queue, limits, hosts, change } = deps;
    const most = hosts[host] ?? 0;
    while ((await limits.who(host)).length < most) {
      const id = await queue.take();
      if (id === undefined) return undefined;

      // The place first: a host that starts again finds its old threads by their places.
      const until = clock.currentTimeMillis() + LEASE;
      if (!(await limits.take({ name: host, who: id, until, most }))) return undefined;

      const got = await change.run({ input: { id, input: { kind: "take", host } } });
      if (got.kind === "step") return got.thread;
      if (got.thread?.lease.host !== host) await limits.give({ name: host, who: id });
    }
    return undefined;
  },
});

/** The next thread for a host. It waits for one until the signal ends. */
export const next = operation({
  label: "harness.next",
  input: z.object({ host: z.string(), until: z.instanceof(AbortSignal) }),
  depends: { takeNext, openBell },
  run: async ({ takeNext, openBell }, { input: { host, until } }): Promise<Thread | undefined> => {
    const bell = openBell.run({ input: { topic: "work" } });
    try {
      while (!until.aborted) {
        const thread = await takeNext.run({ input: { host } });
        if (thread) return thread;

        await bell.wait(REPAIR, until);
      }
      return undefined;
    } finally {
      bell.end();
    }
  },
});

/** The state of a thread as soon as it is newer than `rev`. None: the signal ended first. */
export const wait = operation({
  label: "harness.wait",
  input: z.object({ thread: z.string(), rev: z.number(), until: z.instanceof(AbortSignal) }),
  depends: { threads: threadsSlot.required, openBell },
  run: async ({ threads, openBell }, { input: { thread: id, rev, until } }) => {
    const bell = openBell.run({ input: { topic: `thread ${id}` } });
    try {
      while (!until.aborted) {
        const thread = await threads.load(id);
        if (thread && thread.rev > rev) return thread;

        await bell.wait(REPAIR, until);
      }
      return undefined;
    } finally {
      bell.end();
    }
  },
});

export type HostSays =
  | { readonly kind: "beat"; readonly lease: number }
  | { readonly kind: "write"; readonly lease: number; readonly n: number; readonly word: Word }
  | { readonly kind: "stopped"; readonly lease: number };

/** Text that still grows. Nobody keeps it: the whole of it comes as a line. */
export const grow = operation({
  label: "harness.grow",
  input: z.object({ thread: z.string(), text: z.string() }),
  depends: { live: liveSlot.required },
  run: ({ live }, { input: { thread, text } }) => live.say(`thread ${thread}`, text),
});

/** What a host says about a thread that it has. */
export const hostSays = operation({
  label: "harness.hostSays",
  input: z.object({ thread: z.string(), host: z.string(), says: z.custom<HostSays>() }),
  depends: { change, rules, limits: limitsSlot.required, hosts: hosts.required },
  run: async (deps, { input: { thread: id, host, says }, clock }): Promise<Changed> => {
    const { change, rules, limits, hosts } = deps;
    if (says.kind === "write") {
      const { word } = says;
      const rule = (word.kind === "want" && rules[word.call.name]) || "ask";
      return change.run({ input: { id, input: { ...says, rule } } });
    }

    const got = await change.run({ input: { id, input: says } });
    if (says.kind === "beat" && got.kind === "step") {
      const until = clock.currentTimeMillis() + LEASE;
      await limits.take({ name: host, who: id, until, most: hosts[host] ?? 0 });
    }
    return got;
  },
});

/** A host that starts has no agents: it gives back each thread that it had. */
export const hostStarts = operation({
  label: "harness.hostStarts",
  input: z.object({ host: z.string() }),
  depends: { limits: limitsSlot.required, threads: threadsSlot.required, change },
  run: async ({ limits, threads, change }, { input: { host } }) => {
    for (const { who: id } of await limits.who(host)) {
      const { lease } = (await threads.load(id)) ?? {};
      if (lease?.host === host) {
        await change.run({ input: { id, input: { kind: "stopped", lease: lease.n } } });
      }
      await limits.give({ name: host, who: id });
    }
  },
});

export const read = operation({
  label: "harness.read",
  input: z.object({ thread: z.string(), after: z.number(), most: z.optional(z.number()) }),
  depends: { threads: threadsSlot.required },
  run: ({ threads }, { input: { thread, after, most = 500 } }) =>
    threads.read({ id: thread, after, most }),
});

export const state = operation({
  label: "harness.state",
  input: z.object({ thread: z.string() }),
  depends: { threads: threadsSlot.required },
  run: ({ threads }, { input: { thread } }) => threads.load(thread),
});

export const find = operation({
  label: "harness.find",
  input: z.object({ project: z.optional(z.string()) }),
  depends: { list: listSlot.required },
  run: ({ list }, { input }) => list.find(input),
});

export type News =
  | { readonly kind: "line"; readonly line: Line }
  /** Text that still grows. The whole of it comes as a line later. */
  | { readonly kind: "grow"; readonly text: string };

/** Each line after `after`, then each new one, until the signal ends. */
export const follow = operation({
  label: "harness.follow",
  input: z.object({ thread: z.string(), after: z.number(), until: z.instanceof(AbortSignal) }),
  depends: { read, openBell, live: liveSlot.required },
  run: async function* (deps, { input: { thread, after, until } }): AsyncGenerator<News, void> {
    const { read, openBell, live } = deps;
    const topic = `thread ${thread}`;
    const bell = openBell.run({ input: { topic } });

    let growing: string[] = [];
    const end = live.hear(topic, (word) => {
      if (word) growing.push(word);
    });
    try {
      let last = after;

      while (!until.aborted) {
        const lines = await read.run({ input: { thread, after: last } });
        for (const line of lines) yield { kind: "line", line };
        last = lines.at(-1)?.n ?? last;
        // The words that came before these lines are in them.
        const words = lines.length ? [] : growing;
        growing = [];

        for (const text of words) yield { kind: "grow", text };
        if (!lines.length) await bell.wait(1000, until);
      }
    } finally {
      bell.end();
      end();
    }
  },
});

/** Makes one call to the outside, in its time or never. */
const callOutside = operation({
  label: "harness.callOutside",
  input: z.object({ thread: z.string(), effect: z.custom<Effect>() }),
  depends: { act: actSlot.required, change },
  run: async ({ act, change }, { input: { thread, effect }, clock, signal, log, obs }) => {
    obs.event("call", { thread, effect: effect.id });
    const left = effect.until - clock.currentTimeMillis();
    if (left <= 0) return;

    const over = new AbortController();
    const time = clock.sleep(left, AbortSignal.any([over.signal, signal]));
    time.then(
      () => over.abort(new Error("The time for this call is over.")),
      () => undefined,
    );
    const got = await act.settle({ input: effect, signal: over.signal });
    over.abort();
    if (got.status !== "success") {
      log.warn("harness: nobody knows if a call happened", { thread, effect: effect.id });
      return;
    }

    const { end, text } = got.value;
    await change.run({
      input: { id: thread, input: { kind: "outcome", effect: effect.id, end, text } },
    });
  },
});

export const harness = capsule({
  label: "harness",
  config: {
    threads: threadsSlot.required,
    queue: queueSlot.required,
    timers: timersSlot.required,
    live: liveSlot.required,
    limits: limitsSlot.required,
    list: listSlot.required,
    act: actSlot.required,
    hosts: hosts.required,
    agent: agent.required,
    rules,
  },
  exports: {
    send,
    tell,
    read,
    state,
    find,
    follow,
    why,
    next,
    wait,
    grow,
    hostSays,
    hostStarts,
  },
  hooks: {
    async start({ load, run, settle, next, closing, log, defer }) {
      await next();
      const works = { role: "worker", explain: "Tells the other stores what changed" } as const;
      const rings = { role: "worker", explain: "Wakes a loop" } as const;
      const makes = { role: "worker", explain: "Makes calls to the outside" } as const;
      const todo = await load(calls, { role: "state", explain: "Calls to make" });

      const relaying = async () => {
        const bell = await run(openBell, { input: { topic: "outbox" } }, rings);
        while (!closing.aborted) {
          const round = await settle(relayRound, {}, works);
          if (round.status !== "success") log.warn("relay: a store did not answer");
          await bell.wait(round.status === "success" ? round.value : 1000, closing);
        }
        bell.end();
      };
      const calling = async () => {
        const bell = await run(openBell, { input: { topic: "calls" } }, rings);
        const open = new Set<Promise<unknown>>();
        while (!closing.aborted) {
          for (const input of todo.splice(0)) {
            const one = settle(callOutside, { input }, makes).finally(() => open.delete(one));
            open.add(one);
          }
          await bell.wait(1000, closing);
        }
        bell.end();
        await Promise.all(open);
      };
      const loops = Promise.all([relaying(), calling()]);
      defer(async () => {
        await loops;
      });
    },
  },
});
