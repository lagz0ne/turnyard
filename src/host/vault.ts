import { mkdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { objectsSlot } from "@/stores/slots";

import type { Project, Projects } from "./projects";

// The saves of all servers. Each save, and each commit of a push, is one file in the object store: a
// Git bundle with what the others there do not have. The Git store on this server is only a copy of
// it, for speed. A mark, `refs/vault/<commit>`, says that a commit is in both.

const home = tag<string>({ label: "vault.home" });

const gitSlot = tag<Operation.Handle<Promise<string>, { args: string[] }>>({ label: "vault.git" });

const storeSlot = tag<
  Operation.Handle<Promise<string>, { project: string; repo?: string | undefined }>
>({ label: "vault.store" });

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "vault.project" });

const projectsSlot = tag<Operation.Handle<Projects, { machine?: string | undefined }>>({
  label: "vault.projects",
});

/** The object store does not answer: try again after this time. */
const AGAIN = 60_000;

/** One file, for a short time. */
const withFile = operation({
  label: "vault.withFile",
  input: z.object({ use: z.custom<(file: string) => Promise<void>>() }),
  depends: { home: home.required },
  run: async ({ home }, { input: { use }, random }) => {
    const dir = join(home, "bundles");
    await mkdir(dir, { recursive: true, mode: 0o700 });

    const file = join(dir, random.uuid());
    try {
      await use(file);
    } finally {
      await rm(file, { force: true });
      await rm(`${file}.lock`, { force: true });
    }
  },
});

/** The store with the code of the repository. None: the project has no repository. */
const codeOf = operation({
  label: "vault.codeOf",
  input: z.object({ store: z.string() }),
  run: async (_, { input: { store } }) => {
    const file = join(store, "objects", "info", "alternates");
    const text = await readFile(file, "utf8").catch(() => "");
    return text ? dirname(text.trim()) : undefined;
  },
});

/** The commits under some names, each with its first name. */
const commitsOf = operation({
  label: "vault.commitsOf",
  input: z.object({ store: z.string(), names: z.array(z.string()) }),
  depends: { git: gitSlot.required },
  run: async ({ git }, { input: { store, names } }) => {
    const format = "--format=%(objectname) %(refname)";
    const out = await git.run({ input: { args: ["-C", store, "for-each-ref", format, ...names] } });
    const rows = out.split("\n").filter(Boolean);
    return new Map(
      rows.map((row) => {
        const [commit = "", name = ""] = row.split(" ");
        return [commit, name] as const;
      }),
    );
  },
});

const oneShape = { store: z.string(), commit: z.string() };

/** It is in both now. */
const mark = operation({
  label: "vault.mark",
  input: z.object(oneShape),
  depends: { git: gitSlot.required },
  run: async ({ git }, { input: { store, commit } }) => {
    await git.run({ input: { args: ["-C", store, "update-ref", `refs/vault/${commit}`, commit] } });
  },
});

const nameOf = operation({
  label: "vault.nameOf",
  input: z.object({ store: z.string(), commit: z.optional(z.string()) }),
  run: (_, { input: { store, commit = "" } }) => `saves/${basename(store, ".git")}/${commit}`,
});

/** Writes one commit, with all that the object store does not have yet. */
const putOne = operation({
  label: "vault.putOne",
  input: z.object({ ...oneShape, ref: z.string() }),
  depends: {
    git: gitSlot.required,
    objects: objectsSlot.required,
    withFile,
    codeOf,
    mark,
    nameOf,
  },
  run: async (deps, { input: { store, commit, ref } }) => {
    const { git, objects, withFile, codeOf, mark, nameOf } = deps;
    const code = await codeOf.run({ input: { store } });
    // Each server can get this one from the repository.
    const known = code && (await git.run({ input: { args: ["-C", code, "rev-parse", "HEAD"] } }));
    const start = ["-C", store, "bundle", "create", "--quiet"];

    const use = async (file: string) => {
      const less = ["--not", "--glob=refs/vault/*", ...(known ? [known] : [])];
      const got = await git.settle({ input: { args: [...start, file, ref, ...less] } });
      // The others have it already, inside of a newer one. It still needs its name.
      const alone = [...start, file, ref, "--not", `${commit}^@`];
      if (got.status !== "success") await git.run({ input: { args: alone } });
      await objects.put({ name: nameOf.run({ input: { store, commit } }), file });
    };
    await withFile.run({ input: { use } });
    await mark.run({ input: { store, commit } });
  },
});

/** Brings one commit in. False: it needs another one first. */
const getOne = operation({
  label: "vault.getOne",
  input: z.object(oneShape),
  depends: { git: gitSlot.required, objects: objectsSlot.required, withFile, mark, nameOf },
  run: async ({ git, objects, withFile, mark, nameOf }, { input: { store, commit } }) => {
    let there = false;
    const use = async (file: string) => {
      await objects.get({ name: nameOf.run({ input: { store, commit } }), file });
      const args = ["-C", store, "fetch", "--quiet", "--no-tags", file, "refs/*:refs/*"];
      there = (await git.settle({ input: { args } })).status === "success";
    };
    await withFile.run({ input: { use } });
    if (there) await mark.run({ input: { store, commit } });
    return there;
  },
});

