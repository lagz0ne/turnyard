import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Line } from "@/thread/shapes";

import type { Hook } from "./kept";

// One call to a program, as https://www.standardwebhooks.com says it. The receiver checks the
// signature with a library that it has already.

/** Only a start file has the network. */
export const wire = tag<typeof fetch>({ label: "webhooks.wire" });

/** A receiver has this long to answer. */
const PATIENCE = 20_000;

/** What a program hears of a line. */
export const eventOf = operation({
  label: "webhooks.eventOf",
  input: z.object({ thread: z.string(), line: z.custom<Line>() }),
  run: (_, { input: { thread, line } }) => {
    const { n, body } = line;
    if (body.kind === "question") {
      const { id, ask, choices } = body.question;
      return {
        want: "question",
        type: "thread.question",
        data: { thread, line: n, question: id, ask, choices },
      } as const;
    }

    if (body.kind !== "close") return undefined;
    const { task, end, text } = body;
    return { want: "end", type: "task.end", data: { thread, line: n, task, end, text } } as const;
  },
});

/** The secret is "whsec_" and 32 bytes as base64. */
const sign = operation({
  label: "webhooks.sign",
  input: z.object({ secret: z.string(), words: z.string() }),
  run: (_, { input: { secret, words } }) => {
    const bytes = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
    return `v1,${new Bun.CryptoHasher("sha256", bytes).update(words).digest("base64")}`;
  },
});

/** `gone`: it wants no more. `later`: try again, and after this time when it said one. */
export type Answer =
  | { readonly kind: "sent" }
  | { readonly kind: "gone" }
  | { readonly kind: "later"; readonly after: number };

/** The seconds that a busy receiver asks for. */
const afterOf = operation({
  label: "webhooks.afterOf",
  input: z.custom<Headers | undefined>(),
  run: (_, { input }) => {
    const seconds = Number(input?.get("retry-after"));
    return Number.isFinite(seconds) ? seconds * 1000 : 0;
  },
});

export const callHook = operation({
  label: "webhooks.callHook",
  input: z.object({ hook: z.custom<Hook>(), line: z.custom<Line>(), event: z.custom<object>() }),
  depends: { wire: wire.required, sign, afterOf },
  run: async (
    { wire, sign, afterOf },
    { input: { hook, line, event }, clock, signal },
  ): Promise<Answer> => {
    const body = JSON.stringify(event);
    // The same line has the same id, so the receiver knows one that comes twice.
    const id = `msg_${hook.id}_${line.n}`;
    const time = String(Math.floor(clock.currentTimeMillis() / 1000));
    const late = new AbortController();
    const answered = new AbortController();
    const wait = clock.sleep(PATIENCE, answered.signal).then(
      () => late.abort(),
      () => undefined,
    );
    const got = await wire(hook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": time,
        "webhook-signature": sign.run({
          input: { secret: hook.secret, words: `${id}.${time}.${body}` },
        }),
      },
      body,
      // Another address is not one that you allowed.
      redirect: "manual",
      signal: AbortSignal.any([late.signal, signal]),
    }).catch(() => undefined);
    answered.abort();
    await wait;
    await got?.body?.cancel();

    if (got?.ok) return { kind: "sent" };
    if (got?.status === 410) return { kind: "gone" };
    return { kind: "later", after: afterOf.run({ input: got?.headers }) };
  },
});
