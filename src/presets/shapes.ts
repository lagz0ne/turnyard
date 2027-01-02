import { z } from "zod/mini";

// A preset says how a team of agents works together: the roles, and what each one may do. Two laws: what
// it does not state is not permitted, and each limit is a number in it. We add no right and no number.

const many = z.int().check(z.minimum(1));

/** Our own tools that a role can have. All other names are servers of `turnyard.json`. */
export const OWN = ["ask", "list", "read", "take", "later", "push"] as const;

export const deliveryShape = z.enum(["queued", "immediate"]);

export type Delivery = z.infer<typeof deliveryShape>;

/** What one role may give to another one. */
export const delegateShape = z.strictObject({
  /** new: it starts one. own: one that it started. giver: who gave it its task. any: each one of that
   * role in the project. */
  threads: z.array(z.enum(["new", "own", "giver", "any"])).check(z.minLength(1)),
  delivery: z.array(deliveryShape).check(z.minLength(1)),
  /** Of a person, for each request. */
  approval: z.enum(["required", "none"]),
  /** Tasks that are open at the same time. */
  maxParallel: many,
  /** Messages in total, for each message of a person. */
  maxTotal: many,
  /** How long each task can be at work, such as "10m" or "2h". A version from before this has none. */
  timeout: z.optional(
    z
      .string()
      .check(z.regex(/^(none|[1-9]\d*[mhd])$/, 'it is "none", or a time such as "10m" or "2h"')),
  ),
});

/** One bank of memories, for the agents of a project. */
export const bankShape = z.strictObject({
  /** Who shares it: all roles of the project, the threads of one role, or nobody but one thread. */
  scope: z.enum(["project", "role", "thread"], { error: 'it is "project", "role" or "thread"' }),
  /** true: an agent gets it at its start. false: only with the tool `recall`. */
  autoRecall: z.boolean(),
  /** How long a memory counts, such as "24h" or "7d". */
  ttl: z
    .string()
    .check(z.regex(/^(none|[1-9]\d*[hd])$/, 'it is "none", or a time such as "24h" or "7d"')),
  /** So many characters that count at the same time. With the scope "role", for each role, and with
   * "thread", for each thread. */
  limit: many,
});

export type Bank = z.infer<typeof bankShape>;

/** Which of our screens a role may change, and if a person must say yes to each change. */
export const screensRight = z.strictObject({
  /** Names of screens. "any": each one, and new ones. */
  change: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
  approval: z.enum(["required", "none"]),
});

/** Which secrets of its project a role may use. It never sees one: see `src/secrets`. */
export const secretsRight = z.strictObject({
  /** Their names. "any": each one that you gave to the project. */
  use: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
  /** Of a person, once for each thread and secret. */
  approval: z.enum(["required", "none"]),
  /** Requests to the addresses of secrets, for each start of the agent. */
  maxCalls: many,
});

/** What a fresh session of a full thread gets to read. */
export const handoffRight = z.strictObject({
  /** So many characters of what the thread kept. */
  limit: many,
  /** One task goes on in so many fresh sessions, before a person decides. A message of a person starts the
   * count again. */
  maxTotal: many,
});

/** As the names in a file, such as "inReview". */
const wordShape = z
  .string()
  .check(
    z.regex(
      /^[a-z][a-zA-Z0-9-]{0,39}$/,
      "a name starts with a small letter, and has only letters, numbers and -",
    ),
  );

/** From which states to which one, such as "next, back -> building". With no state before it, the arrow
 * makes the record. */
const arrowShape = z
  .string()
  .check(
    z.regex(
      /^\s*([a-z][a-zA-Z0-9-]*(\s*,\s*[a-z][a-zA-Z0-9-]*)*\s+)?->\s*[a-z][a-zA-Z0-9-]*\s*$/,
      'it needs one arrow, such as "next -> building", or "-> next" for a new record',
    ),
  );

const entityShape = z.strictObject({
  /** Each transition, with its arrow. */
  flow: z.record(wordShape, arrowShape),
  /** The states where a record is done. */
  final: z.array(z.string()).check(z.minLength(1)),
  /** For each state, the roles that start there. all: each line starts them. mention: a line that names
   * them, as in "@reviewer". */
  wake: z.optional(z.record(z.string(), z.record(z.string(), z.enum(["all", "mention"])))),
  /** For each role, its transitions, and "read" and "comment". A transition that no role has is for a person
   * only. */
  rights: z.record(z.string(), z.array(z.string()).check(z.minLength(1))),
  rules: z.optional(
    z.record(
      z.string(),
      z.strictObject({
        /** So many records agents may create with it, for each message of a person. */
        maxTotal: z.optional(many),
      }),
    ),
  ),
});

