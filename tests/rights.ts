import type { Scope } from "@tinkered/core";

import { guestsShape } from "@/host/guests";
import { presets } from "@/presets";
import type { Rights } from "@/presets/shapes";
import { screens } from "@/screens";

// Presets for the tests: what an agent may do there.

const one = (more: string) => `name: team
start: agent
maxTries: 5
${more}`;

const all = "[ask, list, read, take, later, push]";

/** An agent can give work to others like itself, and nobody asks you. */
export const FREE = one(`maxDepth: 3
roles:
  agent:
    agent: script
    files: write
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: ${all}
    delegate:
      agent:
        threads: [new, any]
        delivery: [queued, immediate]
        approval: none
        maxParallel: 8
        maxTotal: 40
        timeout: none
    instructions: ""
`);

/** It works alone. */
export const ALONE = one(`roles:
  agent:
    agent: script
    files: write
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: ${all}
    instructions: ""
`);

/** Its session is full soon, and then its task goes on in a fresh one. It can keep notes for that. */
export const LONG = FREE.replace("maxContext: none", "maxContext: 5000")
  .replace("limit: 40000", "limit: 900")
  .replace(
    "roles:\n",
    "memory:\n  diary: { scope: thread, autoRecall: true, ttl: none, limit: 200 }\nroles:\n",
  )
  .replace('    instructions: ""', '    memory: { diary: write }\n    instructions: ""');

/** You say yes before it gives work to others. */
export const TEAM = FREE.replace("approval: none", "approval: required");

/** It can use each secret of its project, after your yes. */
export const KEEPER = FREE.replace(
  '    instructions: ""',
  '    secrets: { use: [any], approval: required, maxCalls: 50 }\n    instructions: ""',
);

/** It changes the screens. */
export const MASTER = one(`roles:
  agent:
    agent: script
    files: read
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: [ask]
    screens: { change: [any], approval: none }
    instructions: ""
`);

/** One writes, and one only reads. */
export const PAIR = one(`start: writer
maxDepth: 1
defaults:
  role:
    agent: script
    tools: ${all}
roles:
  writer:
    files: write
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    delegate:
      reader:
        threads: [new]
        delivery: [queued]
        approval: none
        maxParallel: 1
        maxTotal: 5
        timeout: none
    instructions: ""
  reader:
    files: read
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    instructions: ""
`)
  .replace("start: agent\n", "")
  .replace("maxTries: 5", "maxTries: 2");

/** Banks for all and for each role. The reviewer reads the lessons and writes none. */
export const CREW = `name: crew
start: builder
maxTries: 2
maxDepth: 1
memory:
  lessons: { scope: project, autoRecall: true, ttl: none, limit: 60 }
  tries: { scope: project, autoRecall: false, ttl: 24h, limit: 200 }
  notes: { scope: role, autoRecall: true, ttl: 7d, limit: 200 }
defaults:
  role:
    agent: script
    files: write
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: []
  delegate:
    {
      threads: [new],
      delivery: [queued],
      approval: none,
      maxParallel: 1,
      maxTotal: 2,
      timeout: none,
    }
roles:
  builder:
    memory: { lessons: write, tries: write, notes: write }
    delegate: { reviewer: {}, guest: {} }
    instructions: Build.
  reviewer:
    memory: { lessons: read, notes: write }
    instructions: Review.
  guest:
    instructions: Look.
`;

/** Another one: fewer banks, a smaller one, and the builder has another name. */
export const MAKERS = `name: makers
start: maker
maxTries: 2
memory:
  lessons: { scope: project, autoRecall: true, ttl: none, limit: 30 }
  notes: { scope: role, autoRecall: true, ttl: none, limit: 200 }
roles:
  maker:
    agent: script
    files: write
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: []
    memory: { lessons: write, notes: write }
    instructions: Make.
`;

/** People and agents work on topics. A name starts an agent, and an answered topic starts the reviewer. */
export const TOPICS = `name: team
maxTries: 2
maxTurns: 6
defaults:
  role:
    agent: script
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: ${all}
entities:
  topic:
    flow:
      open: -> open
      answer: open -> answered
      reopen: answered -> open
      close: open, answered -> closed
    final: [closed]
    wake:
      open: { builder: mention, reviewer: mention }
      answered: { reviewer: all }
    rights:
      builder: [read, comment, open, answer]
      reviewer: [read, comment, reopen, close]
    rules:
      open: { maxTotal: 2 }
roles:
  builder:
    files: write
    scope: record
    maxParallel: 1
    instructions: Build.
  reviewer:
    files: read
    scope: project
    instructions: Review.
`;

/** Each preset here has this name, and the projects of a test follow it. */
export const NAME = "team";

/** The projects that a test can have. */
const PROJECTS = ["home", "shop", "other", "bare"];

type Keep = {
  text?: string | undefined;
  agent?: string | undefined;
  /** Another preset that is there. "": the projects have none. */
  follows?: string | undefined;
};

type Kinds = Pick<ReturnType<typeof presets>, "save" | "select">;

const selectAll = async (scope: Scope.Handle, { select }: Kinds, preset: string) => {
  for (const project of PROJECTS) {
    await scope.run(select, { input: { project, preset, by: "you" } });
  }
};

/** What the projects of a test follow. No text: nobody saved a preset. */
export const keep = async (
  scope: Scope.Handle,
  kinds: Kinds,
  { text = TEAM, agent = "script", follows = NAME }: Keep = {},
) => {
  if (!text) return;

  const mine = text.replaceAll("agent: script", `agent: ${agent}`);
  const got = await scope.run(kinds.save, { input: { text: mine, by: "you" } });
  if (got.kind === "no") throw new Error(got.why.join("\n"));

  if (follows) await selectAll(scope, kinds, follows);
};

type Around = Pick<Parameters<typeof presets>[0], "book" | "live" | "record" | "list">;

type More = {
  agents?: string[];
  usual?: string;
  /** As in `turnyard.json`. */
  guests?: Record<string, unknown> | undefined;
  servers?: Record<string, unknown> | undefined;
};

/** The presets of a server with one project. */
export const makeKinds = (around: Around, more: More = {}) => {
  const { agents = [], usual = "script", guests = {}, servers = {} } = more;
  const known = ["claude", "codex", "loop", "script", "command", ...agents];
  return presets({
    ...around,
    yaml: Bun.YAML.parse,
    aliases: guestsShape.parse(guests).named,
    loops: guestsShape.parse(guests).loops,
    agents: [...known, ...Object.keys(guests)],
    servers: Object.keys(servers),
    projects: PROJECTS,
    usual,
  });
};

/** What a thread of the rules may do, with no store beside it. */
export const makeRights = (more: Partial<Rights> = {}): Rights => ({
  preset: NAME,
  version: 1,
  name: "agent",
  files: "write",
  tools: ["ask", "list", "read", "take", "later", "push"],
  maxTries: 5,
  maxDepth: 3,
  delegate: {
    agent: {
      threads: ["new", "any"],
      delivery: ["queued", "immediate"],
      approval: "none",
      maxParallel: 8,
      maxTotal: 40,
    },
  },
  ...more,
});

/** The screens, as the start file makes them. */
export const makeWalls = (into: Pick<Parameters<typeof screens>[0], "book" | "live" | "record">) =>
  screens({ ...into, yaml: Bun.YAML.parse, projects: PROJECTS });