const inStore = z.object({ store: z.string() });

/** Writes each save that only this server has. */
const push = operation({
  label: "vault.push",
  input: inStore,
  depends: { commitsOf, putOne },
  run: async ({ commitsOf, putOne }, { input: { store } }) => {
    const both = await commitsOf.run({ input: { store, names: ["refs/vault/"] } });
    const mine = await commitsOf.run({
      input: { store, names: ["refs/saves/", "refs/pushes/"] },
    });
    for (const [commit, ref] of mine) {
      if (!both.has(commit)) await putOne.run({ input: { store, commit, ref } });
    }
  },
});

/** Brings each save in that this server does not have. */
const pull = operation({
  label: "vault.pull",
  input: inStore,
  depends: {
    git: gitSlot.required,
    objects: objectsSlot.required,
    commitsOf,
    nameOf,
    getOne,
    codeOf,
  },
  run: async (deps, { input: { store } }) => {
    const { git, objects, commitsOf, nameOf, getOne, codeOf } = deps;
    const both = await commitsOf.run({ input: { store, names: ["refs/vault/"] } });
    const names = await objects.list(nameOf.run({ input: { store } }));
    let left = names.map((name) => basename(name)).filter((commit) => !both.has(commit));

    let fresh = false;
    while (left.length) {
      const later: string[] = [];
      for (const commit of left) {
        if (!(await getOne.run({ input: { store, commit } }))) later.push(commit);
      }

      if (later.length === left.length) {
        const code = await codeOf.run({ input: { store } });
        if (fresh || code === undefined) throw new Error("A save in the object store is broken.");
        // It can need a newer commit of the repository.
        await git.run({ input: { args: ["-C", code, "fetch", "--quiet"] } });
        fresh = true;
      }
      left = later;
    }
  },
});

/** The last call of each store: two at once would do the same work. */
const turns = resource({
  label: "vault.turns",
  factory: () => new Map<string, Promise<unknown>>(),
});

/** Does something with a store when nobody else here does. */
export const inTurn = operation({
  label: "vault.inTurn",
  input: z.object({ store: z.string(), act: z.custom<() => Promise<void>>() }),
  depends: { turns },
  run: async ({ turns }, { input: { store, act } }) => {
    const before = turns.get(store) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(act);
    turns.set(store, mine);
    await mine;
  },
});

/** Brings the store of a project and the object store together. */
const talk = operation({
  label: "vault.talk",
  input: z.object({ project: z.string(), way: z.enum(["fetch", "push"]) }),
  depends: {
    objects: objectsSlot.optional,
    project: projectSlot.required,
    store: storeSlot.required,
    inTurn,
    push,
    pull,
  },
  run: async (deps, { input: { project, way } }) => {
    // One server has all saves in its own folder.
    if (!deps.objects.present) return;

    const { repo } = deps.project.run({ input: { name: project } });
    const store = await deps.store.run({ input: { project, repo } });
    const does = way === "push" ? deps.push : deps.pull;
    await deps.inTurn.run({ input: { store, act: () => does.run({ input: { store } }) } });
  },
});

/** The commits of a push go there before you say yes: another server can make the push. */
const carry = operation({
  label: "vault.carry",
  input: z.object({ project: z.string(), commit: z.string() }),
  depends: { talk },
  run: ({ talk }, { input: { project } }) => talk.run({ input: { project, way: "push" } }),
});

/** A server that was alone before has saves that no other one can read. */
const pushAll = operation({
  label: "vault.pushAll",
  depends: { objects: objectsSlot.optional, projects: projectsSlot.required, talk },
  run: async ({ objects, projects, talk }) => {
    if (!objects.present) return;

    for (const project of Object.keys(projects.run({ input: {} }))) {
      await talk.run({ input: { project, way: "push" } });
    }
  },
});

export const vault = capsule({
  label: "vault",
  config: {
    home: home.required,
    git: gitSlot.required,
    store: storeSlot.required,
    project: projectSlot.required,
    projects: projectsSlot.required,
    /** None: this is the only server. */
    objects: objectsSlot.optional,
  },
  exports: { talk, carry, pull },
  hooks: {
    async start({ next, settle, closing, clock, log, defer }) {
      await next();
      const sends = { role: "worker", explain: "Shares the saves of this server" } as const;

      const sending = async () => {
        while (!closing.aborted) {
          const got = await settle(pushAll, { signal: closing }, sends);
          if (got.status === "success") return;
          if (got.status === "failed") log.warn("vault: not all saves are in the object store yet");
          await clock.sleep(AGAIN, closing).catch(() => undefined);
        }
      };
      const loop = sending();
      defer(async () => {
        await loop;
      });
    },
  },
});
