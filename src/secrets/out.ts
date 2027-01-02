import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Asked } from "./shapes";
import { hide, hideAll, marksOf, type Pair, swapHeader, swapIn } from "./swap";

// One request with a secret in it, from our server to its address.

export type Wire = (url: string, init: RequestInit) => Promise<Response>;

/** `fetch`, or a test. */
export const wireTag = tag<Wire>({ label: "secrets.wire" });

type Known = Pair & { readonly name: string; readonly isOpen: boolean };

/** What goes out, and the secrets that are in it. */
type Filled = {
  readonly names: readonly string[];
  readonly path: string;
  readonly headers: [string, string][];
  readonly body: Uint8Array<ArrayBuffer>;
  readonly sent: { was: string; is: string }[];
};

/** These belong to one connection, and ours is another one. */
const OWN =
  /^(connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|expect|host|content-length|accept-encoding)$/;

/** And `fetch` opened the answer already. */
const OPENED = /^(connection|keep-alive|transfer-encoding|content-length|content-encoding)$/;

/** How a text stands in a body of this type. */
const wayOf = operation({
  label: "secrets.wayOf",
  input: z.object({ type: z.string() }),
  run: (_, { input: { type } }) => {
    if (type.includes("json")) return "json" as const;
    return type.includes("urlencoded") ? ("url" as const) : ("plain" as const);
  },
});

/** The real texts in the place of their stand-ins. */
const fill = operation({
  label: "secrets.fill",
  input: z.object({ asked: z.custom<Asked>(), pairs: z.custom<readonly Known[]>() }),
  depends: { swapIn, swapHeader, wayOf },
  run: ({ swapIn, swapHeader, wayOf }, { input: { asked, pairs } }): Filled => {
    const all = [...pairs];
    const own = asked.headers.filter(([name]) => !OWN.test(name.toLowerCase()));
    const headers = own.map(([name, text]): [string, string] => [
      name,
      swapHeader.run({ input: { text, pairs: all } }),
    ]);
    const type = own.find(([name]) => name.toLowerCase() === "content-type")?.[1] ?? "";

    const text = Buffer.from(asked.body).toString("latin1");
    const way = wayOf.run({ input: { type } });
    const body = swapIn.run({ input: { text, pairs: all, way } });

    return {
      names: pairs.map(({ name }) => name),
      path: swapIn.run({ input: { text: asked.path, pairs: all, way: "url" } }),
      headers,
      body: body === text ? asked.body : new Uint8Array(Buffer.from(body, "latin1")),
      sent: own.flatMap(([, was], i) => {
        const is = headers[i]?.[1] ?? was;
        return /^basic /i.test(was) && is !== was ? [{ was, is }] : [];
      }),
    };
  },
});

/** The stand-ins that are in this request. */
const inRequest = operation({
  label: "secrets.inRequest",
  input: z.object({ asked: z.custom<Asked>(), known: z.custom<readonly Known[]>() }),
  run: (_, { input: { asked, known } }) => {
    const headers = asked.headers.map(([, text]) =>
      /^basic /i.test(text) ? Buffer.from(text.slice(6), "base64").toString() : text,
    );
    const words = [asked.path, ...headers, Buffer.from(asked.body).toString("latin1")];
    return known.filter(({ standIn }) => words.some((text) => text.includes(standIn)));
  },
});

/** Our own answer, for the program that asked. */
const noAnswer = operation({
  label: "secrets.noAnswer",
  input: z.object({ status: z.number(), why: z.string() }),
  run: (_, { input: { status, why } }) => Response.json({ error: `Turnyard: ${why}` }, { status }),
});

/** The answer, as the program of the agent gets it. */
const shownAnswer = operation({
  label: "secrets.shownAnswer",
  input: z.object({
    got: z.instanceof(Response),
    known: z.custom<readonly Known[]>(),
    sent: z.custom<Filled["sent"]>(),
  }),
  depends: { marksOf, hide, hideAll },
  run: ({ marksOf, hide, hideAll }, { input: { got, known, sent } }) => {
    const marks = marksOf.run({ input: { pairs: [...known], sent: [...sent] } });
    const headers = new Headers();
    for (const [name, text] of got.headers) {
      if (!OPENED.test(name)) headers.append(name, hide.run({ input: { text, marks } }));
    }
    if (!got.body) return new Response(null, { status: got.status, headers });

    const words = hideAll.run({ input: { body: got.body, marks } });
    const answer = new ReadableStream<Uint8Array>({
      pull: async (out) => {
        const { done, value } = await words.next();
        if (done) out.close();
        else out.enqueue(value);
      },
      cancel: () => void words.return(),
    });
    return new Response(answer, { status: got.status, headers });
  },
});

export type Out =
  | { readonly kind: "got"; readonly got: Response; readonly names: readonly string[] }
  /** You did not say yes to this one yet. Nothing went out. */
  | { readonly kind: "closed"; readonly name: string };

/** `known`: the secrets of this address. */
export const sendOut = operation({
  label: "secrets.sendOut",
  input: z.custom<Asked & { readonly known: readonly Known[] }>(),
  depends: { wire: wireTag.required, inRequest, fill, noAnswer, shownAnswer },
  run: async (deps, { input: { known, ...asked } }): Promise<Out> => {
    const { wire, inRequest, fill, noAnswer, shownAnswer } = deps;
    const { host, method, until } = asked;
    const pairs = inRequest.run({ input: { asked, known } });
    const closed = pairs.find(({ isOpen }) => !isOpen);
    if (closed) return { kind: "closed", name: closed.name };

    const { names, path, headers, body, sent } = fill.run({ input: { asked, pairs } });
    const url = `https://${host}${path}`;
    if (!path.startsWith("/") || !URL.canParse(url)) {
      const got = noAnswer.run({ input: { status: 400, why: "This is not a path." } });
      return { kind: "got", got, names: [] };
    }

    const isBare = method === "GET" || method === "HEAD";
    const init = { method, headers, redirect: "manual", signal: until } as const;
    // Its own words can have the address in them, and so the secret. They go nowhere.
    const got = await wire(url, isBare ? init : { ...init, body }).catch(() => undefined);
    if (!got) {
      const why = `${host} did not answer.`;
      return { kind: "got", got: noAnswer.run({ input: { status: 502, why } }), names };
    }
    return { kind: "got", got: shownAnswer.run({ input: { got, known, sent } }), names };
  },
});
