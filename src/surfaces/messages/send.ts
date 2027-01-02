import { buildPushPayload } from "@block65/webcrypto-web-push";
import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Box, Kept } from "./kept";

// One message to one phone, the way that browsers know: Web Push. Only the phone can open it. The
// server of its maker sees when a message comes, and not what it says.

/** Only a start file has the network. */
export const wire = tag<typeof fetch>({ label: "messages.wire" });
/** The address of this server. The maker of the phone wants to know who sends. */
export const url = tag<string>({ label: "messages.url" });

/** What the phone shows. */
export type Note = {
  /** The same one twice shows once. */
  readonly id: string;
  /** What a tap opens: this thread, or this path of the page. None: the list. */
  readonly thread?: string;
  readonly path?: string;
  readonly title: string;
  readonly text: string;
};

/** How long a message waits for a phone that is off, in seconds. */
const WAITS = 24 * 3600;

/** The maker takes a name of 32 letters. A newer message with this name takes the old one's place. */
const topicOf = operation({
  label: "messages.topicOf",
  input: z.string(),
  run: (_, { input }) =>
    new Bun.CryptoHasher("sha256").update(input).digest("base64url").slice(0, 32),
});

/** `gone`: this phone wants no more. `later`: try again. `no`: it does not help to try again. */
export type Sent = "sent" | "gone" | "later" | "no";

/** What an answer of the maker means. None: it did not answer. */
const meaningOf = operation({
  label: "messages.meaningOf",
  input: z.object({ status: z.optional(z.number()) }),
  run: (_, { input: { status = 503 } }): Sent => {
    if (status < 300) return "sent";
    if (status === 404 || status === 410) return "gone";
    return status === 429 || status >= 500 ? "later" : "no";
  },
});

export const sendNote = operation({
  label: "messages.sendNote",
  input: z.object({
    box: z.custom<Box>(),
    key: z.custom<Kept["key"]>(),
    note: z.custom<Note>(),
  }),
  depends: { wire: wire.required, url: url.required, topicOf, meaningOf },
  run: async (
    { wire, url, topicOf, meaningOf },
    { input: { box, key, note }, signal, log },
  ): Promise<Sent> => {
    const { endpoint, keys } = box;
    const topic = topicOf.run({ input: note.thread ?? note.path ?? "" });
    const call = await buildPushPayload(
      { data: note, options: { ttl: WAITS, urgency: "high", topic } },
      { endpoint, expirationTime: null, keys },
      { subject: url, publicKey: key.open, privateKey: key.secret },
    );
    const got = await wire(endpoint, { ...call, redirect: "error", signal }).catch(() => undefined);
    await got?.body?.cancel();

    const sent = meaningOf.run({ input: { status: got?.status } });
    if (sent !== "sent") log.warn("messages: a phone did not get one", { sent });
    return sent;
  },
});
