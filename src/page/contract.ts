import { data, remoteData, rpc } from "@tinkered/core";
import { z } from "zod/mini";

import type { Alarm } from "@/alarms/shape";
import { type Head, type Make, shownShape as recordShape, writeShape } from "@/entities/shapes";
import { pausedShape } from "@/pauses";
import { memoryShown, movesShape, planShape } from "@/presets/shapes";
import { type Shown, shownShape } from "@/screens/shapes";
import { listedShape } from "@/secrets/shapes";
import { rowShape } from "@/stores/slots";
import { mailboxShape } from "@/surfaces/mailbox";
import { factShape } from "@/thread/crew";
import { tapShape } from "@/thread/said";
import { copiesShape, lineShape, questionShape, taskShape } from "@/thread/shapes";

/** The command that proves a task. */
export const proofShape = z.string().check(z.trim(), z.minLength(1));

// What a page can read, and what it can ask. Both sides import this.
//
// The server keeps none of it: it reads each part from the stores when a page asks. So a page shows
// the truth, and a page that was away asks again.

/** A thread has its lines in pages of this many, so a long one does not load at once. */
export const PAGE = 200;

/** A thread in the list. */
export const rowView = z.object({
  ...rowShape.shape,
  /** What it asks you. */
  ask: z.optional(z.string()),
});

export type RowView = z.infer<typeof rowView>;

/** The state of one thread. */
export const threadView = z.object({
  id: z.string(),
  rev: z.number(),
  title: z.string(),
  project: z.string(),
  /** How many times its project had moved to another preset when it started. */
  epoch: z.number(),
  agent: z.string(),
  /** The account that you chose. None: the first one of its project. */
  account: z.optional(z.string()),
  /** The machine of its next run. None: the first one that can. */
  place: z.optional(z.string()),
  state: rowShape.shape.state,
  /** The task that the agent works on. */
  task: z.optional(z.string()),
  waiting: z.array(taskShape),
  question: z.optional(questionShape),
  /** The thread that started it. */
  parent: z.optional(z.string()),
  /** How many of the threads that it started still work. */
  children: z.number(),
  /** The number of the last line. */
  last: z.number(),
});

export type ThreadView = z.infer<typeof threadView>;

export const lineView = z.object({ ...lineShape.shape, thread: z.string(), page: z.number() });

export type LineView = z.infer<typeof lineView>;

const rows = data({
  label: "page.rows",
  mode: "keyed",
  parse: rowView,
  key: ({ id }) => ({ id }),
});

const threads = data({
  label: "page.threads",
  mode: "keyed",
  parse: threadView,
  key: ({ id }) => ({ id }),
});

const lines = data({
  label: "page.lines",
  mode: "keyed",
  parse: lineView,
  key: ({ thread, page, n }) => ({ thread, page, n }),
});

/** What came after the last line: words that still grow, and what the agent does now. */
export const grows = data({
  label: "page.grows",
  mode: "keyed",
  parse: z.object({ thread: z.string(), text: z.string(), now: z.string() }),
  key: ({ thread }) => ({ thread }),
});

/** How a new thread can start: in this project, with this agent, and who can pay there. */
export type Start = {
  readonly project: string;
  readonly agent: string;
  readonly accounts: readonly string[];
  /** The machines that may work on it. */
  readonly machines: readonly string[];
};

/** All ways to start a new thread. The usual agent of a project comes first. */
export const starts = data<readonly Start[]>({ label: "page.starts", initial: [] });

const presetView = z.object({
  name: z.string(),
  version: z.number(),
  /** None: its work starts with records. */
  start: z.optional(z.string()),
  roles: z.readonly(z.array(z.string())),
});

export type PresetView = z.infer<typeof presetView>;

/** How agents can work, and what they may do. */
export const presets = data<readonly PresetView[]>({ label: "page.presets", initial: [] });

/** What agents keep for a project, and what you wrote for each of them. */
export const projectView = z.object({
  project: z.string(),
  /** 0: you wrote nothing yet. */
  version: z.int(),
  text: z.string(),
  memories: z.readonly(z.array(memoryShown)),
});

