import { capsule, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";

// A key for a program, such as your CI. It says what the program may do, and you can take it back.
// We keep only its hash. Your own key, in the folder of the server, may do all.

/** To answer is to say yes for you. So it is a right of its own. */
export const rightShape = z.enum(["send", "read", "answer"]);

export type Right = z.infer<typeof rightShape>;

/** What a call needs. `own`: only your own key. */
export type Need = Right | "own";

const keptShape = z.array(
  z.object({
    name: z.string(),
    may: z.array(rightShape),
    at: z.number(),
    hash: z.string(),
  }),
);

type Kept = z.infer<typeof keptShape>;

/** A program that has a key. */
export type Program = Omit<Kept[number], "hash">;

const hashOf = operation({
  label: "programs.hashOf",
  input: z.string(),
  run: (_, { input }) => new Bun.CryptoHasher("sha256").update(input).digest("hex"),
});

const all = operation({
  label: "programs.all",
  depends: { book: bookSlot.required },
  run: async ({ book }) => keptShape.parse(JSON.parse((await book.read("keys")) ?? "[]")),
});

/** Only now you see the key. The same name gets a new one, and the old one ends. */
const add = operation({
  label: "programs.add",
  input: z.object({ name: z.string(), may: z.array(rightShape) }),
  depends: { changePaper, hashOf, record: recordSlot.required },
  run: async ({ changePaper, hashOf, record }, { input: { name, may }, clock }) => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const key = `turnyard_${Buffer.from(bytes).toString("base64url")}`;
    const one = { name, may, at: clock.currentTimeMillis(), hash: hashOf.run({ input: key }) };
    await changePaper.run({
      input: {
        name: "keys",
        change: (text = "[]") => {
          const others = keptShape.parse(JSON.parse(text)).filter((had) => had.name !== name);
          return JSON.stringify([...others, one]);
        },
      },
    });

    const what = `"${name}" got a key: ${may.join(", ")}`;
    await record.run({ input: { fact: { kind: "rule", what } } });
    return key;
  },
});

const list = operation({
  label: "programs.list",
  depends: { all },
  run: async ({ all }): Promise<readonly Program[]> =>
    (await all.run()).map(({ name, may, at }) => ({ name, may, at })),
});

const remove = operation({
  label: "programs.remove",
  input: z.object({ name: z.string() }),
  depends: { all, changePaper, record: recordSlot.required },
  run: async ({ all, changePaper, record }, { input: { name } }) => {
    if (!(await all.run()).some((one) => one.name === name)) return false;

    await changePaper.run({
      input: {
        name: "keys",
        change: (text = "[]") =>
          JSON.stringify(keptShape.parse(JSON.parse(text)).filter((one) => one.name !== name)),
      },
    });
    const what = `The key of "${name}" ended`;
    await record.run({ input: { fact: { kind: "rule", what } } });
    return true;
  },
});

/** Whose key it is. None: nobody's. */
const who = operation({
  label: "programs.who",
  input: z.object({ key: z.string() }),
  depends: { all, hashOf },
  run: async ({ all, hashOf }, { input: { key } }): Promise<Program | undefined> => {
    const hash = hashOf.run({ input: key });
    return (await all.run()).find((one) => one.hash === hash);
  },
});

export const programs = capsule({
  label: "programs",
  config: { book: bookSlot.required, record: recordSlot.required },
  exports: { add, list, remove, who },
});
