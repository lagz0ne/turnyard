import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { countSlot } from "@/numbers/shape";
import { type Pauses, pausesSlot } from "@/pauses";
import { recordSlot, usedSlot } from "@/records/shape";
import { serverName } from "@/stores/alone";
import { openBell } from "@/stores/bell";
import { limitsSlot, listSlot, liveSlot, queueSlot, threadsSlot, timersSlot } from "@/stores/slots";

import { type Acted, actSlot, calls, change, type Changed, noteSlot } from "./change";
import { ear, heardHost, heardLook, heardOf, heardOld, offerShape } from "./crew";
import { gone, remove } from "./gone";
import { ALL, grownShape, hintShape, tellAll } from "./hint";
import {
  agentsOf,
  startsOf,
  allowedSlot,
  chooseSlot,
  joinedSlot,
  lanesOf,
  outOf,
  unpaid,
  whyNot,
  whyNotOn,
} from "./hosts";
import { machines, press, pressed } from "./looks";
import { LEASE, REPAIR, SAVED, TAKES } from "./numbers";
import { relayRound } from "./relay";
import { saidShape } from "./said";
import {
  type Body,
  copiesShape,
  type Effect,
  type Input,
  laterShape,
  type Line,
  type No,
  type Origin,
  type Rule,
  type Saved,
  type Task,
  type Thread,
  type Word,
} from "./shapes";
import { sinceTag } from "./since";
import { stuck } from "./stuck";
import { homeOf, rowOf } from "./view";
import { why } from "./why";

// What the surfaces and the hosts can call.

/** What you decided for the calls of a project. */
const ruleSlot = tag<Operation.Handle<Rule, { project: string; call: string }>>({
  label: "harness.rule",
});

/** The agent of a thread, when the task does not name one. */
const agent = tag<string>({ label: "harness.agent" });

const newTask = z.object({
  thread: z.string().check(z.minLength(1)),
  id: z.string().check(z.minLength(1)),
  by: z.string(),
  text: z.optional(z.string()),
  how: z.optional(z.enum(["next", "now"])),
  notBefore: z.optional(z.number()),
  files: z.optional(copiesShape),
  /** For a thread that is new. */
  project: z.optional(z.string()),
  agent: z.optional(z.string()),
  /** The machine for it. None: for a branch the one of its origin, or else the first that can. */
  on: z.optional(z.string()),
  /** Bring the work of this thread in first. With no words, that is all. */
  take: z.optional(z.string()),
  /** Makes a new thread that knows another one up to the end of this task. None: the last one. */
  branch: z.optional(z.object({ thread: z.string(), after: z.optional(z.string()) })),
  /** The agent of the thread `by` wrote it. */
  other: z.optional(z.boolean()),
  /** Strangers can write in this thread, and read its answers. */
  outside: z.optional(z.boolean()),
  /** How its agent works. */
  way: z.optional(z.string()),
  /** The command that proves the work. */
  check: z.optional(z.string()),
});

/** The end of a task that is done: a branch starts there. */
const closeOf = operation({
  label: "harness.closeOf",
  input: z.object({ thread: z.string(), task: z.optional(z.string()) }),
  depends: { threads: threadsSlot.required },
  run: async ({ threads }, { input: { thread: id, task } }) => {
    let after = 0;
    let found: Extract<Body, { kind: "close" }> | undefined;
    for (;;) {
      const lines = await threads.read({ id, after, most: 500 });
      if (!lines.length) return found;

      for (const { n, body } of lines) {
        after = n;
        if (body.kind !== "close" || body.end !== "done") continue;
        if (body.task === task) return body;
        if (task === undefined) found = body;
      }
    }
  },
});

