import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Place } from "@/host/folders";
import type { Project } from "@/host/projects";
import type { Joined, Saved, Thread } from "@/thread/shapes";

// The files of a machine that joined. Its saves go to the server, and the saves of each other machine
// come from there. So a branch, a `take` and the work of a child find their files on each machine,
// and a push to the repository goes out from the server.

const url = tag<string>({ label: "hub.url" });

const gitSlot = tag<Operation.Handle<Promise<string>, { args: string[] }>>({ label: "hub.git" });

const storeSlot = tag<
  Operation.Handle<Promise<string>, { project: string; repo?: string | undefined }>
>({ label: "hub.store" });

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "hub.project" });

type PlaceOf = {
  thread: Thread;
  repo?: string | undefined;
  image: string;
  until?: AbortSignal | undefined;
};

const openSlot = tag<Operation.Handle<Promise<Place>, PlaceOf>>({ label: "hub.open" });

const saveSlot = tag<
  Operation.Handle<Promise<Saved | undefined>, { thread: Thread; also?: string | undefined }>
>({ label: "hub.save" });

const firstSlot = tag<Operation.Handle<Promise<Saved | undefined>, { thread: Thread }>>({
  label: "hub.first",
});

type Changes = { thread: Thread; base: string; takes: readonly string[] };

const ownSlot = tag<Operation.Handle<Promise<readonly string[]>, Changes>>({ label: "hub.own" });

const bringSlot = tag<Operation.Handle<Promise<Joined>, { thread: Thread; from: string }>>({
  label: "hub.bring",
});

/** The last call of each store: two at once stand in each other's way. And the calls that did not
 * start yet: a second one that wants the same goes with it. They belong to the machine: a run that
 * ends takes no call of another one with it. */
const turns = resource({
  label: "hub.turns",
  depends: { git: gitSlot.required },
  factory: ({ git }) => {
    const last = new Map<string, Promise<unknown>>();
    const waits = new Map<string, Promise<unknown>>();
    return (folder: string, args: string[]) => {
      const same = args.join(" ");
      const open = waits.get(same);
      if (open) return open;

      const before = last.get(folder) ?? Promise.resolve();
      const mine = before
        .catch(() => undefined)
        .then(() => {
          waits.delete(same);
          return git.run({ input: { args } });
        });
      waits.set(same, mine);
      last.set(folder, mine);
      return mine;
    };
  },
});

const SAVES = "refs/saves/*:refs/saves/*";

/** Git between the store of a project and the same one on the server. */
const talkOf = operation({
  label: "hub.talkOf",
  input: z.object({
    project: z.string(),
    way: z.enum(["fetch", "push"]),
    refs: z.string(),
  }),
  depends: {
    url: url.required,
    store: storeSlot.required,
    project: projectSlot.required,
    turns,
  },
  run: async ({ url, store, turns, ...deps }, { input: { project, way, refs } }) => {
    const { repo } = deps.project.run({ input: { name: project } });
    const folder = await store.run({ input: { project, repo } });
    const there = `${url}/link/git/${encodeURIComponent(project)}/saves`;
    const tags = way === "fetch" ? ["--no-tags"] : [];
    const args = ["-C", folder, way, "--quiet", ...tags, there, refs];

    await turns(folder, args);
  },
});

/** Brings the saves here and there together. */
const talk = operation({
  label: "hub.talk",
  input: z.object({ project: z.string(), way: z.enum(["fetch", "push"]) }),
  depends: { talkOf },
  run: ({ talkOf }, { input }) => talkOf.run({ input: { ...input, refs: SAVES } }),
});

const talkSlot = tag<Operation.Handle<Promise<void>, { project: string; way: "fetch" | "push" }>>({
  label: "hub.way",
});

/** The place of a thread. The save that it starts from is here first. */
const open = operation({
  label: "hub.openPlace",
  input: z.custom<PlaceOf>(),
  depends: { talk: talkSlot.required, open: openSlot.required },
  run: async ({ talk, open }, { input }) => {
    const { project, saved } = input.thread;
    if (saved) await talk.run({ input: { project, way: "fetch" } });
    return open.run({ input });
  },
});

/** Saves the files of a thread, here and on the server. It counts when both have it. All saves go:
 * one that did not reach the server before gets there now. */
const save = operation({
  label: "hub.saveBoth",
  input: z.custom<{ thread: Thread; also?: string | undefined }>(),
  depends: { talk: talkSlot.required, save: saveSlot.required },
  run: async ({ talk, save }, { input }) => {
    const saved = await save.run({ input });
    const { project } = input.thread;
    if (saved) await talk.run({ input: { project, way: "push" } });
    return saved;
  },
});

/** The files of a thread before its first run, here and on the server. */
const first = operation({
  label: "hub.firstBoth",
  input: z.custom<{ thread: Thread }>(),
  depends: { talk: talkSlot.required, first: firstSlot.required },
  run: async ({ talk, first }, { input }) => {
    const saved = await first.run({ input });
    const { project } = input.thread;
    if (saved) await talk.run({ input: { project, way: "push" } });
    return saved;
  },
});

/** What a thread changed itself. The saves that it took files from are here first. */
const own = operation({
  label: "hub.ownHere",
  input: z.custom<Changes>(),
  depends: { talk: talkSlot.required, own: ownSlot.required },
  run: async ({ talk, own }, { input }) => {
    const { project } = input.thread;
    if (input.takes.length) await talk.run({ input: { project, way: "fetch" } });
    return own.run({ input });
  },
});

const bring = operation({
  label: "hub.bringBoth",
  input: z.custom<{ thread: Thread; from: string }>(),
  depends: { talk: talkSlot.required, bring: bringSlot.required },
  run: async ({ talk, bring }, { input }) => {
    const { project } = input.thread;
    await talk.run({ input: { project, way: "fetch" } });
    const joined = await bring.run({ input });
    if (joined.saved) await talk.run({ input: { project, way: "push" } });
    return joined;
  },
});

/** The server makes the push, so it needs the commits. */
const carry = operation({
  label: "hub.carry",
  input: z.object({ project: z.string(), commit: z.string() }),
  depends: { talkOf },
  run: async ({ talkOf }, { input: { project, commit } }) => {
    const ref = `refs/pushes/${commit}`;
    await talkOf.run({ input: { project, way: "push", refs: `${ref}:${ref}` } });
  },
});

/** The way of the files between this machine and its server. */
export const hubGit = capsule({
  label: "hubGit",
  config: {
    /** The address of the server. Git knows the key from its environment. */
    url: url.required,
    git: gitSlot.required,
    store: storeSlot.required,
    project: projectSlot.required,
  },
  exports: { talk, carry },
});

/** The same calls for files as on the server, with the way in them. */
export const hub = capsule({
  label: "hub",
  config: {
    talk: talkSlot.required,
    open: openSlot.required,
    save: saveSlot.required,
    bring: bringSlot.required,
    first: firstSlot.required,
    own: ownSlot.required,
  },
  exports: { open, save, bring, first, own },
});
