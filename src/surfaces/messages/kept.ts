import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";
import { mailboxShape } from "@/surfaces/mailbox";

// What the messages need to know after a stop: our key, the phones that want them, and the last
// line of each thread that you were told.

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
  depends: { book: bookSlot.required },
  run: async ({ book }): Promise<Kept | undefined> => {
    const text = await book.read("messages");
    return text === undefined ? undefined : keptShape.parse(JSON.parse(text));
  },
});

/** Changes what is kept, and answers it. The first time makes the key. */
export const changeKept = operation({
  label: "messages.changeKept",
  input: z.object({ change: z.optional(z.custom<(kept: Kept) => Kept>()) }),
  depends: { changePaper, makeKey },
  run: async ({ changePaper, makeKey }, { input: { change } }): Promise<Kept> => {
    const text = await changePaper.run({
      input: {
        name: "messages",
        change: async (text) => {
          if (text !== undefined && !change) return text;
          const had =
            text === undefined
              ? { key: await makeKey.run(), boxes: [], told: {} }
              : keptShape.parse(JSON.parse(text));
          return JSON.stringify(change ? change(had) : had);
        },
      },
    });
    return keptShape.parse(JSON.parse(text));
  },
});
