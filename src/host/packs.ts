import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { type Pack, PIECE, PIECES } from "./pack-store";
import type { Once } from "./runner";

// To install the packages of a project can take minutes. The host that did it packs its base, and the
// next host that needs the same one takes that. A pack is only a shorter way: when anything is wrong
// with it, a host makes the base itself.

type Which = { project: string; name: string };
type Piece = Which & { id: string; piece: number };

export type FindPack = Operation.Handle<Promise<Pack | undefined>, Which>;
export type ReadPack = Operation.Handle<Promise<Uint8Array>, Piece>;
export type WritePack = Operation.Handle<Promise<void>, Piece & { bytes: Uint8Array }>;
export type DonePack = Operation.Handle<Promise<void>, Which & { pack: Pack }>;

const home = tag<string>({ label: "packs.home" });

const onceSlot = tag<Once>({ label: "packs.once" });

const findSlot = tag<FindPack>({ label: "packs.find" });
const readSlot = tag<ReadPack>({ label: "packs.read" });
const writeSlot = tag<WritePack>({ label: "packs.write" });
const doneSlot = tag<DonePack>({ label: "packs.done" });

/** Other servers use the same object store. */
const shared = tag<boolean>({ label: "packs.shared" });

/** A base that took less time than this is not worth a pack. */
const worth = tag<number>({ label: "packs.worth", default: 30_000 });

/** To pack a base, or to unpack it, gets this time. */
const LONG = 10 * 60_000;
/** The time between two looks for a base that waits. */
const EACH = 60_000;

/** A base waits for its pack while this file is beside it. */
const WAITS = "pack.json";

const waitsShape = z.object({
  project: z.string(),
  name: z.string(),
  image: z.string(),
  commit: z.string(),
});

const PACK = `set -eu
tar -c . | gzip -1 | split -b ${PIECE} -a 4 - /pack/`;

/** Its Git reads the code of this host now. The files have other times and places, so Git looks at them
 * once here, and not in each thread. */
const UNPACK = `set -eu
cat /pack/* | gzip -d | tar -x --no-same-owner
printf '%s\\n' "$1/objects" > .git/objects/info/alternates
git config remote.origin.url "$1"
git rev-parse --quiet --verify "$2^{tree}" > /dev/null
git update-index -q --refresh || true`;

/** Says that a new base is worth a pack, when another host can use it. */
const mark = operation({
  label: "packs.mark",
  input: z.extend(waitsShape, {
    dir: z.string(),
    took: z.number(),
    machines: z.array(z.string()),
  }),
  depends: { shared: shared.required, worth },
  run: async ({ shared, worth }, { input: { dir, took, machines, ...waits } }) => {
    if (took < worth || (!shared && machines.length < 2)) return;
    await writeFile(join(dir, WAITS), JSON.stringify(waits));
  },
});

const takeIn = {
  project: z.string(),
  name: z.string(),
  image: z.string(),
  /** The store with the code of this host. */
  code: z.string(),
  /** The files of the base go there. The pieces are beside them for a moment. */
  files: z.string(),
  until: z.optional(z.instanceof(AbortSignal)),
};

/** Takes the base of another host. It answers its commit. */
const take = operation({
  label: "packs.take",
  input: z.object(takeIn),
  depends: { find: findSlot.required, read: readSlot.required, once: onceSlot.required },
  run: async ({ find, read, once }, { input }) => {
    const { project, name, image, code, files, until } = input;
    const pack = await find.run({ input: { project, name } });
    if (!pack) return undefined;

    const pieces = `${files}.pack`;
    for (const dir of [pieces, files]) await mkdir(dir, { recursive: true });
    for (let piece = 0; piece < pack.pieces; piece += 1) {
      until?.throwIfAborted();
      const bytes = await read.run({ input: { project, name, id: pack.id, piece } });
      await writeFile(join(pieces, String(piece).padStart(4, "0")), bytes);
    }
    const mounts = [`${pieces}:/pack:ro`, `${code}:${code}:ro`];
    const args = [code, pack.commit];
    await once.run({
      input: { image, work: files, mounts, script: UNPACK, args, limit: LONG, until },
    });
    await rm(pieces, { recursive: true });
    return pack.commit;
  },
});

/** The same. With none, or with a broken one, there is nothing, and no folder is left. */
const bring = operation({
  label: "packs.bring",
  input: z.object(takeIn),
  depends: { take },
  run: async ({ take }, { input, log }): Promise<string | undefined> => {
    const got = await take.settle({ input });
    if (got.status === "success") return got.value;

    log.warn("packs: the base of another host was no good here", { project: input.project });
    for (const dir of [`${input.files}.pack`, input.files]) {
      await rm(dir, { recursive: true, force: true });
    }
    return undefined;
  },
});

/** Packs one base, and brings it to the store. */
const pack = operation({
  label: "packs.pack",
  input: z.object({ dir: z.string() }),
  depends: {
    home: home.required,
    once: onceSlot.required,
    find: findSlot.required,
    write: writeSlot.required,
    done: doneSlot.required,
  },
  run: async ({ home, once, find, write, done }, { input: { dir }, clock, random }) => {
    const text = await readFile(join(dir, WAITS), "utf8");
    const { project, name, image, commit } = waitsShape.parse(JSON.parse(text));
    // Another host was first.
    if (await find.run({ input: { project, name } })) return;

    const pieces = join(home, "temp", random.uuid());
    await mkdir(pieces, { recursive: true });
    try {
      const mounts = [`${pieces}:/pack`];
      const work = join(dir, "files");
      await once.run({
        input: { image, work, looks: true, mounts, script: PACK, args: [], limit: LONG },
      });
      const all = (await readdir(pieces)).toSorted();
      if (all.length > PIECES) return;

      const id = `${clock.currentTimeMillis()}-${random.uuid().slice(0, 8)}`;
      for (const [piece, file] of all.entries()) {
        const bytes = await readFile(join(pieces, file));
        await write.run({ input: { project, name, id, piece, bytes } });
      }
      await done.run({ input: { project, name, pack: { id, commit, pieces: all.length } } });
    } finally {
      await rm(pieces, { recursive: true, force: true });
    }
  },
});

/** One look at the bases here. It answers how many of them were packed now. */
const round = operation({
  label: "packs.round",
  depends: { home: home.required, pack },
  run: async ({ home, pack }) => {
    const all = join(home, "bases");
    // A base that is not whole yet has a dot in its name.
    const names = (await readdir(all).catch(() => [])).filter((name) => !name.includes("."));
    let count = 0;

    for (const name of names) {
      const dir = join(all, name);
      const files = await readdir(dir);
      if (!files.includes(WAITS)) continue;

      await pack.run({ input: { dir } });
      await rm(join(dir, WAITS));
      count += 1;
    }
    return count;
  },
});

export const packs = capsule({
  label: "packs",
  config: {
    home: home.required,
    once: onceSlot.required,
    find: findSlot.required,
    read: readSlot.required,
    write: writeSlot.required,
    done: doneSlot.required,
    shared: shared.required,
    worth,
  },
  exports: { mark, bring, round },
  hooks: {
    async start({ next, settle, closing, clock, log, defer }) {
      await next();
      const works = { role: "worker", explain: "Packs new bases for other hosts" } as const;

      const packing = async () => {
        while (!closing.aborted) {
          const got = await settle(round, { signal: closing }, works);
          if (got.status === "failed") log.warn("packs: a base was not packed for other hosts");
          await clock.sleep(EACH, closing).catch(() => undefined);
        }
      };
      const loop = packing();
      defer(async () => {
        await loop;
      });
    },
  },
});
