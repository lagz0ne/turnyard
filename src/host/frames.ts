import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// An answer of a model, on its way from the gate at the server to a machine. A model can be silent for
// minutes, and a proxy between the two ends a silent call. So each piece has its length before it, and
// an empty piece says: still here. The first piece is the status with the headers, and the last one says
// that this was all. Without it the answer broke.

const headShape = z.object({
  status: z.number(),
  headers: z.record(z.string(), z.string()),
  /** Each has its own line. */
  cookies: z._default(z.array(z.string()), []),
});

/** An answer with one of these has no body at all. */
const BARE = [204, 205, 304];

/** A call says something at least this often. */
const PULSE = 15_000;

/** The length of the last piece. */
const LAST = 0xff_ff_ff_ff;

const empty = new Uint8Array();

/** The bytes of an answer, with its head first. */
export const headOf = operation({
  label: "frames.headOf",
  input: z.object({ answer: z.instanceof(Response) }),
  run: (_, { input: { answer } }) => {
    const { "set-cookie": _cookie, ...headers } = Object.fromEntries(answer.headers);
    const cookies = answer.headers.getSetCookie();
    return new TextEncoder().encode(JSON.stringify({ status: answer.status, headers, cookies }));
  },
});

/** What one side says, in pieces. It says something also while there is nothing. */
export const packed = operation({
  label: "frames.packed",
  input: z.object({
    from: z.custom<AsyncGenerator<Uint8Array, void>>(),
    left: z.instanceof(AbortController),
  }),
  run: (_, { input: { from, left }, clock }) => {
    let next = from.next();

    return new ReadableStream<Uint8Array>({
      async pull(out) {
        const say = (bytes: Uint8Array, size = bytes.length) => {
          const length = Buffer.alloc(4);
          length.writeUInt32BE(size);
          out.enqueue(Buffer.concat([length, bytes]));
        };

        const quiet = new AbortController();
        const pulse = clock.sleep(PULSE, quiet.signal).then(
          () => "pulse" as const,
          () => "pulse" as const,
        );
        // With no last piece, the other side knows that it broke.
        const broke = next.catch(() => "broke" as const);
        const got = await Promise.race([broke, pulse]);
        quiet.abort();
        if (got === "broke") return out.close();
        if (got === "pulse") return say(empty);
        if (got.done) {
          say(empty, LAST);
          return out.close();
        }

        next = from.next();
        say(got.value);
      },
      cancel: () => left.abort(),
    });
  },
});

/** The answer again, from its pieces. */
export const unpacked = operation({
  label: "frames.unpacked",
  input: z.object({ body: z.custom<ReadableStream<Uint8Array>>() }),
  run: async (_, { input: { body } }) => {
    const reader = body.getReader();
    let rest: Uint8Array = empty;

    const take = async (size: number) => {
      const parts = [rest];
      let has = rest.length;
      while (has < size) {
        const { done, value } = await reader.read();
        if (done) throw new Error("The answer of the gate broke.");
        parts.push(value);
        has += value.length;
      }

      const all = Buffer.concat(parts);
      rest = all.subarray(size);
      return all.subarray(0, size);
    };

    /** None: it was the last one. */
    const piece = async () => {
      for (;;) {
        const length = (await take(4)).readUInt32BE();
        if (length === LAST) return undefined;
        if (length > 0) return take(length);
      }
    };

    const head = await piece();

    const { status, headers: all, cookies } = headShape.parse(JSON.parse(String(head)));
    const headers = new Headers(all);
    for (const cookie of cookies) headers.append("set-cookie", cookie);
    if (BARE.includes(status)) {
      await reader.cancel();
      return new Response(null, { status, headers });
    }

    const words = new ReadableStream<Uint8Array>({
      async pull(out) {
        const bytes = await piece();
        if (bytes) out.enqueue(bytes);
        else out.close();
      },
      cancel: () => reader.cancel(),
    });
    return new Response(words, { status, headers });
  },
});