export type ProjectView = z.infer<typeof projectView>;

/** A project, and the preset that it follows, such as "chat@1". None: you did not select it yet. */
export type Following = {
  readonly project: string;
  readonly preset?: string | undefined;
  /** A message starts a thread there. If not, its work starts with a record. */
  readonly starts: boolean;
  /** How many times it moved to another preset. A thread from before the last time ended. */
  readonly epoch: number;
};

export const following = data<readonly Following[]>({ label: "page.following", initial: [] });

/** What each screen shows. None: the server did not say it yet. */
export const screens = data<Shown | null>({ label: "page.screens", initial: null });

/** This server can take tasks from the issues of your repositories. */
export const issues = data<boolean>({ label: "page.issues", initial: false });
/** And from Slack. */
export const chats = data<boolean>({ label: "page.chats", initial: false });

/** What is wrong with Turnyard itself. */
export const alarms = data<readonly Alarm[]>({ label: "page.alarms", initial: [] });

/** The records: each one that is not done, and the newest ones that are. */
export const records = data<readonly Head[]>({ label: "page.records", initial: [] });
/** What you can create. */
export const makes = data<readonly Make[]>({ label: "page.makes", initial: [] });

/** What you paused: "" for all new work, or a machine or an account. */
export const paused = data<readonly string[]>({ label: "page.paused", initial: [] });

export const board = remoteData({
  rows,
  threads,
  lines,
  grows,
  starts,
  presets,
  following,
  screens,
  issues,
  chats,
  alarms,
  records,
  makes,
  paused,
});

const pauses = z.boolean();

/** The machines and the accounts. */
const yardView = z.object({
  /** All new work is paused. */
  paused: pauses,
  hosts: z.array(
    z.object({
      name: z.string(),
      off: z.boolean(),
      /** Its Turnyard is too old for the server. */
      old: z.boolean(),
      paused: pauses,
      most: z.number(),
      has: z.array(z.object({ id: z.string(), title: z.string() })),
      looked: z.optional(z.number()),
      facts: z.array(factShape),
    }),
  ),
  accounts: z.array(z.object({ name: z.string(), paused: pauses })),
});

export type YardView = z.infer<typeof yardView>;

const refused = z.object({
  kind: z.literal("no"),
  why: z.string(),
  /** There is a key in the words. With `anyway`, they go. */
  isKey: z.optional(z.literal(true)),
});

const said = z.discriminatedUnion("kind", [z.object({ kind: z.literal("done") }), refused]);

export type Said = z.infer<typeof said>;

/** The task that a part makes. So each part makes one. */
export const pickId = z.pipe(
  z.object({ line: z.number(), at: z.number() }),
  z.transform(({ line, at }) => `part ${line}.${at}`),
);

const secretsView = z.object({ secrets: z.array(listedShape), projects: z.array(z.string()) });

export type SecretsView = z.infer<typeof secretsView>;

/** Send these words, also with a key in them. */
const anyway = z.optional(z.boolean());

