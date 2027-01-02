import { z } from "zod/mini";

import { deliveryShape, rightsShape, type Seat } from "@/presets/shapes";

// A thread, its lines, and what can be said to it. The stores keep these as JSON, so each one is
// a shape that is checked when it comes back.

/** A command that proves the work of a task. The host runs it, and not the agent: it must fail before
 * the work, and pass after it. */
const proofShape = z.object({
  run: z.string().check(z.minLength(1)),
  /** This task brings results of the one that it names, where the command failed before the work. */
  of: z.optional(z.string()),
});

export type Proof = z.infer<typeof proofShape>;

/** A file that a person added. */
export const copyShape = z.object({
  name: z.string().check(z.regex(/^[^/\\]{1,100}$/)),
  /** The save that has it, and nothing else. */
  save: z.string().check(z.regex(/^[0-9a-f]{40,64}$/)),
  size: z.number(),
});

export type Copy = z.infer<typeof copyShape>;

/** Files of one task. */
export const copiesShape = z.array(copyShape).check(z.maxLength(10));

export const taskShape = z.object({
  /** From the surface. The same id twice is one task. */
  id: z.string().check(z.minLength(1)),
  by: z.string(),
  text: z.string().check(z.minLength(1)),
  /** `now`: immediate, for the agent that works. `next`: queued, at the end of the list. */
  how: z.enum(["next", "now"]),
  /** When it was sent. */
  at: z.number(),
  /** It waits until this time. */
  notBefore: z.optional(z.number()),
  /** The agent of the thread `by` wrote it, and not a person. It can be the agent of this thread. */
  other: z.optional(z.boolean()),
  files: z.optional(copiesShape),
  /** It has the results of these threads, and no words of a person. */
  results: z.optional(z.array(z.string())),
  /** It is done when this passes, and not before. */
  check: z.optional(proofShape),
  /** Bring the work of this thread in first. The save is fixed when the task is sent. */
  from: z.optional(
    z.object({
      thread: z.string(),
      save: z.string(),
      /** There is nothing else to do. */
      alone: z.boolean(),
    }),
  ),
});

export type Task = z.infer<typeof taskShape>;

/** A task that an agent gives to itself, for a later time. */
export const laterShape = z.object({
  thread: z.string(),
  id: z.string(),
  text: z.string().check(z.trim(), z.minLength(1)),
  minutes: z.number().check(z.minimum(1), z.maximum(60 * 24 * 90)),
});

export type Later = z.infer<typeof laterShape>;

/** Work that an agent gives to other threads. */
export const shareShape = z.object({
  tasks: z
    .array(
      z.object({
        /** All that the other thread hears. */
        text: z.string().check(z.minLength(1)),
        /** Who does it, by the preset. */
        role: z.string(),
        /** A thread that is there already. None: a new one. */
        thread: z.optional(z.string()),
        delivery: deliveryShape,
        /** The server fills this in: what that thread is for this one. */
        kinds: z.optional(z.array(z.enum(["new", "own", "giver", "any"]))),
        /** The server fills this in. */
        agent: z.optional(z.string()),
        /** The command that proves it. */
        check: z.optional(z.string().check(z.minLength(1))),
      }),
    )
    .check(z.minLength(1)),
  /** What comes back: one task with all results, one for each, or nothing. */
  back: z.enum(["all", "each", "no"]),
});

export type Share = z.infer<typeof shareShape>;

/** How the work ended that another thread gave. */
const endShape = z.object({
  /** taken: the words went into a task that this thread gave before, whose result comes. */
  how: z.enum(["done", "stopped", "skipped", "dropped", "timeout", "failed", "taken"]),
  text: z.string(),
  /** Its files when the work came, and at the end. */
  from: z.optional(z.string()),
  save: z.optional(z.string()),
});

export type End = z.infer<typeof endShape>;

const childShape = z.object({
  /** The name of its thread. */
  id: z.string(),
  agent: z.string(),
  role: z.optional(z.string()),
  text: z.string(),
  check: z.optional(z.string()),
  /** It goes to the agent at its next step. */
  immediate: z.optional(z.boolean()),
  /** It goes into a task that is open there, and that this thread gave. So it is no task more. */
  steers: z.optional(z.boolean()),
  /** It was there before this work. */
  old: z.optional(z.boolean()),
  /** It has the work. */
  made: z.boolean(),
  /** You stopped it together with this thread. */
  recalled: z.optional(z.boolean()),
  end: z.optional(endShape),
});