export type Entity = z.infer<typeof entityShape>;

const roleShape = z.strictObject({
  /** A name of `turnyard.json`, or one of ours. */
  agent: z.string().check(z.minLength(1)),
  /** What its agent reads. */
  instructions: z.string(),
  /** read: a result with its own changes is not accepted. */
  files: z.enum(["read", "write"]),
  /** What the check of a task must show before the work. fails: if it passes, nobody works on the task. any:
   * it only tells. A version from before this says "fails". */
  checkBefore: z.optional(z.enum(["fails", "any"])),
  /** The skills of the repository that it is told about. "any": each one. A version from before this says
   * "any". */
  skills: z.optional(z.array(z.string().check(z.minLength(1)))),
  /** So many tokens in its session, and then its thread goes on in a fresh one, with a note. none: the
   * program of its agent decides by itself. A version from before this says "none". */
  maxContext: z.optional(
    z.union([z.literal("none"), many], { error: 'it is a number of tokens, or "none"' }),
  ),
  /** That note. A version from before this has none. */
  handoff: z.optional(handoffRight),
  tools: z.array(z.string()),
  delegate: z.optional(z.record(z.string(), delegateShape)),
  /** What it may do with each bank. Who can write can read it too. */
  memory: z.optional(z.record(z.string(), z.enum(["read", "write"]))),
  screens: z.optional(screensRight),
  secrets: z.optional(secretsRight),
  /** When a record starts it. record: each one has a thread of its own. project: one thread for all. */
  scope: z.optional(z.enum(["record", "project"])),
  /** So many records at the same time, when each one has a thread of its own. */
  maxParallel: z.optional(many),
});

const nameShape = z.string().check(z.regex(/^[a-z][a-z0-9-]{0,39}$/));

/** All of it, after each role got its defaults. */
export const presetShape = z.strictObject({
  name: nameShape,
  /** The role of a thread that a person starts. None: its work starts with records. */
  start: z.optional(z.string()),
  /** Failed tries of a task, or of its check, before a person decides. */
  maxTries: many,
  /** How many threads deep work goes, from the words of a person. */
  maxDepth: z.optional(many),
  /** What agents can keep for later ones, by the name of the bank. */
  memory: z.optional(z.record(wordShape, bankShape)),
  /** So many turns of agents on one record, before a person writes there again. */
  maxTurns: z.optional(many),
  /** What people and agents work on together, by its name: each one is a record with a state. */
  entities: z.optional(z.record(nameShape, entityShape)),
  roles: z.record(nameShape, roleShape),
});

export type Preset = z.infer<typeof presetShape>;

const openRole = z.looseObject({
  delegate: z.optional(z.record(z.string(), z.looseObject({}))),
});

/** As a person writes it: values that repeat stand once, in `defaults`. */
export const writtenShape = z.looseObject({
  defaults: z.optional(
    z.strictObject({
      role: z.optional(
        z.partial(
          z.pick(roleShape, {
            agent: true,
            files: true,
            checkBefore: true,
            skills: true,
            maxContext: true,
            handoff: true,
            tools: true,
          }),
        ),
      ),
      delegate: z.optional(z.partial(delegateShape)),
    }),
  ),
  roles: z.record(z.string(), openRole),
});

export type Written = z.infer<typeof writtenShape>;

/** One version of a preset, as in `mission@3`. */
export const pinShape = z.object({
  preset: z.string(),
  version: z.int(),
  /** How many times the project moved to another preset before. So a thread knows if it ended. */
  epoch: z.optional(z.int()),
  /** The version of what a person wrote for each agent of the project. */
  instructions: z.optional(z.int()),
});

export type Pin = z.infer<typeof pinShape>;

/** Where memories went when their project moved: from a place of the old preset to one of the new one. A
 * place is a bank, such as "decided", or the one of a role, as in "lessons/doer". */
export const movesShape = z.record(z.string(), z.string());

export type Moves = z.infer<typeof movesShape>;

/** Nobody reads the memories there, and nobody deletes them. */
export const ARCHIVE = "archive";

/** What a project follows now. */
export const followShape = z.extend(pinShape, {
  /** For each migration, by the epoch before it. */
  moves: z.optional(z.record(z.string(), movesShape)),
});

export type Follow = z.infer<typeof followShape>;

