import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, type Resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Objects } from "@/stores/slots";

// Packed bases, for the hosts that do not have them yet. A base goes in pieces, because a proxy in
// front of a server lets no large body through. Its note comes last: a base without one is not whole.

/** The size of a piece. */
export const PIECE = 16 * 1024 * 1024;
/** A base with more pieces than this is not packed. */
export const PIECES = 128;

export const packShape = z.object({
  id: z.string().check(z.regex(/^\d{13}-[0-9a-f]{8}$/)),
  /** The commit that the base was made from. */
  commit: z.string().check(z.regex(/^[0-9a-f]{40,64}$/)),
  pieces: z.number().check(z.int(), z.positive(), z.maximum(PIECES)),
});

export type Pack = z.infer<typeof packShape>;

/** Which base: a project, and what makes this base different from its other ones. */
export const whichShape = z.object({
  project: z.string(),
  name: z.string().check(z.regex(/^[0-9a-f]{24}$/)),
});

export const pieceShape = z.extend(whichShape, {
  id: packShape.shape.id,
  piece: z.number().check(z.int(), z.nonnegative(), z.maximum(PIECES - 1)),
});

/** It is a slot of its own, as the notes of the calls are: the saved work has another place. */
const objectsSlot = tag<Resource.Handle<Objects>>({ label: "packStore.objects" });

/** Where a file is made before it goes to the store. */
const temp = tag<string>({ label: "packStore.temp" });

/** A pack that is older than this goes away when a new one comes. */
const KEPT = 7 * 24 * 60 * 60_000;

const START = "packs/";
const NOTE = "pack.json";

const nameOf = operation({
  label: "packStore.nameOf",
  input: z.object({ project: z.string(), name: z.string(), id: z.string(), file: z.string() }),
  run: (_, { input: { project, name, id, file } }) =>
    `${START}${encodeURIComponent(project)}/${name}/${id}/${file}`,
});

/** Reads one file of the store. */
const load = operation({
  label: "packStore.load",
  input: z.object({ name: z.string() }),
  depends: { objects: objectsSlot.required, temp: temp.required },
  run: async ({ objects, temp }, { input: { name }, random }) => {
    const file = join(temp, `.${random.uuid()}`);
    await mkdir(temp, { recursive: true, mode: 0o700 });
    try {
      await objects.get({ name, file });
      return await readFile(file);
    } finally {
      await rm(file, { force: true });
    }
  },
});

const keep = operation({
  label: "packStore.keep",
  input: z.object({ name: z.string(), bytes: z.instanceof(Uint8Array) }),
  depends: { objects: objectsSlot.required, temp: temp.required },
  run: async ({ objects, temp }, { input: { name, bytes }, random }) => {
    const file = join(temp, `.${random.uuid()}`);
    await mkdir(temp, { recursive: true, mode: 0o700 });
    try {
      await writeFile(file, bytes, { mode: 0o600 });
      await objects.put({ name, file });
    } finally {
      await rm(file, { force: true });
    }
  },
});

/** The newest whole pack of this base. */
const find = operation({
  label: "packStore.find",
  input: whichShape,
  depends: { objects: objectsSlot.required, nameOf, load },
  run: async ({ objects, nameOf, load }, { input }): Promise<Pack | undefined> => {
    const start = nameOf.run({ input: { ...input, id: "", file: "" } }).slice(0, -1);
    const notes = (await objects.list(start)).filter((name) => name.endsWith(`/${NOTE}`));
    const name = notes.toSorted().at(-1);
    if (name === undefined) return undefined;
    return packShape.parse(JSON.parse((await load.run({ input: { name } })).toString()));
  },
});

const read = operation({
  label: "packStore.read",
  input: pieceShape,
  depends: { nameOf, load },
  run: ({ nameOf, load }, { input: { piece, ...at } }): Promise<Uint8Array> =>
    load.run({ input: { name: nameOf.run({ input: { ...at, file: String(piece) } }) } }),
});

const write = operation({
  label: "packStore.write",
  input: z.extend(pieceShape, { bytes: z.instanceof(Uint8Array) }),
  depends: { nameOf, keep },
  run: ({ nameOf, keep }, { input: { piece, bytes, ...at } }) =>
    keep.run({ input: { name: nameOf.run({ input: { ...at, file: String(piece) } }), bytes } }),
});

/** The old ones go away. Their names say how old they are. */
const sweep = operation({
  label: "packStore.sweep",
  depends: { objects: objectsSlot.required },
  run: async ({ objects }, { clock }) => {
    const before = clock.currentTimeMillis() - KEPT;
    for (const name of await objects.list(START)) {
      if (Number.parseInt(name.split("/").at(-2) ?? "", 10) < before) await objects.drop(name);
    }
  },
});

/** All pieces are there: from now on, other hosts find it. */
const done = operation({
  label: "packStore.done",
  input: z.extend(whichShape, { pack: packShape }),
  depends: { nameOf, keep, sweep },
  run: async ({ nameOf, keep, sweep }, { input: { pack, ...which } }) => {
    const name = nameOf.run({ input: { ...which, id: pack.id, file: NOTE } });
    await keep.run({ input: { name, bytes: Buffer.from(JSON.stringify(pack)) } });
    await sweep.run();
  },
});

export const packStore = capsule({
  label: "packStore",
  config: { objects: objectsSlot.required, temp: temp.required },
  exports: { find, read, write, done },
});