export type Child = z.infer<typeof childShape>;

/** Threads that got work together. */
const groupShape = z.object({
  id: z.string(),
  /** The task in which they started. */
  task: z.string(),
  back: shareShape.shape.back,
  /** 1: a person wrote the task. */
  depth: z.optional(z.number()),
  /** The message of a person that it comes from, by its time. */
  asked: z.optional(z.number()),
  /** New ones start from these files. */
  save: z.optional(z.string()),
  /** Their results go to a task that has this check too. */
  check: z.optional(proofShape),
  children: z.array(childShape),
});

export type Group = z.infer<typeof groupShape>;

/** Work that came from another thread. */
const orderShape = z.object({
  thread: z.string(),
  /** Its task here. */
  task: z.string(),
  /** 1: a person wrote the task in the other thread. */
  depth: z.number(),
  /** The message of a person that it comes from, by its time. */
  asked: z.optional(z.number()),
  /** The files when it came. */
  save: z.optional(z.string()),
  /** This thread was there before. */
  old: z.optional(z.boolean()),
  steers: z.optional(z.boolean()),
  /** No thread gave it: a record of the project started it, and `thread` is the key of that one. */
  record: z.optional(z.boolean()),
  /** Its words came into this task, which was at work. They end together. */
  into: z.optional(z.string()),
  /** It may be at work so long, as the preset writes it. None: for ever. */
  timeout: z.optional(z.string()),
  /** So long it was at work already, in milliseconds, and since when it is at work now. */
  spent: z.optional(z.number()),
  since: z.optional(z.number()),
  /** How it ended. The other thread hears it, once. */
  end: z.optional(endShape),
  /** The other thread heard it. */
  told: z.optional(z.boolean()),
});

export type Order = z.infer<typeof orderShape>;

/** The thread that started this one. Before 0.15.0, its work was here too. */
const parentShape = z.object({
  ...z.partial(orderShape).shape,
  thread: z.string(),
});

export type Parent = z.infer<typeof parentShape>;

/** What a thread is for, when records started it: this one, or with no key each one of its project. */
const servesShape = z.object({ record: z.optional(z.string()) });

/** A call to the outside that happens at most once, such as a push. */
const callShape = z.object({
  name: z.string(),
  input: z.string(),
  /** What a person must know before they say yes. */
  note: z.optional(z.string()),
  /** What only the program that makes the call reads. */
  data: z.optional(z.string()),
  /** It starts threads. Nobody makes this call: the thread writes it down, and that is enough. */
  share: z.optional(shareShape),
  /** The agent takes the files of another thread itself. The thread only writes that down. */
  take: z.optional(z.object({ from: z.string(), save: z.string() })),
  /** Its session is full, and the task is not done: this is the next step, for the fresh session. */
  handoff: z.optional(z.string()),
});

export type Call = z.infer<typeof callShape>;

export const effectShape = z.object({
  id: z.string(),
  ...callShape.shape,
  /** The call can no longer happen after this time. */
  until: z.number(),
});

export type Effect = z.infer<typeof effectShape>;

const asked = { id: z.string(), ask: z.string(), choices: z.array(z.string()) };

export const questionShape = z.discriminatedUnion("about", [
  /** The agent asks. With no choices, any words are an answer. */
  z.object({ about: z.literal("agent"), ...asked }),
  /** The turn failed too often. */
  z.object({ about: z.literal("tries"), ...asked }),
  /** May this call happen? */
  z.object({ about: z.literal("may"), ...asked, call: callShape }),
  /** Nobody knows if this call happened. */
  z.object({ about: z.literal("happened"), ...asked, call: callShape, effect: z.string() }),
]);

export type Question = z.infer<typeof questionShape>;

/** The files of a thread after a run: a Git commit of ours. */
export const savedShape = z.object({
  commit: z.string(),
  /** Not in it, such as files that Git ignores. */
  left: z.array(z.string()),
});

export type Saved = z.infer<typeof savedShape>;

/** The work of another thread, brought into this one. */
const joinedShape = z.object({
  files: z.array(z.string()),
  /** Both threads changed these. Then nothing was written. */
  both: z.array(z.string()),
});