/** What an agent wants of the memory of its project. */
export const recallShape = z.discriminatedUnion("kind", [
  /** What it gets at its start. */
  z.object({ kind: z.literal("start") }),
  z.object({ kind: z.literal("recall"), words: z.string() }),
  z.object({
    kind: z.literal("remember"),
    /** The same key is the same memory: a call can come twice. */
    key: z.string(),
    bank: z.string(),
    text: z.string(),
    supersedes: z.array(z.int()),
  }),
]);

export type Recall = z.infer<typeof recallShape>;

export const recalledShape = z.object({ text: z.string(), good: z.boolean() });

export type Recalled = z.infer<typeof recalledShape>;

/** One memory, as a person sees it. */
export const memoryShown = z.object({
  id: z.int(),
  /** Its bank, or the bank and the role. */
  place: z.string(),
  text: z.string(),
  at: z.number(),
  /** The thread and the line that it comes from. */
  thread: z.string(),
  line: z.int(),
  state: z.enum(["active", "expired", "superseded", "archived", "forgotten"]),
});

export type MemoryShown = z.infer<typeof memoryShown>;

/** What a migration of a project does, before it does it. */
export const planShape = z.object({
  project: z.string(),
  /** Such as "chat@1". */
  from: z.string(),
  to: z.string(),
  /** So many threads end. */
  ends: z.number(),
  /** These stop it. Each one must be over first. */
  open: z.array(z.object({ id: z.string(), title: z.string(), state: z.string() })),
  /** These too: records that are in no final state, such as "topic/3". */
  records: z.array(z.object({ key: z.string(), title: z.string(), state: z.string() })),
  /** Where the memories go. With no `to`, you must name a place for them first. */
  memory: z.array(z.object({ from: z.string(), count: z.number(), to: z.optional(z.string()) })),
  /** The places of the new preset. */
  places: z.array(z.string()),
  /** These stay, and name a role that is gone: they can be wrong now. */
  look: z.array(memoryShown),
});

export type Plan = z.infer<typeof planShape>;

/** The arrows of an entity, ready to use. No `from`: it makes the record. */
export const flowShape = z.record(
  z.string(),
  z.object({ from: z.array(z.string()), to: z.string() }),
);

export type Flow = z.infer<typeof flowShape>;

/** All rules for the records of a project, from the version that it follows. */
export type Model = {
  /** Such as "cookout@2". */
  readonly preset: string;
  readonly epoch: number;
  readonly maxTurns: number;
  readonly entities: Readonly<
    Record<
      string,
      {
        readonly flow: Flow;
        readonly final: readonly string[];
        readonly wake: NonNullable<Entity["wake"]>;
        readonly rights: Entity["rights"];
        readonly maxTotal: Readonly<Record<string, number>>;
      }
    >
  >;
  /** For each role with a thread for each record: so many at the same time. */
  readonly maxParallel: Readonly<Record<string, number>>;
};

/** What a role may do with the records of one entity. */
export const entityRight = z.object({
  flow: flowShape,
  final: z.array(z.string()),
  may: z.array(z.string()),
  /** For each transition that creates. */
  maxTotal: z.record(z.string(), many),
});

export type EntityRight = z.infer<typeof entityRight>;

/** What a thread keeps of its role: all rights and limits, and no long text. A saved version never
 * changes, so this is always the same. */
export const rightsShape = z.object({
  ...pinShape.shape,
  name: z.string(),
  files: roleShape.shape.files,
  checkBefore: roleShape.shape.checkBefore,
  skills: roleShape.shape.skills,
  maxContext: roleShape.shape.maxContext,
  handoff: roleShape.shape.handoff,
  tools: roleShape.shape.tools,
  maxTries: many,
  maxDepth: z.optional(many),
  delegate: z.optional(roleShape.shape.delegate),
  /** The banks that it may use. */
  memory: z.optional(z.record(z.string(), z.extend(bankShape, { may: z.enum(["read", "write"]) }))),
  screens: z.optional(screensRight),
  secrets: z.optional(secretsRight),
  /** The records that it may see, by the name of their entity. */
  entities: z.optional(z.record(z.string(), entityRight)),
  /** What each role of its preset may do, so that it gives work to one that can do it. */
  team: z.optional(
    z.record(
      z.string(),
      z.object({
        files: roleShape.shape.files,
        push: z.boolean(),
        checkBefore: z.optional(roleShape.shape.checkBefore),
      }),
    ),
  ),
});

export type Rights = z.infer<typeof rightsShape>;

/** A new thread gets this. */
export type Seat = {
  readonly role: Rights;
  readonly agent: string;
  /** None: the one that its agent takes by itself. */
  readonly model?: string | undefined;
};
