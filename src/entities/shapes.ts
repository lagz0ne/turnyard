import { z } from "zod/mini";

// A record is one thing that people and agents work on together, such as a topic: it has a state, and
// lines that nobody changes any more. Its entity, in the preset, says which states there are.

/** Who wrote a line. */
export const byShape = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person"), name: z.string() }),
  z.object({ kind: z.literal("agent"), role: z.string(), thread: z.string() }),
  /** We say what came of the work of an agent. */
  z.object({ kind: z.literal("turnyard") }),
]);

export type By = z.infer<typeof byShape>;

export const entryShape = z.object({
  n: z.int(),
  at: z.number(),
  by: byShape,
  /** It changed the state with this transition. With no `from`, it made the record. */
  transition: z.optional(z.string()),
  from: z.optional(z.string()),
  to: z.optional(z.string()),
  text: z.string(),
});

export type Entry = z.infer<typeof entryShape>;

/** A role works on a record. */
const workShape = z.object({
  /** The task in its thread. */
  task: z.string(),
  /** It gets the lines after this one, and this one is the last of them. */
  after: z.int(),
  line: z.int(),
  /** Why it starts: this line names it, or each line does. */
  named: z.boolean(),
  /** The thread that has the task. None: nobody sent it yet. */
  thread: z.optional(z.string()),
  /** It wrote on the record. */
  wrote: z.optional(z.boolean()),
});

export type Work = z.infer<typeof workShape>;

export const itemShape = z.object({
  /** Such as "topic/3". */
  key: z.string(),
  entity: z.string(),
  title: z.string(),
  state: z.string(),
  isFinal: z.boolean(),
  /** How many times its project had moved to another preset. */
  epoch: z.int(),
  by: byShape,
  at: z.number(),
  /** The number and the time of its last line. */
  last: z.int(),
  changed: z.number(),
  /** The newest message of a person that it comes from, by its time. */
  asked: z.number(),
  /** So many turns of agents since a person wrote here. */
  turns: z.int(),
  /** By the name of the role. */
  works: z.record(z.string(), workShape),
  /** The roles that must start, and do not work on it yet: since this line, and its time. */
  due: z.record(
    z.string(),
    z.object({
      line: z.int(),
      at: z.number(),
      named: z.boolean(),
      /** The tasks of the agents whose lines start it. It waits for their end: their files are saved then. */
      givers: z.array(z.string()),
    }),
  ),
  /** The last line that each role got. */
  seen: z.record(z.string(), z.int()),
  /** How the last turn of an agent ended. A line of a person takes it away. */
  left: z.optional(z.enum(["done", "failed"])),
});

export type Item = z.infer<typeof itemShape>;

/** All records of a project. One write changes it, so two changes at the same time cannot both count. */
export const boardShape = z.object({
  /** The last number of each entity. */
  numbers: z.record(z.string(), z.int()),
  items: z.array(itemShape),
  /** How many records agents created, by the transition and the message of a person. */
  created: z.record(z.string(), z.int()),
  /** The last calls, because one can come twice. */
  calls: z.array(z.object({ id: z.string(), key: z.string() })),
  /** Lines that are not in the paper of their record yet. */
  fresh: z.array(z.object({ key: z.string(), entry: entryShape })),
});

export type Board = z.infer<typeof boardShape>;

/** So many characters in a title, and in a line. */
export const TITLE = 200;
export const TEXT = 20_000;

const title = z.string().check(z.trim(), z.minLength(1), z.maxLength(TITLE));
const words = z.string().check(z.maxLength(TEXT));
/** The same call twice is one line. */
const id = z.string().check(z.minLength(1));

export const createShape = z.object({
  kind: z.literal("create"),
  id,
  entity: z.string(),
  title,
  text: words,
  /** None: the only one that the writer may use. */
  transition: z.optional(z.string()),
});

export const transitionShape = z.object({
  kind: z.literal("transition"),
  id,
  record: z.string(),
  transition: z.string(),
  /** The state that the writer knows. If it is another one now, nothing moves. */
  saw: z.string(),
  text: words,
});

export const commentShape = z.object({
  kind: z.literal("comment"),
  id,
  record: z.string(),
  text: words.check(z.trim(), z.minLength(1)),
});

/** A change of a record. */
export const writeShape = z.discriminatedUnion("kind", [
  createShape,
  transitionShape,
  commentShape,
]);

export type Write = z.infer<typeof writeShape>;

/** What an agent can do with records. */
export const recordAskShape = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("list") }),
  z.object({ kind: z.literal("read"), record: z.string() }),
  createShape,
  transitionShape,
  commentShape,
]);

export type RecordAsk = z.infer<typeof recordAskShape>;

export const recordAnswerShape = z.object({ text: z.string(), good: z.boolean() });

export type RecordAnswer = z.infer<typeof recordAnswerShape>;

/** What a list shows of a record. */
export const headShape = z.object({
  project: z.string(),
  key: z.string(),
  entity: z.string(),
  title: z.string(),
  state: z.string(),
  isFinal: z.boolean(),
  /** Its project moved to another preset. It stays as it is. */
  isOld: z.boolean(),
  last: z.int(),
  changed: z.number(),
  /** The threads that work on it now. None as a name: the role starts soon. */
  works: z.array(z.object({ role: z.string(), thread: z.optional(z.string()) })),
  /** Roles that wait for a free place. */
  waits: z.array(z.string()),
  /** Why a person must look. */
  need: z.optional(z.string()),
});

export type Head = z.infer<typeof headShape>;

/** What a person can create in a project, and the roles that its first line can name. */
export const makeShape = z.object({
  project: z.string(),
  entity: z.string(),
  transition: z.string(),
  names: z.array(z.string()),
});

export type Make = z.infer<typeof makeShape>;

/** One record with all its lines, and what a person can do. */
export const shownShape = z.object({
  ...headShape.shape,
  entries: z.array(entryShape),
  /** The transitions from this state, and where each one leads. */
  ways: z.array(z.object({ name: z.string(), to: z.string() })),
  /** The roles that a line can name here. */
  names: z.array(z.string()),
});

export type Shown = z.infer<typeof shownShape>;