export type Joined = z.infer<typeof joinedShape> & { readonly saved?: Saved | undefined };

/** Where a branch can start: the end of a task. */
const markShape = z.object({
  /** The agent's own session, and its last message there. */
  session: z.optional(z.string()),
  point: z.optional(z.string()),
  /** The account that paid in it. */
  payer: z.optional(z.string()),
  save: z.optional(z.string()),
});

const originShape = z.object({
  thread: z.string(),
  task: z.string(),
  /** How often that thread had moved: its folders have this number. */
  moves: z.optional(z.number()),
  ...markShape.shape,
});

export type Origin = z.infer<typeof originShape>;

/** Who pays for the model calls of a run. An agent with no account has none. */
const payerShape = z.object({
  account: z.optional(z.string()),
  /** It is the backup, in place of this account. */
  instead: z.optional(z.object({ account: z.string(), why: z.enum(["ended", "full"]) })),
});

export type Payer = z.infer<typeof payerShape>;

const sessionShape = z.object({
  session: z.string(),
  /** Which words of ours it starts with. None: it goes on with the ones that it has. */
  prompt: z.optional(z.string()),
});

const didShape = z.object({
  name: z.string(),
  input: z.string(),
  end: z.string(),
  /** The subagent that made the call. None: the agent itself. */
  by: z.optional(z.string()),
});

/** Work beside the agent, which its own program runs. */
export const workShape = z.object({
  id: z.string(),
  name: z.string(),
  what: z.string(),
  state: z.enum(["started", "done", "failed", "stopped"]),
  tokens: z.optional(z.number()),
});

export type Work = z.infer<typeof workShape>;

/** The tokens of all model calls of a run, also those of its subagents. */
export const tokensShape = z.object({
  /** Read, and not in the cache. */
  fresh: z.number(),
  written: z.number(),
  cached: z.number(),
  out: z.number(),
  /** What the largest call read: so long is the context. */
  size: z.number(),
});

export type Tokens = z.infer<typeof tokensShape>;

/** The agent made its context short. It knows its old words only from a summary. */
const summaryShape = z.object({ before: z.number(), after: z.optional(z.number()) });

/** Its session has so many tokens now, and its preset permits so many. */
const fullShape = z.object({ size: z.number(), most: z.number() });

/** What a session says to the one after it. */
const handoffShape = z.object({ next: z.string() });

const checkedShape = z.object({
  run: z.string(),
  passed: z.boolean(),
  /** The end of what it wrote. */
  text: z.string(),
});

