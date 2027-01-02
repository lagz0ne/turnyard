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
});

const roleShape = z.strictObject({
  /** A name of `turnyard.json`, or one of ours. */
  agent: z.string().check(z.minLength(1)),
  /** What its agent reads. */
  instructions: z.string(),
  /** read: a result with its own changes is not accepted. */
  files: z.enum(["read", "write"]),
  tools: z.array(z.string()),
  delegate: z.optional(z.record(z.string(), delegateShape)),
});

const nameShape = z.string().check(z.regex(/^[a-z][a-z0-9-]{0,39}$/));

/** All of it, after each role got its defaults. */
export const presetShape = z.strictObject({
  name: nameShape,
  /** The role of a thread that a person starts. */
  start: z.string(),
  /** Failed tries of a task, or of its check, before a person decides. */
  maxTries: many,
  /** How many threads deep work goes, from the words of a person. */
  maxDepth: z.optional(many),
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
      role: z.optional(z.partial(z.pick(roleShape, { agent: true, files: true, tools: true }))),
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
});

export type Pin = z.infer<typeof pinShape>;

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
});

export type Plan = z.infer<typeof planShape>;

/** What a thread keeps of its role: all rights and limits, and no long text. A saved version never
 * changes, so this is always the same. */
export const rightsShape = z.object({
  ...pinShape.shape,
  name: z.string(),
  files: roleShape.shape.files,
  tools: roleShape.shape.tools,
  maxTries: many,
  maxDepth: z.optional(many),
  delegate: z.optional(roleShape.shape.delegate),
});

export type Rights = z.infer<typeof rightsShape>;

/** A new thread gets this. */
export type Seat = {
  readonly role: Rights;
  readonly agent: string;
  /** None: the one that its agent takes by itself. */
  readonly model?: string | undefined;
};
