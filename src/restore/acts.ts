import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, type Resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Objects } from "@/stores/slots";
import { type Effect, effectShape } from "@/thread/shapes";

// A small file for each call to the outside, before it goes out. It is not in the backup of the threads.
// So after a restore it still says what went out.

/** Where the notes are. It is a slot of its own: with one server there is such a place too, but the saved
 * work must not go there. */
const objectsSlot = tag<Resource.Handle<Objects>>({ label: "acts.objects" });

/** Where a file is made before it goes to the store. */
const temp = tag<string>({ label: "acts.temp" });

/** A backup that is older than this brings more trouble than a call that nobody knows. */
const KEPT = 30 * 24 * 60 * 60_000;

const START = "acts/";

const actShape = z.object({ thread: z.string(), effect: effectShape });

/** One call, with the name of its file. */
export type Act = z.infer<typeof actShape> & { readonly name: string };

const note = operation({
  label: "acts.note",
  input: z.object({ thread: z.string(), effect: z.custom<Effect>() }),
  depends: { objects: objectsSlot.required, temp: temp.required },
  run: async ({ objects, temp }, { input, random }) => {
    const { thread, effect } = input;
    const file = join(temp, `.${random.uuid()}`);
    const own = new Bun.CryptoHasher("sha256").update(`${thread} ${effect.id}`).digest("hex");
    await mkdir(temp, { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify(input), { mode: 0o600 });

    await objects.put({ name: `${START}${effect.until}-${own.slice(0, 16)}.json`, file });
    await rm(file);
  },
});

/** Each call that is noted, the oldest first. */
const all = operation({
  label: "acts.all",
  depends: { objects: objectsSlot.required, temp: temp.required },
  run: async ({ objects, temp }, { random }): Promise<Act[]> => {
    const file = join(temp, `.${random.uuid()}`);
    const acts: Act[] = [];
    await mkdir(temp, { recursive: true, mode: 0o700 });
    for (const name of await objects.list(START)) {
      await objects.get({ name, file });
      acts.push({ name, ...actShape.parse(JSON.parse(await readFile(file, "utf8"))) });
    }

    await rm(file, { force: true });
    return acts.toSorted((a, b) => a.effect.until - b.effect.until);
  },
});

const drop = operation({
  label: "acts.drop",
  input: z.object({ name: z.string() }),
  depends: { objects: objectsSlot.required },
  run: ({ objects }, { input: { name } }) => objects.drop(name),
});

/** The old ones go away. Their names say how old they are. */
const sweep = operation({
  label: "acts.sweep",
  depends: { objects: objectsSlot.required },
  run: async ({ objects }, { clock }) => {
    const before = clock.currentTimeMillis() - KEPT;
    const names = await objects.list(START);
    const old = names.filter((name) => Number.parseInt(name.slice(START.length), 10) < before);
    for (const name of old) await objects.drop(name);
  },
});

export const acts = capsule({
  label: "acts",
  config: { objects: objectsSlot.required, temp: temp.required },
  exports: { note, all, drop, sweep },
  hooks: {
    async start({ next, settle, defer, log }) {
      await next();
      const sweeps = { role: "worker", explain: "Old notes of calls go away" } as const;
      const swept = settle(sweep, {}, sweeps).then(({ status }) => {
        if (status !== "success") log.warn("acts: the old notes are still there");
      });
      defer(() => swept);
    },
  },
});