/** One thing that happened. It never changes. */
export const bodyShape = z.discriminatedUnion("kind", [
  /** A task came to the agent: its turn starts, or its words came in the turn that runs. */
  z.object({ kind: z.literal("task"), task: taskShape }),
  /** What really runs, as the agent says it. A backup is named once, when it starts to pay. */
  z.object({
    kind: z.literal("run"),
    lease: z.number(),
    host: z.string(),
    agent: z.string(),
    version: z.string(),
    model: z.string(),
    trace: z.string(),
    ...payerShape.shape,
  }),
  /** The agent starts, with this session of its own. */
  z.object({ kind: z.literal("session"), ...sessionShape.shape }),
  z.object({ kind: z.literal("text"), text: z.string() }),
  /** A tool call that the agent made itself. */
  z.object({ kind: z.literal("did"), ...didShape.shape }),
  /** A subagent or a background command of the agent starts or ends. */
  z.object({ kind: z.literal("work"), ...workShape.shape }),
  z.object({ kind: z.literal("used"), ...tokensShape.shape }),
  z.object({ kind: z.literal("summary"), ...summaryShape.shape }),
  /** Its session is full. The next turn starts a fresh one. */
  z.object({ kind: z.literal("full"), ...fullShape.shape }),
  /** The task goes on in a fresh session, when this one has ended its turn. */
  z.object({ kind: z.literal("handoff"), ...handoffShape.shape }),
  /** Its preset names these skills, and its folder does not have them. */
  z.object({ kind: z.literal("lacks"), skills: z.array(z.string()) }),
  /** Before a call to the outside. */
  z.object({ kind: z.literal("wanted"), effect: z.string(), ...callShape.shape }),
  /** After it. */
  z.object({
    kind: z.literal("outcome"),
    effect: z.string(),
    end: z.enum(["done", "failed", "refused", "skipped"]),
    text: z.string(),
  }),
  z.object({ kind: z.literal("question"), question: questionShape }),
  z.object({
    kind: z.literal("answer"),
    question: z.string(),
    value: z.string(),
    by: z.string(),
  }),
  z.object({ kind: z.literal("saved"), ...savedShape.shape }),
  /** The save failed. The files are only in their folder. */
  z.object({ kind: z.literal("unsaved"), why: z.string() }),
  z.object({ kind: z.literal("joined"), from: z.string(), ...joinedShape.shape }),
  /** The agent takes the files of another thread. */
  z.object({ kind: z.literal("takes"), from: z.string(), save: z.string() }),
  /** Its role may not change files, and these are changed. So its result does not count. */
  z.object({
    kind: z.literal("changed"),
    files: z.array(z.string()),
    /** The save that has them as they were. */
    base: z.string(),
    tries: z.number(),
  }),
  /** The host ran the check of the task. */
  z.object({
    kind: z.literal("checked"),
    when: z.enum(["before", "after"]),
    ...checkedShape.shape,
  }),
  /** It goes on with another machine, from its last save. `lost`: work after that save. */
  z.object({ kind: z.literal("moved"), from: z.string(), to: z.string(), lost: z.boolean() }),
  /** This thread started other ones. */
  z.object({
    kind: z.literal("shared"),
    threads: z.array(
      z.object({
        id: z.string(),
        agent: z.string(),
        role: z.optional(z.string()),
        text: z.string(),
      }),
    ),
  }),
  /** The work of one of them ended. */
  z.object({ kind: z.literal("back"), thread: z.string(), end: endShape }),
  /** A try that failed. The turn is still open. */
  z.object({ kind: z.literal("fault"), why: z.string(), tries: z.number() }),
  z.object({
    kind: z.literal("close"),
    task: z.string(),
    end: z.enum(["done", "stopped", "skipped", "dropped", "timeout"]),
    text: z.string(),
    /** None: its files are not saved. */
    mark: z.optional(markShape),
  }),
]);

export type Body = z.infer<typeof bodyShape>;

export const lineShape = z.object({ n: z.number(), at: z.number(), body: bodyShape });

export type Line = z.infer<typeof lineShape>;