/** The thread that a branch starts from. */
const originOf = operation({
  label: "harness.originOf",
  input: z.object({ branch: z.custom<NonNullable<z.infer<typeof newTask>["branch"]>>() }),
  depends: { threads: threadsSlot.required, closeOf, homeOf },
  run: async ({ threads, closeOf, homeOf }, { input: { branch } }): Promise<Start | No> => {
    const { thread: id, after } = branch;
    const from = await threads.load(id);
    if (!from || from.gone) return { kind: "no", why: `There is no thread "${id}".` };

    const close = await closeOf.run({ input: { thread: id, task: after } });
    if (!close) {
      const why = after === undefined ? "has no task that is done" : `did not finish "${after}"`;
      return { kind: "no", why: `The thread "${id}" ${why}.` };
    }
    if (!close.mark) {
      return { kind: "no", why: `The files of "${id}" are not saved at the end of that task.` };
    }
    const { project, agent } = from;
    return {
      kind: "start",
      project,
      agent,
      // The session of its agent is there too.
      home: homeOf.run({ input: { thread: from } }),
      origin: { thread: id, task: close.task, moves: from.moved?.n, ...close.mark },
      outside: from.outside,
      way: from.way,
    };
  },
});

type Start = {
  readonly kind: "start";
  readonly project: string;
  readonly agent: string;
  readonly home?: string | undefined;
  readonly origin?: Origin;
  readonly outside?: boolean | undefined;
  readonly way?: string | undefined;
};

/** A thread when its files are saved. When a push waits for your yes, its host still saves for a
 * moment: the save before that one is old. */
const savedThread = operation({
  label: "harness.savedThread",
  input: z.object({ id: z.string() }),
  depends: { threads: threadsSlot.required, openBell },
  run: async ({ threads, openBell }, { input: { id }, clock, signal }) => {
    const until = clock.currentTimeMillis() + SAVED;
    const bell = openBell.run({ input: { topic: `thread ${id}` } });
    try {
      for (;;) {
        const thread = await threads.load(id);
        const left = until - clock.currentTimeMillis();
        const saves = thread?.question !== undefined && thread.lease.host !== undefined;
        if (!saves || left <= 0) return { thread, saves };

        await bell.wait(Math.min(REPAIR, left), signal);
      }
    } finally {
      bell.end();
    }
  },
});

/** The save that a task brings in. It is fixed now, so later work does not change the task. */
const fromOf = operation({
  label: "harness.fromOf",
  input: z.object({ take: z.string(), project: z.string(), alone: z.boolean() }),
  depends: { savedThread },
  run: async (
    { savedThread },
    { input: { take, project, alone } },
  ): Promise<No | { readonly kind: "from"; readonly from: NonNullable<Task["from"]> }> => {
    const { thread: other, saves } = await savedThread.run({ input: { id: take } });

    if (!other || other.gone) return { kind: "no", why: `There is no thread "${take}".` };
    if (other.project !== project) {
      return { kind: "no", why: `"${take}" is in the project "${other.project}".` };
    }
    if (saves) return { kind: "no", why: `"${take}" still saves its files. Try again soon.` };
    if (!other.saved || other.unsaved) {
      return { kind: "no", why: `"${take}" has no save of its last files.` };
    }
    return { kind: "from", from: { thread: take, save: other.saved, alone } };
  },
});

/** The project and the agent of the thread: its own, those of its origin, or the ones you gave. */
const startOf = operation({
  label: "harness.startOf",
  input: newTask,
  depends: { threads: threadsSlot.required, originOf, usual: agent },
  run: async ({ threads, originOf, usual }, { input }): Promise<Start | No> => {
    const { thread, branch, project = "home", agent = usual } = input;
    if (branch) return originOf.run({ input: { branch } });
    const had = await threads.load(thread);
    return { kind: "start", project: had?.project ?? project, agent: had?.agent ?? agent };
  },
});

/** The machine that you chose for a new thread. */
const placeOf = operation({
  label: "harness.placeOf",
  input: z.object({ thread: z.string(), on: z.string(), start: z.custom<Start>() }),
  depends: { threads: threadsSlot.required, outOf },
  run: async ({ threads, outOf }, { input: { thread, on, start } }): Promise<Start | No> => {
    const had = await threads.load(thread);
    if (had && !had.gone) {
      const why = `"${thread}" is there already. To move it: turnyard use ${thread} --on ${on}`;
      return { kind: "no", why };
    }

    const why = outOf.run({ input: { project: start.project, host: on } });
    return why === undefined ? { ...start, home: on } : { kind: "no", why };
  },
});

