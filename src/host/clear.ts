import { execFile } from "node:child_process";
import { readdir, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { objectsSlot } from "@/stores/slots";
import type { Gone } from "@/thread/gone";

import { dirOf, signOf } from "./names";
import { inTurn } from "./vault";

// You deleted a thread: here its files go. Each server and each machine does this for itself, again
// and again, because one can be off for a week, or die in the middle. Only a thread that the server
// calls deleted goes. So a folder that nobody knows stays.

const home = tag<string>({ label: "clear.home" });

const goneSlot = tag<Operation.Handle<Promise<Gone>, void>>({ label: "clear.gone" });

const gitSlot = tag<Operation.Handle<Promise<string>, { args: string[] }>>({ label: "clear.git" });

const volumeSlot = tag<Operation.Handle<Promise<void>, { files: string }>>({
  label: "clear.volume",
});

const pullSlot = tag<Operation.Handle<Promise<void>, { store: string }>>({ label: "clear.pull" });

/** The time between two looks. */
const EACH = 10 * 60_000;
/** The time before the first one. */
const SOON = 60_000;
/** Git keeps what nobody names for this time: another run can write at this moment. */
const KEPT = 3600_000;

/** The folders with one folder for each thread. */
const KINDS = ["threads", "layers", "agents", "own"] as const;

const markShape = z.object({
  files: z.string(),
  layer: z.string(),
  runner: z.optional(z.string()),
});

/** The layers of Docker and Linux leave parts behind that even their owner cannot open. */
const freeLayer = operation({
  label: "clear.freeLayer",
  input: z.object({ dir: z.string() }),
  depends: { volume: volumeSlot.required },
  run: async ({ volume }, { input: { dir } }) => {
    const text = await readFile(join(dir, "mark"), "utf8").catch(() => undefined);
    const mark = text === undefined ? undefined : markShape.parse(JSON.parse(text));
    if (mark && mark.runner !== "bwrap") {
      await volume.run({ input: { files: join(dir, mark.layer, "files") } });
    }
    for (const name of await readdir(dir).catch(() => [])) {
      await rmdir(join(dir, name, "work", "work")).catch(() => undefined);
    }
  },
});

/** Removes one folder, also when an agent closed a part of it. */
const removeDir = operation({
  label: "clear.removeDir",
  input: z.object({ dir: z.string() }),
  run: async (_, { input: { dir }, signal }) => {
    const remove = () => rm(dir, { recursive: true, force: true });
    await remove().catch(async () => {
      await promisify(execFile)("chmod", ["-R", "u+rwX", dir], { signal }).catch(() => undefined);
      await remove();
    });
  },
});

/** The folders of these threads on this machine. */
const dirsOf = operation({
  label: "clear.dirsOf",
  input: z.object({ ids: z.array(z.string()) }),
  depends: { home: home.required, dirOf, signOf },
  run: async ({ home, dirOf, signOf }, { input: { ids } }) => {
    const names = new Set(ids.map((id) => dirOf.run({ input: { id } })));
    const signs = new Set(ids.map((id) => signOf.run({ input: { id } })));
    const found: { kind: string; dir: string }[] = [];
    for (const kind of [...KINDS, "given"]) {
      for (const name of await readdir(join(home, kind)).catch(() => [])) {
        // After a move: `name+1`. One that is only half made: `name.<id>`.
        const [first = ""] = name.split(/[+.]/);
        const isGone = kind === "given" ? signs.has(name) : names.has(first);
        if (isGone) found.push({ kind, dir: join(home, kind, name) });
      }
    }
    return found;
  },
});

const clearDirs = operation({
  label: "clear.dirs",
  input: z.object({ ids: z.array(z.string()) }),
  depends: { dirsOf, freeLayer, removeDir },
  run: async ({ dirsOf, freeLayer, removeDir }, { input }) => {
    const found = await dirsOf.run({ input });
    for (const { kind, dir } of found) {
      if (kind === "layers") await freeLayer.run({ input: { dir } });
      await removeDir.run({ input: { dir } });
    }
    return found.length;
  },
});

const inStore = { store: z.string(), all: z.custom<Gone>() };

/** These names are for commits of each thread. */
const SHARED = ["refs/pushes", "refs/saves/copies"];

/** The names in a store that belong to these threads, each with its commit. */
const refsOf = operation({
  label: "clear.refsOf",
  input: z.object(inStore),
  depends: { git: gitSlot.required, signOf },
  run: async ({ git, signOf }, { input: { store, all } }) => {
    const { gone, kept } = all;
    const own = new Set(gone.map(({ id }) => `refs/saves/${signOf.run({ input: { id } })}`));
    const given = new Set(gone.flatMap(({ saves }) => saves));

    const args = ["-C", store, "for-each-ref", "--format=%(refname)"];
    const out = await git.run({ input: { args: [...args, "refs/saves/", "refs/pushes/"] } });
    const refs = out.split("\n").filter(Boolean);

    return refs.map((ref) => {
      const at = ref.lastIndexOf("/");
      const [name, commit] = [ref.slice(0, at), ref.slice(at + 1)];
      const isGone = own.has(name) || (SHARED.includes(name) && given.has(commit));
      return { commit, ref, isGone: isGone && !kept.includes(commit) };
    });
  },
});

/** Takes saves out of the object store. It answers the ones that must stay: the work of another thread
 * starts from them, and its file there has only what came after. */
const clearObjects = operation({
  label: "clear.objects",
  input: z.object(inStore),
  depends: {
    objects: objectsSlot.optional,
    pull: pullSlot.optional,
    git: gitSlot.required,
    refsOf,
  },
  run: async ({ objects, pull, git, refsOf }, { input }): Promise<string[]> => {
    if (!objects.present) return [];
    // Another server can have work that starts from one of them.
    if (pull.present) await pull.value.run({ input: { store: input.store } });

    const all = await refsOf.run({ input });
    const live = new Set(all.filter(({ isGone }) => !isGone).map(({ ref }) => ref));
    const name = ["-C", input.store];
    const held: string[] = [];
    for (const commit of new Set(all.filter(({ isGone }) => isGone).map((one) => one.commit))) {
      const which = ["for-each-ref", "--contains", commit, "--format=%(refname)"];
      const out = await git.run({
        input: { args: [...name, ...which, "refs/saves/", "refs/pushes/"] },
      });
      if (out.split("\n").some((ref) => live.has(ref))) {
        held.push(commit);
        continue;
      }
      await objects.value.drop(`saves/${basename(input.store, ".git")}/${commit}`);
      await git.run({ input: { args: [...name, "update-ref", "-d", `refs/vault/${commit}`] } });
    }
    return held;
  },
});

/** The saves of these threads in one store. Git removes what nobody names an hour later. */
const clearStore = operation({
  label: "clear.store",
  input: z.object(inStore),
  depends: { git: gitSlot.required, refsOf, clearObjects },
  run: async ({ git, refsOf, clearObjects }, { input }) => {
    const { store } = input;
    if (!(await refsOf.run({ input })).some(({ isGone }) => isGone)) return 0;

    const held = await clearObjects.run({ input });
    const all = await refsOf.run({ input });
    const over = all.filter(({ isGone, commit }) => isGone && !held.includes(commit));
    for (const { ref } of over) {
      await git.run({ input: { args: ["-C", store, "update-ref", "-d", ref] } });
    }
    if (over.length) await writeFile(join(store, "turnyard-old"), "");
    return over.length;
  },
});

/** Git makes a store small again, an hour after the last saves went. */
const shrink = operation({
  label: "clear.shrink",
  input: z.object({ store: z.string() }),
  depends: { git: gitSlot.required },
  run: async ({ git }, { input: { store }, clock }) => {
    const sign = join(store, "turnyard-old");
    const since = await stat(sign).then(
      ({ mtimeMs }) => mtimeMs,
      () => Infinity,
    );
    if (clock.currentTimeMillis() < since + KEPT + EACH) return;
    await git.run({ input: { args: ["-C", store, "gc", "--quiet", "--prune=1.hour.ago"] } });
    await rm(sign, { force: true });
  },
});

/** One look: what the deleted threads still have here goes. It answers how many things went. */
const round = operation({
  label: "clear.round",
  depends: { home: home.required, gone: goneSlot.required, clearDirs, clearStore, shrink, inTurn },
  run: async (deps) => {
    const { home, clearDirs, clearStore, shrink, inTurn } = deps;
    const all = await deps.gone.run();
    const ids = all.gone.map(({ id }) => id);
    const stores = (await readdir(join(home, "saves")).catch(() => []))
      .filter((name) => name.endsWith(".git"))
      .map((name) => join(home, "saves", name));

    let count = ids.length ? await clearDirs.run({ input: { ids } }) : 0;
    for (const store of stores) {
      const act = async () => {
        if (ids.length) count += await clearStore.run({ input: { store, all } });
        await shrink.run({ input: { store } });
      };
      await inTurn.run({ input: { store, act } });
    }
    return count;
  },
});

export const clear = capsule({
  label: "clear",
  config: {
    home: home.required,
    /** The threads that you deleted. */
    gone: goneSlot.required,
    git: gitSlot.required,
    /** Docker keeps a name for the files of a thread. It goes too. */
    volume: volumeSlot.required,
    /** None: this is a machine, or the only server. */
    objects: objectsSlot.optional,
    /** Brings each save of the other servers in. */
    pull: pullSlot.optional,
  },
  exports: { round },
  hooks: {
    async start({ next, settle, closing, clock, log, defer }) {
      await next();
      const works = { role: "worker", explain: "Removes the files of deleted threads" } as const;

      const clearing = async () => {
        // A start has other work to do.
        await clock.sleep(SOON, closing).catch(() => undefined);
        while (!closing.aborted) {
          const got = await settle(round, { signal: closing }, works);
          if (got.status === "failed") {
            log.warn("clear: the files of a deleted thread are still here");
          }
          await clock.sleep(EACH, closing).catch(() => undefined);
        }
      };
      const loop = clearing();
      defer(async () => {
        await loop;
      });
    },
  },
});
