import { z } from "zod/mini";

// The screens of Turnyard: each one is a list of whole blocks with their settings. The page and the terminal
// draw them. A role with the right for it can change them. What needs your yes is no block, so no screen can
// move it or hide it.

export const STATES = ["needs you", "new", "runs", "waits", "stopped", "rests"] as const;

const stateShape = z.enum(STATES);

/** All projects, in a block. */
export const ALL = "all";

/** Our pages, that a block can link to. All other names are screens. */
export const PAGES = ["machines", "presets", "issues", "slack"] as const;

/** Each block, and the settings that it needs. None has a default: what the file says is what you see. */
export const settings = {
  /** Where you write a new task. A wide window shows "bottom" of the first screen in its middle. */
  "new-task": z.strictObject({ place: z.enum(["top", "bottom"]) }),
  threads: z.strictObject({
    /** A name, or "all". */
    project: z.string(),
    states: z.array(stateShape).check(z.minLength(1)),
    group: z.enum(["state", "project", "agent"]),
    /** The groups that are closed until you open them, by their names. */
    fold: z.array(z.string()),
    /** 1: the title. 2: also the question, or the name and the agent. */
    lines: z.union([z.literal(1), z.literal(2)], { error: "it is 1 or 2" }),
  }),
  /** How many threads are in each of these states. */
  counts: z.strictObject({
    project: z.string(),
    states: z.array(stateShape).check(z.minLength(1)),
  }),
  /** A tap starts this task in a new thread. You see the whole task under the name. */
  button: z.strictObject({
    name: z.string().check(z.trim(), z.minLength(1), z.maxLength(40)),
    project: z.string(),
    task: z.string().check(z.trim(), z.minLength(1), z.maxLength(300)),
  }),
  text: z.strictObject({ text: z.string().check(z.trim(), z.minLength(1), z.maxLength(1000)) }),
  links: z.strictObject({ to: z.array(z.string()).check(z.minLength(1)) }),
  machines: z.strictObject({}),
  accounts: z.strictObject({}),
} as const;

export const kindShape = z.keyof(z.object(settings));

export type Kind = z.infer<typeof kindShape>;

const kinds = {
  newTask: z.extend(settings["new-task"], { kind: z.literal("new-task") }),
  threads: z.extend(settings.threads, { kind: z.literal("threads") }),
  counts: z.extend(settings.counts, { kind: z.literal("counts") }),
  button: z.extend(settings.button, { kind: z.literal("button") }),
  text: z.extend(settings.text, { kind: z.literal("text") }),
  links: z.extend(settings.links, { kind: z.literal("links") }),
  machines: z.extend(settings.machines, { kind: z.literal("machines") }),
  accounts: z.extend(settings.accounts, { kind: z.literal("accounts") }),
} as const;

export const blockShape = z.discriminatedUnion("kind", [
  kinds.newTask,
  kinds.threads,
  kinds.counts,
  kinds.button,
  kinds.text,
  kinds.links,
  kinds.machines,
  kinds.accounts,
]);

export type Block = z.infer<typeof blockShape>;

/** All screens, by their names. */
export const screensShape = z.record(z.string(), z.array(blockShape));

export type Screens = z.infer<typeof screensShape>;

/** The screen that you see first. It is always there. */
export const HOME = "home";

/** How it looks when nobody changed it. */
export const FIRST: Screens = {
  [HOME]: [
    { kind: "links", to: ["machines", "presets"] },
    { kind: "threads", project: ALL, states: [...STATES], group: "state", fold: [], lines: 2 },
    { kind: "links", to: ["issues", "slack"] },
    { kind: "new-task", place: "bottom" },
  ],
};

/** What counts now. Version 0 is ours. */
export const shownShape = z.object({
  version: z.int(),
  screens: screensShape,
  /** Who made this version: a person, or an agent and its thread. */
  by: z.string(),
});

export type Shown = z.infer<typeof shownShape>;

/** What an agent wants of the screens. */
export const wishShape = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("read") }),
  z.object({
    kind: z.literal("change"),
    screen: z.string(),
    /** As in the file. None: the screen goes away. */
    blocks: z.array(z.unknown()),
    /** The version that it read. */
    version: z.int(),
  }),
]);

export type Wish = z.infer<typeof wishShape>;

/** What a wish gave: words, or a call that must be made. */
export const wishedShape = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string(), good: z.boolean() }),
  z.object({
    kind: z.literal("call"),
    call: z.object({ name: z.string(), input: z.string(), note: z.string(), data: z.string() }),
  }),
]);

export type Wished = z.infer<typeof wishedShape>;

/** The name of the call that changes a screen. Its input is the name of the screen. */
export const CHANGE = "change screen";