/** Why nobody can do this task. */
const wrongIn = operation({
  label: "harness.wrongIn",
  input: newTask,
  run: (_, { input: { text, take, how, check } }): string | undefined => {
    if (!text && (take === undefined || check !== undefined)) return "A task needs words.";
    if (check !== undefined && how === "now") return "A task with a check waits for its own turn.";
    if (take === undefined || how !== "now") return undefined;
    return "Work comes in between two runs, not in a run.";
  },
});

type New = Extract<Input, { kind: "send" }>;

/** Where the task starts: in the thread that is there, or in a new one, on the machine that it names. */
const beginOf = operation({
  label: "harness.beginOf",
  input: newTask,
  depends: { startOf, placeOf },
  run: async ({ startOf, placeOf }, { input }) => {
    const { thread, on } = input;
    const found = await startOf.run({ input });
    if (found.kind === "no") return found;

    const { outside = found.outside, way = found.way } = input;
    const start = { ...found, outside, way };
    if (on === undefined) return start;

    return placeOf.run({ input: { thread, on, start } });
  },
});

/** The task as the thread keeps it. */
const taskOf = operation({
  label: "harness.taskOf",
  input: newTask,
  run: (_, { input, clock }): Task => {
    const { id, by, text = "", how = "next", notBefore, other, files, check: run } = input;
    const check = run === undefined ? undefined : { run };
    return { id, by, text, how, at: clock.currentTimeMillis(), notBefore, other, files, check };
  },
});

/** A task that the thread did not have, with all that must be fixed now. */
const newOf = operation({
  label: "harness.newOf",
  input: newTask,
  depends: { wrongIn, beginOf, fromOf, taskOf },
  run: async ({ wrongIn, beginOf, fromOf, taskOf }, { input }): Promise<New | No> => {
    const { text = "", take } = input;
    const wrong = wrongIn.run({ input });
    if (wrong) return { kind: "no", why: wrong };

    const start = await beginOf.run({ input });
    if (start.kind === "no") return start;

    const task = taskOf.run({ input });
    if (take === undefined) return { ...start, kind: "send", had: false, task };

    const { project } = start;
    const got = await fromOf.run({ input: { take, project, alone: !text } });
    if (got.kind === "no") return got;

    const words = text || `Take the work of ${take}.`;
    return { ...start, kind: "send", had: false, task: { ...task, text: words, from: got.from } };
  },
});

/** Puts a task in a thread, and makes the thread when it is new. */
export const send = operation({
  label: "harness.send",
  input: newTask,
  depends: { threads: threadsSlot.required, change, newOf },
  run: async ({ threads, change, newOf }, { input }): Promise<Changed> => {
    const { thread: id } = input;
    const thread = await threads.load(id);
    if (thread && (await threads.has({ id, task: input.id }))) return { kind: "same", thread };

    const said = await newOf.run({ input });
    return said.kind === "no" ? said : change.run({ input: { id, input: said } });
  },
});

/** An agent goes on at a later time. None: the task is there. Or why not. You see this task in its thread, and can change or drop it. */
export const later = operation({
  label: "harness.later",
  input: laterShape,
  depends: { threads: threadsSlot.required, send },
  run: async (
    { threads, send },
    { input: { thread, id, text, minutes }, clock },
  ): Promise<string | undefined> => {
    if (!(await threads.load(thread))) return `There is no thread "${thread}".`;

    const notBefore = clock.currentTimeMillis() + minutes * 60_000;
    const input = { thread, id, by: thread, other: true, text, notBefore };
    const got = await send.run({ input });
    return got.kind === "no" ? got.why : undefined;
  },
});

