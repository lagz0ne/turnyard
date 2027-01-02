import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { headOf, packed } from "@/host/frames";
import type { Caller } from "@/host/wishes";
import { requestShape, type Sent, sendSlot } from "@/secrets/shapes";

import { SENT } from "./contract";

// The server's side of a request with a secret in it. It comes from a machine with the stand-in, and the
// real text goes in here. The machine never gets it.

/** The head of the request in JSON, with its length before it. Then its body. */
const openRequest = operation({
  label: "link.openRequest",
  input: z.object({ bytes: z.custom<Uint8Array<ArrayBuffer>>() }),
  run: (_, { input: { bytes } }) => {
    const size = Buffer.from(bytes.subarray(0, 4)).readUInt32BE();
    const head = new TextDecoder().decode(bytes.subarray(4, 4 + size));
    return { ...requestShape.parse(JSON.parse(head)), body: bytes.slice(4 + size) };
  },
});

/** The answer with what it is: of the service, or our question. */
const marked = operation({
  label: "link.markSent",
  input: z.object({ sent: z.custom<Sent>() }),
  run: (_, { input: { sent } }) => {
    const answer = sent.kind === "ask" ? Response.json(sent) : sent.got;
    answer.headers.set(SENT, sent.kind);
    return answer;
  },
});

const answerOf = operation({
  label: "link.answerOfRequest",
  input: z.object({
    who: z.custom<Caller>(),
    bytes: z.custom<Uint8Array<ArrayBuffer>>(),
    until: z.instanceof(AbortSignal),
  }),
  depends: { openRequest, send: sendSlot.required, marked, headOf },
  run: async function* (deps, { input: { who, bytes, until } }) {
    const asked = deps.openRequest.run({ input: { bytes } });
    const sent = await deps.send.run({ input: { ...asked, who, until } });
    const answer = deps.marked.run({ input: { sent } });
    yield deps.headOf.run({ input: { answer } });
    if (answer.body) yield* answer.body;
  },
});

/** One request of a thread that works on this machine. */
export const callSecret = operation({
  label: "link.callSecret",
  input: z.object({
    request: z.instanceof(Request),
    who: z.custom<Caller>(),
    over: z.instanceof(AbortSignal),
  }),
  depends: { answerOf, packed },
  run: async ({ answerOf, packed }, { input: { request, who, over } }) => {
    // All of it, before the first piece of the answer goes out.
    const bytes = await request.bytes();
    const left = new AbortController();
    const until = AbortSignal.any([request.signal, left.signal, over]);
    const from = answerOf.run({ input: { who, bytes, until } });
    return new Response(packed.run({ input: { from, left } }), {
      headers: { "content-type": "application/octet-stream", "cache-control": "no-cache" },
    });
  },
});
