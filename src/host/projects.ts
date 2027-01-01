import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { serversShape } from "@/mediator/shapes";
import { HERE } from "@/thread/numbers";
import type { Rule } from "@/thread/shapes";

import { guestsShape } from "./guests";
import { accountShape } from "./models";

// What you decide for each project. A project that is not in the list gets no agent: so the work of
// one never uses the account of another.

const fields = z.strictObject({
  /** The Git repository of its threads: an address or a path. None: each folder starts empty. */
  repo: z.optional(z.string()),
  /** The machines that may work on it: `here` is the one of the server. */
  machines: z._default(z.array(z.string()).check(z.minLength(1)), [HERE]),
  /** The accounts that can pay for its model calls. A run uses the first one that works in its
   * agent, and never one that is not here. See `turnyard login`. */
  accounts: z.array(z.string()).check(z.minLength(1)),
  /** Who pays when an account ended, or when its plan is full. Each one is in the list too. */
  backup: z.optional(
    z.strictObject({ ended: z.optional(z.string()), full: z.optional(z.string()) }),
  ),
  /** The addresses that a container can reach, over HTTPS. Another port needs its number. */
  hosts: z._default(z.array(z.string()), ["registry.npmjs.org"]),
  /** What happens when an agent runs `git push`. */
  push: z._default(z.enum(["ask", "yes", "no"]), "ask"),
  /** What happens when an agent wants to give work to new threads. */
  children: z._default(z.enum(["ask", "yes", "no"]), "ask"),
  /** What each new thread starts with. The host runs it once, and all threads share the result. It
   * runs again when one of these files is another one in the newest commit. */
  base: z.optional(z.strictObject({ run: z.string(), files: z.array(z.string()) })),
  /** What the agent finds in its container. */
  image: z._default(z.string(), "turnyard"),
});

export const projectShape = fields.check(
  z.refine(
    ({ accounts, backup = {} }) =>
      Object.values(backup).every((name) => name === undefined || accounts.includes(name)),
    { error: "A backup must be one of the accounts of its project.", path: ["backup"] },
  ),
);

export type Project = z.infer<typeof projectShape>;

/** The file `turnyard.json`. */
export const settingsShape = z.strictObject({
  projects: z._default(z.record(z.string(), projectShape), {}),
  /** The limits of an account on this machine, or at the gate that has its key. */
  accounts: z._default(z.record(z.string(), accountShape), {}),
  /** The agents that you bring to this machine. */
  agents: z._default(guestsShape, {}),
  /** The MCP servers of other people. Only the server reads this. */
  servers: z._default(serversShape, {}),
  /** The addresses that hear about threads, such as "https://ci.example.com". */
  webhooks: z._default(
    z.array(
      z.string().check(
        z.refine((text) => URL.canParse(text) && new URL(text).origin === text, {
          error: 'It needs the start of an address, such as "https://ci.example.com".',
        }),
      ),
    ),
    [],
  ),
});

export type Projects = Readonly<Record<string, Project>>;

const given = tag<Projects>({ label: "projects.all" });

/** The projects as this machine knows them now. */
const now = resource({
  label: "projects.now",
  depends: { given: given.required },
  factory: ({ given }) => ({ all: given }),
});

/** The server of this machine has other settings now. */
const learn = operation({
  label: "projects.learn",
  input: z.object({ all: z.custom<Projects>() }),
  depends: { now },
  run: ({ now }, { input: { all } }) => {
    now.all = all;
  },
});

const find = operation({
  label: "projects.find",
  input: z.object({ name: z.string() }),
  depends: { now },
  run: ({ now: { all } }, { input: { name } }): Project => {
    const project = Object.hasOwn(all, name) ? all[name] : undefined;
    if (!project) throw new Error(`There is no project "${name}" in turnyard.json.`);
    return project;
  },
});

/** A push of a real agent, and the one of the script. */
const pushes = ["git push", "push"];

/** The rule of a project for a call to the outside. */
const rule = operation({
  label: "projects.rule",
  input: z.object({ project: z.string(), call: z.string() }),
  depends: { now },
  run: ({ now: { all } }, { input: { project, call } }): Rule => {
    const own = Object.hasOwn(all, project) ? all[project] : undefined;
    if (!own) return "ask";
    if (call === "send") return own.children;
    return pushes.includes(call) ? own.push : "ask";
  },
});

/** What all projects need on a machine, each one once. */
const needs = operation({
  label: "projects.needs",
  depends: { now },
  run: ({ now: { all } }) => {
    const each = Object.values(all);
    return {
      images: [...new Set(each.map((one) => one.image))],
      accounts: [...new Set(each.flatMap((one) => one.accounts))],
    };
  },
});

/** The machines of a project. One that is not in the list is only here, and its run says so. */
const allowed = operation({
  label: "projects.allowed",
  input: z.object({ project: z.string() }),
  depends: { now },
  run: ({ now: { all } }, { input: { project } }): readonly string[] => {
    const own = Object.hasOwn(all, project) ? all[project] : undefined;
    return own?.machines ?? [HERE];
  },
});

/** The projects of one machine. None: all that are known here. */
const list = operation({
  label: "projects.list",
  input: z.object({ machine: z.optional(z.string()) }),
  depends: { now },
  run: ({ now: { all } }, { input: { machine } }): Projects =>
    Object.fromEntries(
      Object.entries(all).filter(
        ([, { machines }]) => machine === undefined || machines.includes(machine),
      ),
    ),
});

export const projects = capsule({
  label: "projects",
  config: { all: given.required },
  exports: { find, rule, needs, allowed, list, learn },
});