export const threadShape = z.object({
  id: z.string(),
  /** Goes up by one with each step. */
  rev: z.number(),
  title: z.string(),
  project: z.string(),
  agent: z.string(),
  /** The machine with its files. Only that one may work on it. None: no machine had it yet. */
  home: z.optional(z.string()),
  /** The machine that you chose for its next run. */
  to: z.optional(z.string()),
  /** It came from another machine: how often, and the save that it starts from there. */
  moved: z.optional(z.object({ n: z.number(), save: z.optional(z.string()) })),
  lease: z.object({
    /** The number of the last lease. */
    n: z.number(),
    /** The host that has it. None: the thread is free. */
    host: z.optional(z.string()),
    until: z.number(),
    /** How many things this lease wrote. */
    wrote: z.number(),
  }),
  /** What its preset permits. A thread from before presets has none, until its next step. */
  role: z.optional(rightsShape),
  /** None: the one that its agent takes by itself. */
  model: z.optional(z.string()),
  /** When its role may not change files: the save before its work, and the saves that came in since. */
  base: z.optional(z.string()),
  takes: z.optional(z.array(z.string())),
  /** The messages that it gave to each role since `asked`. */
  given: z.optional(z.record(z.string(), z.number())),
  /** The newest message of a person that its work comes from, by its time. That person wrote here, or
   * in a thread that gave it work. */
  asked: z.optional(z.number()),
  /** The agent's own session. The next run goes on with it. */
  session: z.optional(z.string()),
  /** That session is full, or its program made it short. So the next turn starts a fresh one. */
  full: z.optional(z.boolean()),
  /** The account that you chose for it. None: the project decides. */
  account: z.optional(z.string()),
  /** The account of its last run. */
  payer: z.optional(z.string()),
  /** The last save of its files. */
  saved: z.optional(z.string()),
  /** The save after its last run failed. */
  unsaved: z.optional(z.boolean()),
  /** The thread that it branched from. */
  origin: z.optional(originShape),
  /** The thread that started it. */
  parent: z.optional(parentShape),
  /** Records started it, and can give it more work. */
  serves: z.optional(servesShape),
  /** Words of strangers come in, and everybody can read its answers, as with a GitHub issue. So its
   * agent sees no other thread. */
  outside: z.optional(z.boolean()),
  /** From before presets: the name of the text that said how its agent works. */
  way: z.optional(z.string()),
  /** The work that other threads gave it: all that is open, and the last ones that ended. */
  orders: z.optional(z.array(orderShape)),
  /** The threads that it started, until the last one of a group is done. */
  groups: z.optional(z.array(groupShape)),
  /** How many threads it ever started: each one gets a number. */
  born: z.optional(z.number()),
  waiting: z.array(taskShape),
  /** After "stop": the tasks wait for "go on", or for a new one. */
  paused: z.boolean(),
  turn: z.optional(
    z.object({
      task: taskShape,
      /** Its first line. */
      from: z.number(),
      tries: z.number(),
      /** `passed`: its check passed after the work. */
      check: z.optional(z.enum(["failed", "passed"])),
      effect: z.optional(effectShape),
      /** The task is not done when this session ends its turn: a fresh one goes on with it. */
      handoff: z.optional(z.boolean()),
      /** So many sessions handed it on, since a person wrote or said that it may go on. */
      handoffs: z.optional(z.number()),
      /** The last words of its agent, when its time has a limit. */
      said: z.optional(z.string()),
      /** Its time is over. The host stops the agent and saves the files, and then the turn ends. */
      over: z.optional(z.boolean()),
    }),
  ),
  question: z.optional(questionShape),
  /** The last answer, so that the same one twice counts once. */
  answered: z.optional(z.object({ question: z.string(), value: z.string() })),
  /** The next try. */
  notBefore: z.optional(z.number()),
  /** The number of the last line. */
  last: z.number(),
  /** You deleted it. Only its name is here, so that nobody gets it again, and the commits that each
   * machine must still remove. */
  gone: z.optional(z.object({ saves: z.array(z.string()) })),
});

export type Thread = z.infer<typeof threadShape>;

/** What a host says about the run that it has. */
export const wordShape = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("run"),
    agent: z.string(),
    version: z.string(),
    model: z.string(),
    trace: z.string(),
    ...payerShape.shape,
  }),
  z.object({ kind: z.literal("session"), ...sessionShape.shape }),
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({ kind: z.literal("did"), ...didShape.shape }),
  z.object({ kind: z.literal("used"), ...tokensShape.shape }),
  z.object({ kind: z.literal("summary"), ...summaryShape.shape }),
  /** So many tokens are in its session. */
  z.object({ kind: z.literal("full"), size: z.number() }),
  z.object({ kind: z.literal("handoff"), ...handoffShape.shape }),
  /** Its preset names these skills, and its folder does not have them. */
  z.object({ kind: z.literal("lacks"), skills: z.array(z.string()) }),
  /** A subagent or a background command of the agent starts or ends. */
  z.object({ kind: z.literal("work"), ...workShape.shape }),
  /** The agent gets the words of a "now" task. */
  z.object({ kind: z.literal("took"), task: z.string() }),
  z.object({ kind: z.literal("saved"), ...savedShape.shape }),
  /** The save failed. The files are only in their folder. */
  z.object({ kind: z.literal("unsaved"), why: z.string() }),
  z.object({ kind: z.literal("joined"), ...joinedShape.shape }),
  /** So were its files before the task. */
  z.object({ kind: z.literal("base"), save: z.string() }),
  z.object({ kind: z.literal("takes"), from: z.string(), save: z.string() }),
  /** Its role may not change files, and these are changed. No agent works now. */
  z.object({ kind: z.literal("changed"), files: z.array(z.string()) }),
  /** No agent works while the check runs. */
  z.object({ kind: z.literal("checked"), ...checkedShape.shape }),
  /** The agent wants a call to the outside. */
  z.object({ kind: z.literal("want"), call: callShape }),
  // The host stops the agent first, and then says one of these.
  z.object({ kind: z.literal("ask"), ask: z.string(), choices: z.array(z.string()) }),
  z.object({
    kind: z.literal("fault"),
    why: z.string(),
    again: z.optional(z.number()),
    /** Another try by itself has no sense. */
    asks: z.optional(z.boolean()),
  }),
  z.object({ kind: z.literal("end"), text: z.string(), point: z.optional(z.string()) }),
]);