/** Why this thread cannot have this account or this machine. None: it can. */
const refusal = operation({
  label: "harness.refusal",
  input: z.object({ thread: z.string(), said: saidShape }),
  depends: { threads: threadsSlot.required, whyNot, whyNotOn },
  run: async ({ threads, whyNot, whyNotOn }, { input: { thread: id, said } }) => {
    if (said.kind !== "use" && said.kind !== "on") return undefined;
    const thread = await threads.load(id);
    if (!thread) return undefined;

    return said.kind === "use"
      ? whyNot.run({ input: { thread, account: said.account } })
      : whyNotOn.run({ input: { thread, host: said.host } });
  },
});

/** What a person says to a thread that is there. */
export const tell = operation({
  label: "harness.tell",
  input: z.object({ thread: z.string(), said: saidShape }),
  depends: { change, refusal },
  run: async ({ change, refusal }, { input: { thread, said } }): Promise<Changed> => {
    const why = await refusal.run({ input: { thread, said } });
    if (why !== undefined) return { kind: "no", why };
    return change.run({ input: { id: thread, input: said } });
  },
});

/** When a thread could start: after its last step, or after the time that it had to wait for. */
const couldStart = operation({
  label: "harness.couldStart",
  input: z.object({ thread: z.string() }),
  depends: { list: listSlot.required, threads: threadsSlot.required },
  run: async ({ list, threads }, { input: { thread: id }, clock }) => {
    const [row] = await list.find({ id });
    const thread = await threads.load(id);
    return Math.max(row?.at ?? clock.currentTimeMillis(), thread?.notBefore ?? 0);
  },
});

/** You paused the account that would pay for this thread here. */
const isUnpaidAt = operation({
  label: "harness.isUnpaidAt",
  input: z.object({ host: z.string(), id: z.string(), pauses: z.custom<Pauses>() }),
  depends: { threads: threadsSlot.required, unpaid },
  run: async ({ threads, unpaid }, { input: { host, id, pauses } }) => {
    if (!pauses.accounts.length) return false;
    const thread = await threads.load(id);
    return thread !== undefined && unpaid.run({ input: { host, thread, pauses } }) !== undefined;
  },
});

/** Gives a thread to a host that has its place for it. None: another was faster, or it has no task. */
const handOver = operation({
  label: "harness.handOver",
  input: z.object({ host: z.string(), id: z.string() }),
  depends: {
    since: sinceTag,
    limits: limitsSlot.required,
    change,
    couldStart,
    count: countSlot.required,
  },
  run: async (deps, { input: { host, id }, clock }): Promise<Thread | undefined> => {
    const { since, limits, change, couldStart, count } = deps;
    const ready = await couldStart.run({ input: { thread: id } });
    const got = await change.run({
      input: { id, input: { kind: "take", host, above: since.above } },
    });
    if (got.kind === "step") {
      const value = Math.max(0, clock.currentTimeMillis() - ready);
      count.run({ input: { name: "start", value } });
      return got.thread;
    }

    if (got.thread?.lease.host !== host) await limits.give({ name: host, who: id });
    return undefined;
  },
});

/** Takes one thread for a host, when both are there: a thread and a free place. */
const takeOne = operation({
  label: "harness.takeOne",
  input: z.object({ host: z.string(), most: z.number(), pauses: z.custom<Pauses>() }),
  depends: {
    queue: queueSlot.required,
    limits: limitsSlot.required,
    lanesOf,
    isUnpaidAt,
    handOver,
  },
  run: async (deps, { input, clock }): Promise<Thread | undefined> => {
    const { queue, limits, lanesOf, isUnpaidAt, handOver } = deps;
    const { host, most, pauses } = input;

    const lanes = lanesOf.run({ input: { host, pauses } });
    while ((await limits.who(host)).length < most) {
      const id = await queue.take(lanes);
      if (id === undefined) return undefined;
      // The queue can lose it: it gets each thread again that waits and is not paused.
      if (await isUnpaidAt.run({ input: { host, id, pauses } })) continue;

      // The place first: a host that starts again finds its old threads by their places.
      const until = clock.currentTimeMillis() + LEASE;
      if (!(await limits.take({ name: host, who: id, until, most }))) return undefined;

      const thread = await handOver.run({ input: { host, id } });
      if (thread) return thread;
    }
    return undefined;
  },
});

