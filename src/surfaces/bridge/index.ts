import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { isAlone, serverName } from "@/stores/alone";
import { openBell } from "@/stores/bell";
import { bookSlot, limitsSlot, liveSlot } from "@/stores/slots";
import { ROWS } from "@/thread/hint";

import { api, type App, appSlot, wire } from "./hub";
import { pull, sendSlot, tellSlot } from "./inbox";
import { readKept } from "./kept";
import { readSlot, stateSlot, tellIssue } from "./outbox";

// Tasks from the issues of your repositories. You write "/turnyard" and your words in a comment, and
// the result comes back as a comment. We ask GitHub again and again: it calls nobody twice, so a call
// that we miss would be lost.

/** All projects, with their repositories. */
const projects = tag<Readonly<Record<string, { readonly repo?: string | undefined }>>>({
  label: "bridge.projects",
});

/** We ask GitHub for new comments after this, and after a fault we wait longer. */
const pace = tag<number>({ label: "bridge.pace", default: 15_000 });
const AGAIN = 60_000;

const GITHUB =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

/** The repositories at GitHub, each with its first project. */
const repos = resource({
  label: "bridge.repos",
  depends: { projects: projects.required },
  factory: ({ projects }) => {
    const all = new Map<string, string>();
    for (const [name, { repo = "" }] of Object.entries(projects)) {
      const [, place] = GITHUB.exec(repo) ?? [];
      if (place !== undefined && !all.has(place)) all.set(place, name);
    }
    return all;
  },
});

/** When each repository gets its next call. */
const turns = resource({ label: "bridge.turns", factory: () => new Map<string, number>() });

const pullAll = operation({
  label: "bridge.pullAll",
  input: z.object({ app: z.custom<App>() }),
  depends: { repos, turns, pull, pace },
  run: async ({ repos, turns, pull, pace }, { input: { app }, clock, log, signal }) => {
    for (const [repo, project] of repos) {
      if ((turns.get(repo) ?? 0) > clock.currentTimeMillis()) continue;

      const got = await pull.settle({ input: { project, repo, app }, signal });
      const fine = got.status === "success";
      if (!fine) log.warn("bridge: no comments from GitHub", { project });
      turns.set(repo, clock.currentTimeMillis() + (fine ? pace : AGAIN));
    }
  },
});

const tellIssues = operation({
  label: "bridge.tellIssues",
  depends: { readKept, turns, tellIssue },
  run: async ({ readKept, turns, tellIssue }, { clock, log, signal }) => {
    for (const [thread, issue] of Object.entries((await readKept.run()).issues)) {
      if ((turns.get(thread) ?? 0) > clock.currentTimeMillis()) continue;

      const got = await tellIssue.settle({ input: { thread, issue }, signal });
      if (got.status === "success") continue;
      log.warn("bridge: an issue did not get its comment", { thread });
      turns.set(thread, clock.currentTimeMillis() + AGAIN);
    }
  },
});

const round = operation({
  label: "bridge.round",
  depends: { app: appSlot.required, isAlone, pullAll, tellIssues },
  run: async ({ app: readApp, isAlone, pullAll, tellIssues }, { signal }) => {
    const app = await readApp.run();
    if (!app || !(await isAlone.run({ input: { work: "bridge" } }))) return;

    await pullAll.run({ input: { app }, signal });
    await tellIssues.run({ signal });
  },
});

export const bridge = capsule({
  label: "bridge",
  config: {
    book: bookSlot.required,
    projects: projects.required,
    app: appSlot.required,
    api: api.required,
    wire: wire.required,
    send: sendSlot.required,
    tell: tellSlot.required,
    state: stateSlot.required,
    read: readSlot.required,
    live: liveSlot.required,
    limits: limitsSlot.required,
    /** The name of this server: only one of them talks with GitHub. */
    server: serverName.required,
    pace,
  },
  hooks: {
    async start({ next, run, settle, closing, log, defer, config }) {
      await next();
      const works = { role: "worker", explain: "Talks with GitHub" } as const;
      const rings = { role: "worker", explain: "Wakes a loop" } as const;

      const talking = async () => {
        const bell = await run(openBell, { input: { topic: ROWS } }, rings);
        while (!closing.aborted) {
          const got = await settle(round, { signal: closing }, works);
          if (got.status !== "success" && !closing.aborted) log.warn("bridge: a round broke");
          await bell.wait(config.pace, closing);
        }
        bell.end();
      };
      const loop = talking();
      defer(async () => {
        await loop;
      });
    },
  },
});
