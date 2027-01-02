import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// The swap. On the way out, the stand-in becomes the real text. On the way back, the real text becomes the
// stand-in again: a service can say in its answer what it got.

export const pairShape = z.object({ standIn: z.string(), real: z.string() });

export type Pair = z.infer<typeof pairShape>;

/** How a text stands in the place around it. */
const WAYS = ["plain", "url", "json"] as const;

export const wayShape = z.enum(WAYS);

const inWay = operation({
  label: "secrets.inWay",
  input: z.object({ text: z.string(), way: wayShape }),
  run: (_, { input: { text, way } }) => {
    switch (way) {
      case "plain":
        return text;
      case "url":
        return encodeURIComponent(text);
      case "json":
        return JSON.stringify(text).slice(1, -1);
    }
  },
});

/** The real text in the place of each stand-in. */
export const swapIn = operation({
  label: "secrets.swapIn",
  input: z.object({ text: z.string(), pairs: z.array(pairShape), way: wayShape }),
  depends: { inWay },
  run: ({ inWay }, { input: { text, pairs, way } }) =>
    pairs.reduce((all, { standIn, real }) => {
      // As a function, because "$" has a meaning in a text there.
      const is = inWay.run({ input: { text: real, way } });
      return all.replaceAll(standIn, () => is);
    }, text),
});

const BASIC = /^basic +([a-z0-9+/=_-]+)$/i;

/** The same in a header. A name with a password stands there in base64. */
export const swapHeader = operation({
  label: "secrets.swapHeader",
  input: z.object({ text: z.string(), pairs: z.array(pairShape) }),
  depends: { swapIn },
  run: ({ swapIn }, { input: { text, pairs } }) => {
    const [, closed] = BASIC.exec(text) ?? [];
    if (closed === undefined) return swapIn.run({ input: { text, pairs, way: "plain" } });

    const open = Buffer.from(closed, "base64").toString();
    const real = swapIn.run({ input: { text: open, pairs, way: "plain" } });
    return real === open ? text : `Basic ${Buffer.from(real).toString("base64")}`;
  },
});

/** In base64, with no end: it can stand inside of a longer one. */
const inBase = operation({
  label: "secrets.inBase",
  input: z.object({ text: z.string() }),
  run: (_, { input: { text } }) => Buffer.from(text).toString("base64").replace(/=+$/, ""),
});

/** The closed part of such a header. */
const bareOf = operation({
  label: "secrets.bareOf",
  input: z.object({ text: z.string() }),
  run: (_, { input: { text } }) => text.replace(/^basic +/i, "").replace(/=+$/, ""),
});

/** Each form of the real texts that a service could send back, the longest first. `sent`: headers that
 * changed on the way out. */
export const marksOf = operation({
  label: "secrets.marksOf",
  input: z.object({
    pairs: z.array(pairShape),
    sent: z.array(z.object({ was: z.string(), is: z.string() })),
  }),
  depends: { inWay, inBase, bareOf },
  run: ({ inWay, inBase, bareOf }, { input: { pairs, sent } }) => {
    const all = new Map<string, string>();
    for (const { was, is } of sent) {
      all.set(bareOf.run({ input: { text: is } }), bareOf.run({ input: { text: was } }));
    }
    for (const { standIn, real } of pairs) {
      all.set(inBase.run({ input: { text: real } }), inBase.run({ input: { text: standIn } }));
      for (const way of WAYS) all.set(inWay.run({ input: { text: real, way } }), standIn);
    }
    return [...all].toSorted(([a], [b]) => b.length - a.length);
  },
});

export type Marks = readonly (readonly [string, string])[];

const marksShape = z.custom<Marks>();

/** The stand-in in the place of each real text. */
export const hide = operation({
  label: "secrets.hide",
  input: z.object({ text: z.string(), marks: marksShape }),
  run: (_, { input: { text, marks } }) =>
    marks.reduce((all, [real, standIn]) => all.replaceAll(real, standIn), text),
});

/** So many last characters can be the start of a real text. The rest of it comes in the next piece. */
const openEnd = operation({
  label: "secrets.openEnd",
  input: z.object({ text: z.string(), marks: marksShape }),
  run: (_, { input: { text, marks } }) => {
    const sizes = marks.map(([real]) => {
      let size = Math.min(real.length - 1, text.length);
      while (size > 0 && !text.endsWith(real.slice(0, size))) size -= 1;
      return size;
    });
    return Math.max(0, ...sizes);
  },
});

/** The same for an answer that comes in pieces. It holds back only what can still become a real text. */
export const hideAll = operation({
  label: "secrets.hideAll",
  input: z.object({ body: z.custom<ReadableStream<Uint8Array>>(), marks: marksShape }),
  depends: { hide, openEnd },
  run: async function* ({ hide, openEnd }, { input: { body, marks } }) {
    // One character for each byte, so a picture comes through as it is.
    let rest = "";
    for await (const bytes of body) {
      const text = hide.run({
        input: { text: rest + Buffer.from(bytes).toString("latin1"), marks },
      });
      const end = text.length - openEnd.run({ input: { text, marks } });
      rest = text.slice(end);
      if (end > 0) yield new Uint8Array(Buffer.from(text.slice(0, end), "latin1"));
    }
    if (rest) yield new Uint8Array(Buffer.from(rest, "latin1"));
  },
});