/** Takes the next threads for a host. The others go together when there is a first one: most
 * times nobody waits. */
const takeNext = operation({
  label: "harness.takeNext",
  input: z.object({ host: z.string(), most: z.number(), takes: z.number() }),
  depends: {
    since: sinceTag,
    paused: pausesSlot.required,
    limits: limitsSlot.required,
    takeOne,
  },
  run: async (deps, { input: { takes, ...asked }, clock }): Promise<Thread[]> => {
    const { since, paused, limits, takeOne } = deps;
    if (clock.currentTimeMillis() < since.until) return [];
    const pauses = await paused.run();
    if (pauses.all || pauses.machines.includes(asked.host)) return [];

    const input = { ...asked, pauses };
    const first = await takeOne.run({ input });
    if (!first) return [];

    const free = input.most - (await limits.who(input.host)).length;
    const more = Array.from({ length: Math.max(0, Math.min(free, takes - 1)) }, () =>
      takeOne.run({ input }),
    );
    return [first, ...(await Promise.all(more)).filter((thread) => thread !== undefined)];
  },
});

/** A host works on these threads only. It gives back each other one that it has here: it started
 * again, or the answer with the thread got lost. */
const giveBack = operation({
  label: "harness.giveBack",
  input: z.object({ host: z.string(), has: z.array(z.string()) }),
  depends: { limits: limitsSlot.required, threads: threadsSlot.required, change },
  run: async ({ limits, threads, change }, { input: { host, has } }) => {
    for (const { who: id } of await limits.who(host)) {
      if (has.includes(id)) continue;
      const { lease } = (await threads.load(id)) ?? {};
      if (lease?.host === host) {
        await change.run({ input: { id, input: { kind: "stopped", lease: lease.n } } });
      }
      await limits.give({ name: host, who: id });
    }
  },
});

/** What a host says when it asks for work. */
export const askShape = z.object({
  places: z.number(),
  /** What it can work on. */
  offers: z.array(offerShape),
  /** The threads that it works on now. */
  has: z.array(z.string()),
  /** It can take so many with one answer. */
  takes: z.optional(z.number()),
});

export type Ask = z.infer<typeof askShape>;

