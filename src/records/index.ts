import { capsule, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";

import { nameOf } from "./day";
import { factShape, type Recorded, recordShape } from "./shape";

// One paper for each day, for all servers. A fact is written at once. The use of a key waits for some
// seconds, because a busy agent uses one for each call.

/** How often it writes the uses down. A stop that is hard loses so much. */
const EACH = 10_000;
const DAY = 24 * 3600 * 1000;

const dayShape = z.array(recordShape);

/** What makes two facts the same. */
const idOf = operation({
  label: "records.idOf",
  input: z.object({ fact: factShape }),
  run: (_, { input: { fact } }) => JSON.stringify([fact.kind, fact.what, fact.by, fact.thread]),
});

/** Brings facts into the facts of a day. The same one counts up. */
const addAll = operation({
  label: "records.addAll",
  input: z.object({ had: dayShape, more: dayShape }),
  depends: { idOf },
  run: ({ idOf }, { input: { had, more } }): Recorded[] => {
    const all = new Map(had.map((fact) => [idOf.run({ input: { fact } }), fact]));
    for (const fact of more) {
      const id = idOf.run({ input: { fact } });
      const was = all.get(id);
      const sum = was && { ...was, last: fact.last, times: was.times + fact.times };
      all.set(id, sum ?? fact);
    }
    return [...all.values()];
  },
});

const keep = operation({
  label: "records.keep",
  input: z.object({ more: dayShape }),
  depends: { changePaper, nameOf, addAll },
  run: async ({ changePaper, nameOf, addAll }, { input: { more }, clock }) => {
    const change = (text = "[]") => {
      const had = dayShape.parse(JSON.parse(text));
      return JSON.stringify(addAll.run({ input: { had, more } }));
    };
    const name = nameOf.run({ input: { at: clock.currentTimeMillis() } });
    await changePaper.run({ input: { name, change } });
  },
});

/** An answer or a changed rule. */
const write = operation({
  label: "records.writeOne",
  input: z.object({ fact: factShape }),
  depends: { keep },
  run: async ({ keep }, { input: { fact }, clock }) => {
    const at = clock.currentTimeMillis();
    await keep.run({ input: { more: [{ ...fact, at, last: at, times: 1 }] } });
  },
});

/** The uses that are not written yet. */
const memory = resource({
  label: "records.memory",
  factory: (): { uses: readonly Recorded[] } => ({ uses: [] }),
});

/** Somebody used a key or an account. */
const use = operation({
  label: "records.use",
  input: z.object({ what: z.string(), by: z.string() }),
  depends: { memory, addAll },
  run: ({ memory, addAll }, { input, clock }) => {
    const at = clock.currentTimeMillis();
    const more: Recorded[] = [{ kind: "key", ...input, at, last: at, times: 1 }];
    memory.uses = addAll.run({ input: { had: [...memory.uses], more } });
  },
});

const writeUses = operation({
  label: "records.writeUses",
  depends: { memory, keep, addAll },
  run: async ({ memory, keep, addAll }) => {
    const { uses } = memory;
    if (!uses.length) return;

    memory.uses = [];
    const got = await keep.settle({ input: { more: [...uses] } });
    // The store did not take them. They go with the next ones.
    if (got.status !== "success") {
      memory.uses = addAll.run({ input: { had: [...uses], more: [...memory.uses] } });
    }
  },
});

/** The last days, the newest first. One is today. */
const last = operation({
  label: "records.last",
  input: z.object({ days: z.number() }),
  depends: { book: bookSlot.required, nameOf },
  run: async ({ book, nameOf }, { input: { days }, clock }): Promise<readonly Recorded[]> => {
    const now = clock.currentTimeMillis();
    const names = Array.from({ length: days }, (_, n) =>
      nameOf.run({ input: { at: now - n * DAY } }),
    );
    const texts = await Promise.all(names.map((name) => book.read(name)));
    const all = texts.flatMap((text = "[]") => dayShape.parse(JSON.parse(text)));
    return all.toSorted((one, other) => other.last - one.last);
  },
});

const partsShape = z.record(z.string(), z.unknown());

/** Each rule in the settings with a short sign of what it says. So we see a change, and keep no address. */
const signsOf = operation({
  label: "records.signsOf",
  input: z.object({ settings: partsShape }),
  run: (_, { input: { settings } }) => {
    const signs: [string, string][] = [];
    const walk = (path: string, value: unknown, deep: number) => {
      const parts = partsShape.safeParse(value);
      if (parts.success && deep < 3) {
        for (const [name, part] of Object.entries(parts.data)) {
          walk(path ? `${path}.${name}` : name, part, deep + 1);
        }
        return;
      }
      const hash = new Bun.CryptoHasher("sha256").update(JSON.stringify(value) ?? "");
      signs.push([path, hash.digest("hex").slice(0, 16)]);
    };
    walk("", settings, 0);
    return Object.fromEntries(signs);
  },
});

const signsShape = z.record(z.string(), z.string());

/** At a start: which rules of the settings are other ones now? The first time there is nothing to say. */
const compare = operation({
  label: "records.compare",
  input: z.object({ server: z.string(), settings: partsShape }),
  depends: { changePaper, signsOf, keep },
  run: async ({ changePaper, signsOf, keep }, { input: { server, settings }, clock }) => {
    const now = signsOf.run({ input: { settings } });
    let was: z.infer<typeof signsShape> | undefined;
    const change = (text?: string) => {
      was = text === undefined ? undefined : signsShape.parse(JSON.parse(text));
      return JSON.stringify(now);
    };
    await changePaper.run({ input: { name: `rules-${server}`, change } });
    if (!was) return;

    const before = was;
    const names = [...new Set([...Object.keys(before), ...Object.keys(now)])];
    const at = clock.currentTimeMillis();
    const more = names
      .filter((name) => before[name] !== now[name])
      .map((name): Recorded => ({
        kind: "rule",
        what: `turnyard.json: ${name}`,
        at,
        last: at,
        times: 1,
      }));
    if (more.length) await keep.run({ input: { more } });
  },
});

export const records = capsule({
  label: "records",
  config: { book: bookSlot.required },
  exports: { write, use, last, compare },
  hooks: {
    async start({ next, settle, closing, clock, defer }) {
      await next();
      const works = { role: "worker", explain: "Writes down who used a key" } as const;
      const loop = async () => {
        while (!closing.aborted) {
          await clock.sleep(EACH, closing).catch(() => undefined);
          await settle(writeUses, {}, works);
        }
      };
      const looping = loop();
      defer(async () => {
        await looping;
      });
    },
  },
});
