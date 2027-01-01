import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { mailboxShape } from "@/surfaces/mailbox";

// What the messages need to know after a stop: our key, the phones that want them, and the last
// line of each thread that you were told.

export const file = tag<string>({ label: "messages.file" });

const keptShape = z.object({
  /** It shows to the maker of the phone that a message is from this server. */
  key: z.object({ open: z.string(), secret: z.string() }),
  /** `phone` is its sign-in, and `at` is when it asked for messages. */
  boxes: z.array(z.object({ ...mailboxShape.shape, phone: z.string(), at: z.number() })),
  told: z.record(z.string(), z.number()),
});

export type Kept = z.infer<typeof keptShape>;

export type Box = Kept["boxes"][number];

const makeKey = operation({
  label: "messages.makeKey",
  run: async () => {
    const curve = { name: "ECDSA", namedCurve: "P-256" };
    const { publicKey, privateKey } = await crypto.subtle.generateKey(curve, true, ["sign"]);
    const open = Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64url");
    const { d = "" } = await crypto.subtle.exportKey("jwk", privateKey);
    return { open, secret: d };
  },
});

/** None: nobody asked for messages yet. */
export const readKept = operation({
  label: "messages.readKept",
  depends: { file: file.required },
  run: async ({ file }): Promise<Kept | undefined> => {
    const text = await readFile(file, "utf8").catch(() => undefined);
    return text === undefined ? undefined : keptShape.parse(JSON.parse(text));
  },
});

/** One change at a time, or the second one would lose the first. */
const turns = resource({ label: "messages.turns", factory: () => ({ last: Promise.resolve() }) });

/** Changes what is kept, and answers it. The first time makes the key. */
export const changeKept = operation({
  label: "messages.changeKept",
  input: z.object({ change: z.optional(z.custom<(kept: Kept) => Kept>()) }),
  depends: { file: file.required, readKept, makeKey, turns },
  run: async ({ file, readKept, makeKey, turns }, { input: { change }, random }) => {
    const mine = turns.last.then(async () => {
      const had = await readKept.run();
      const start = had ?? { key: await makeKey.run(), boxes: [], told: {} };
      const next = change ? change(start) : start;
      if (next === had) return had;

      const half = join(dirname(file), `.${random.uuid()}`);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(half, JSON.stringify(next), { mode: 0o600 });
      await rename(half, file);
      return next;
    });
    turns.last = mine.then(
      () => undefined,
      () => undefined,
    );
    return mine;
  },
});