export type Word = z.infer<typeof wordShape>;

/** Your rule for a call to the outside. */
export type Rule = "yes" | "ask" | "no";

/** All that can be said to a thread. */
export type Input =
  // A person, or a surface.
  | {
      readonly kind: "send";
      readonly task: Task;
      /** The thread had a task with this id at some time. */
      readonly had: boolean;
      /** For a thread that is new. */
      readonly project: string;
      readonly agent: string;
      readonly model?: string | undefined;
      /** What its preset permits. */
      readonly role?: Seat["role"] | undefined;
      readonly origin?: Origin | undefined;
      /** Another thread gives this work. */
      readonly order?: Order | undefined;
      readonly serves?: Thread["serves"];
      /** The account of its parent. */
      readonly account?: string | undefined;
      /** The machine for a thread that is new. None: the first one that can. */
      readonly home?: string | undefined;
      /** From now on, strangers can write in this thread, and read its answers. */
      readonly outside?: boolean | undefined;
    }
  | {
      readonly kind: "answer";
      readonly question: string;
      readonly value: string;
      readonly by: string;
    }
  /** `all`: the threads that it started stop too. */
  | { readonly kind: "stop"; readonly all?: boolean | undefined }
  | { readonly kind: "go" }
  | { readonly kind: "edit"; readonly task: string; readonly text: string }
  /** Before that task. None: at the end. */
  | { readonly kind: "move"; readonly task: string; readonly before?: string }
  | { readonly kind: "drop"; readonly task: string }
  /** The thread goes, with all its lines. `saves`: the files that you gave it, and its pushes. */
  | { readonly kind: "delete"; readonly saves: readonly string[] }
  /** This account pays, from the next run on. */
  | { readonly kind: "use"; readonly account: string }
  /** This machine works on it, from the next run on. */
  | { readonly kind: "on"; readonly host: string }
  // A host.
  /** `above`: each lease from before a restore has a smaller number. */
  | { readonly kind: "take"; readonly host: string; readonly above?: number | undefined }
  | { readonly kind: "beat"; readonly lease: number }
  | {
      readonly kind: "write";
      readonly lease: number;
      /** The first one of a lease is 1. */
      readonly n: number;
      readonly word: Word;
      /** For a `want`. */
      readonly rule: Rule;
      /** Why this want cannot be, as the server sees it. */
      readonly wrong?: string | undefined;
    }
  | { readonly kind: "stopped"; readonly lease: number; readonly saved?: Saved | undefined }
  // The server.
  | {
      readonly kind: "outcome";
      readonly effect: string;
      readonly end: "done" | "failed";
      readonly text: string;
    }
  /** Is a time over? */
  | { readonly kind: "look" }
  /** After a restore: no machine has it now. These calls went out, and the thread does not know them. The
   * newest one is the last one. */
  | { readonly kind: "lost"; readonly calls: readonly Call[] }
  // The server, between a thread that gives work and one that gets it. `task`: the name of this work.
  | { readonly kind: "made"; readonly child: string; readonly task: string }
  | { readonly kind: "back"; readonly child: string; readonly task: string; readonly end: End }
  /** The thread that gave this work stopped it. */
  | { readonly kind: "recall"; readonly task: string }
  /** The thread that gave this work knows its end. */
  | { readonly kind: "told"; readonly task: string };

export type InputOf<K extends Input["kind"]> = Extract<Input, { kind: K }>;

/** One step: all of it is written, or none. */
export type Step = {
  readonly kind: "step";
  readonly thread: Thread;
  readonly lines: readonly Line[];
  /** The queue, the timers or the list may have to know. */
  readonly tell: boolean;
  /** A task that is new. */
  readonly task?: string;
  /** All lines and tasks from before go. */
  readonly wipe?: true;
  /** The server that wrote this step makes this call, once. */
  readonly act?: Effect;
};

/** The thread had this already. */
export type Same = { readonly kind: "same" };

export type No = { readonly kind: "no"; readonly why: string };

export type Decision = Step | Same | No;