export const api = rpc({
  /** A task. The same id twice is one task, so a page can send it again. */
  "thread.send": {
    input: z.object({
      thread: z.string().check(z.minLength(1)),
      id: z.string().check(z.minLength(1)),
      text: z.string().check(z.trim(), z.minLength(1)),
      how: z.enum(["next", "now"]),
      /** It starts at this time. */
      notBefore: z.optional(z.number()),
      files: z.optional(copiesShape),
      project: z.optional(z.string()),
      agent: z.optional(z.string()),
      check: z.optional(proofShape),
      anyway,
    }),
    output: said,
  },
  /** An answer, stop, go on, or a change of the tasks that wait. */
  "thread.tell": {
    input: z.object({ thread: z.string(), tap: tapShape, anyway }),
    output: said,
  },
  /** The thread goes, with its words, files and saves. */
  "thread.remove": { input: z.object({ thread: z.string() }), output: said },
  /** What you picked or wrote in a part that an agent drew. It is the next task, once. */
  "thread.pick": {
    input: z.object({
      thread: z.string(),
      /** The line with the words, and the number of the part in them. */
      line: z.number(),
      at: z.number(),
      values: z.array(z.string()),
      anyway,
    }),
    output: said,
  },
  /** The machines and the accounts. `look`: each machine looks at itself first. */
  "yard.see": { input: z.object({ look: z.boolean() }), output: yardView },
  /** You pause new work, or it goes on. */
  "yard.turn": { input: z.extend(pausedShape, { on: z.boolean() }), output: yardView },
  /** The text of a preset. None: it is not there. */
  "preset.show": {
    input: z.object({ name: z.string() }),
    output: z.nullable(z.object({ preset: z.string(), version: z.number(), text: z.string() })),
  },
  /** Its text is the next version. */
  "preset.save": { input: z.object({ text: z.string() }), output: said },
  /** What a project follows from now on. That happens once. */
  "preset.select": {
    input: z.object({ project: z.string(), preset: z.string() }),
    output: said,
  },
  /** What a migration of a project to this preset does. */
  "preset.plan": {
    input: z.object({ project: z.string(), preset: z.string(), moves: z.optional(movesShape) }),
    output: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("plan"), plan: planShape }),
      z.object({ kind: z.literal("no"), why: z.string() }),
    ]),
  },
  /** Does it. `from` and `preset` are those of the plan. */
  "preset.migrate": {
    input: z.object({
      project: z.string(),
      preset: z.string(),
      from: z.string(),
      moves: z.optional(movesShape),
    }),
    output: said,
  },
  /** What agents of a project kept, and what you wrote for them. */
  "project.show": { input: z.object({ project: z.string() }), output: projectView },
  /** You write it new. Each thread that starts after it gets it. */
  "project.instruct": {
    input: z.object({ project: z.string(), text: z.string() }),
    output: said,
  },
  /** The words of a memory go, for good. */
  "project.forget": { input: z.object({ project: z.string(), id: z.int() }), output: said },
  /** One record with all its lines. None: it is not there. */
  "record.show": {
    input: z.object({ project: z.string(), key: z.string() }),
    output: z.nullable(recordShape),
  },
  /** You create one, change its state, or write a line. The same id twice is one line. */
  "record.write": {
    input: z.object({ project: z.string(), write: writeShape, anyway }),
    output: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("done"), key: z.string() }),
      refused,
    ]),
  },
  /** All screens as one text. */
  "screens.file": {
    input: z.object({}),
    output: z.object({ ...z.omit(shownShape, { screens: true }).shape, text: z.string() }),
  },
  /** Your text is the next version. `version`: the one that you read. */
  "screens.save": { input: z.object({ text: z.string(), version: z.int() }), output: said },
  /** The last change goes, or all of them: then you have our own screens. */
  "screens.back": {
    input: z.object({ to: z.enum(["last", "first"]), version: z.int() }),
    output: said,
  },
  /** Your secrets, without their texts, and the projects that can have one. */
  "secret.list": {
    input: z.object({}),
    output: secretsView,
  },
  /** A new one, or a change. With no text, it keeps the one that it has. */
  "secret.save": {
    input: z.object({
      name: z.string(),
      text: z.optional(z.string()),
      hosts: z.array(z.string()),
      projects: z.array(z.string()),
    }),
    output: said,
  },
  "secret.remove": { input: z.object({ name: z.string() }), output: said },
  /** Each yes for it is over. */
  "secret.close": { input: z.object({ name: z.string() }), output: said },
  /** You are on this page, so your phone need not ring. `gone`: you put it away. */
  "phone.here": {
    input: z.object({ page: z.string(), thread: z.optional(z.string()), gone: z.boolean() }),
    output: said,
  },
  /** The name that this server has for the maker of the phone. */
  "phone.key": { input: z.object({}), output: z.string() },
  /** This phone wants messages. */
  "phone.want": { input: mailboxShape, output: said },
  "phone.hush": { input: z.object({ endpoint: z.string() }), output: said },
});