/** The next threads for a host. It waits for one until the signal ends. */
export const next = operation({
  label: "harness.next",
  input: z.extend(askShape, { host: z.string(), until: z.instanceof(AbortSignal) }),
  depends: { heardHost, giveBack, takeNext, openBell },
  run: async (deps, { input }): Promise<Thread[]> => {
    const { heardHost, giveBack, takeNext, openBell } = deps;
    const { host, places: most, offers, has, takes = TAKES, until } = input;
    await heardHost.run({ input: { host, places: most, offers } });
    await giveBack.run({ input: { host, has } });

    const bell = openBell.run({ input: { topic: "work" } });
    try {
      while (!until.aborted) {
        const threads = await takeNext.run({ input: { host, most, takes } });
        if (threads.length) return threads;

        await bell.wait(REPAIR, until);
      }
      return [];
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
  | { readonly kind: "stopped"; readonly lease: number; readonly saved?: Saved | undefined };

/** What a host hears back. */
export type HostHears =
  | { readonly kind: "step" | "same"; readonly thread: Thread }
  | { readonly kind: "no"; readonly why: string; readonly thread?: Thread | undefined };

/** What some agents write and do now. Nobody keeps it: the whole text comes as a line. */
export const grow = operation({
  label: "harness.grow",
  input: z.object({ all: z.array(grownShape) }),
  depends: { tellAll },
  run: ({ tellAll }, { input }) => tellAll.run({ input: { kind: "grows", ...input } }),
});

/** The threads that a machine works on now. */
export const worksOn = operation({
  label: "harness.worksOn",
  input: z.object({ host: z.string() }),
  depends: { limits: limitsSlot.required },
  run: async ({ limits }, { input: { host } }) => (await limits.who(host)).map(({ who }) => who),
});

/** The rule for a word. Only a call to the outside has one. */
const ruleFor = operation({
  label: "harness.ruleFor",
  input: z.object({ thread: z.string(), word: z.custom<Word>() }),
  depends: { threads: threadsSlot.required, rule: ruleSlot.required },
  run: async ({ threads, rule }, { input: { thread, word } }): Promise<Rule> => {
    if (word.kind !== "want") return "ask";
    const { project = "" } = (await threads.load(thread)) ?? {};
    return rule.run({ input: { project, call: word.call.name } });
  },
});

/** What a host says about a thread that it has. */
export const hostSays = operation({
  label: "harness.hostSays",
  input: z.object({ thread: z.string(), host: z.string(), says: z.custom<HostSays>() }),
  depends: { change, ruleFor, heardOf, limits: limitsSlot.required },
  run: async (deps, { input: { thread: id, host, says }, clock }): Promise<Changed> => {
    const { change, ruleFor, heardOf, limits } = deps;
    await heardOf.run({ input: { host } });
    if (says.kind === "write") {
      const { word } = says;
      const rule = await ruleFor.run({ input: { thread: id, word } });
      return change.run({ input: { id, input: { ...says, rule } } });
    }

    const got = await change.run({ input: { id, input: says } });
    if (says.kind === "beat" && got.kind === "step") {
      const until = clock.currentTimeMillis() + LEASE;
      // It works there, so it has its place, also when the host now has fewer.
      await limits.take({ name: host, who: id, until, most: Infinity });
    }
    return got;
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
  run: async ({ threads }, { input: { thread: id } }) => {
    const thread = await threads.load(id);
    return thread?.gone ? undefined : thread;
  },
});

export const find = operation({
  label: "harness.find",
  input: z.object({ project: z.optional(z.string()), id: z.optional(z.string()) }),
  depends: { list: listSlot.required },
  run: ({ list }, { input }) => list.find(input),
});

export type News =
  | { readonly kind: "line"; readonly line: Line }
  /** Text that still grows. The whole of it comes as a line later. */
  | { readonly kind: "grow"; readonly text: string };

/** The text that grew for this thread, from a word about many threads. */
const pieceOf = operation({
  label: "harness.pieceOf",
  input: z.object({ thread: z.string(), word: z.string() }),
  run: (_, { input: { thread, word } }) => {
    // Most words are about other threads, so look before you read.
    if (!word.includes(JSON.stringify(thread))) return "";
    const hint = hintShape.parse(JSON.parse(word));
    if (hint.kind !== "grows") return "";
    return hint.all.find((one) => one.thread === thread)?.text ?? "";
  },
});

/** Hears the text of one thread that grows, until `end`. */
const openGrowth = operation({
  label: "harness.openGrowth",
  input: z.object({ thread: z.string() }),
  depends: { live: liveSlot.required, pieceOf, openBell },
  run: ({ live, pieceOf, openBell }, { input: { thread } }) => {
    const bell = openBell.run({ input: { topic: `thread ${thread}` } });
    let rings: Promise<boolean> | undefined;
    let words: string[] = [];
    let more = Promise.withResolvers<void>();

    const end = live.hear(ALL, (word) => {
      const text = pieceOf.run({ input: { thread, word } });
      if (!text) return;
      words.push(text);
      more.resolve();
    });
    return {
      end: () => {
        bell.end();
        end();
      },
      /** Waits for a step of the thread, or for words. False: there are only words. */
      comes: async (until: AbortSignal) => {
        rings ??= bell.wait(1000, until).then(() => true);
        const rang = await Promise.race([rings, more.promise.then(() => false)]);
        if (rang) rings = undefined;
        return rang;
      },
      take: () => {
        const all = words;
        words = [];
        more = Promise.withResolvers<void>();
        return all;
      },
    };
  },
});

/** Each line after `after`, then each new one, until the signal ends. */
export const follow = operation({
  label: "harness.follow",
  input: z.object({ thread: z.string(), after: z.number(), until: z.instanceof(AbortSignal) }),
  depends: { read, openGrowth },
  run: async function* (deps, { input: { thread, after, until } }): AsyncGenerator<News, void> {
    const { read, openGrowth } = deps;
    const growth = openGrowth.run({ input: { thread } });

    try {
      let last = after;
      let looks = true;

      while (!until.aborted) {
        const lines = looks ? await read.run({ input: { thread, after: last } }) : [];
        for (const line of lines) {
          last = line.n;
          yield { kind: "line", line };
        }

        // The words that came before these lines are in them.
        const words = growth.take();
        if (lines.length) continue;
        for (const text of words) yield { kind: "grow", text };

        // New words need no look at the lines.
        looks = await growth.comes(until);
      }
    } finally {
      growth.end();
    }
  },
});

/** The program that knows this call makes it. */
const makeCall = operation({
  label: "harness.makeCall",
  input: z.object({ thread: z.string(), effect: z.custom<Effect>() }),
  depends: { acts: actSlot.all, note: noteSlot.required },
  run: async ({ acts, note }, { input }): Promise<Acted> => {
    await note.run({ input });
    for (const act of acts) {
      const acted = await act.run({ input: input.effect });
      if (acted) return acted;
    }
    return { end: "failed", text: `Nobody here can "${input.effect.name}".` };
  },
});

/** Makes one call to the outside, in its time or never. */
const callOutside = operation({
  label: "harness.callOutside",
  input: z.object({ thread: z.string(), effect: z.custom<Effect>() }),
  depends: { makeCall, change },
  run: async ({ makeCall, change }, { input: { thread, effect }, clock, signal, log, obs }) => {
    obs.event("call", { thread, effect: effect.id });
    const left = effect.until - clock.currentTimeMillis();
    if (left <= 0) return;

    const over = new AbortController();
    const time = clock.sleep(left, AbortSignal.any([over.signal, signal]));
    time.then(
      () => over.abort(new Error("The time for this call is over.")),
      () => undefined,
    );
    const got = await makeCall.settle({ input: { thread, effect }, signal: over.signal });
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
    /** Each makes the calls to the outside that it knows. */
    acts: actSlot.all,
    note: noteSlot.required,
    /** What a restore said, if there was one. */
    since: sinceTag,
    /** What you paused. */
    pauses: pausesSlot.required,
    /** The machines that a project may use, and the ones that joined. */
    allowed: allowedSlot.required,
    joined: joinedSlot.required,
    agent: agent.required,
    rule: ruleSlot.required,
    /** Can a thread have this account on the machine of the server? */
    choose: chooseSlot.required,
    /** The name of this server: only one of them looks for work that got lost. */
    server: serverName.required,
    /** Counts how well it goes. */
    count: countSlot.required,
    /** Each yes, and each account that paid. */
    record: recordSlot.required,
    used: usedSlot.required,
  },
  exports: {
    send,
    later,
    tell,
    read,
    state,
    find,
    follow,
    why,
    remove,
    gone,
    next,
    wait,
    grow,
    worksOn,
    row: rowOf,
    hostSays,
    agents: agentsOf,
    starts: startsOf,
    hostLooked: heardLook,
    hostOld: heardOld,
    pressed,
    machines,
    press,
    stuck,
  },
  hooks: {
    async start({ load, run, settle, next, closing, log, defer }) {
      await next();
      const works = { role: "worker", explain: "Tells the other stores what changed" } as const;
      const rings = { role: "worker", explain: "Wakes a loop" } as const;
      const makes = { role: "worker", explain: "Makes calls to the outside" } as const;
      await load(ear, { role: "worker", explain: "Hears the machines of the other servers" });
      const todo = await load(calls, { role: "state", explain: "Calls to make" });

      const relaying = async () => {
        const bell = await run(openBell, { input: { topic: "outbox", near: true } }, rings);
        while (!closing.aborted) {
          const round = await settle(relayRound, {}, works);
          if (round.status !== "success") log.warn("relay: a store did not answer");
          await bell.wait(round.status === "success" ? round.value : 1000, closing);
        }
        bell.end();
      };
      const calling = async () => {
        const bell = await run(openBell, { input: { topic: "calls", near: true } }, rings);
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
