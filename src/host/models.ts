import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { limitsSlot } from "@/stores/slots";

import type { Coder, SignIn } from "./accounts";
import { unpacked } from "./frames";
import type { Word } from "./payers";

// The calls to the models. Each one names its account. Here it gets the sign-in, and it waits when the
// account has as many calls at once as you allow.

/** Where the model calls of each agent go. A ChatGPT plan has a place of its own. */
const providers = tag<Readonly<Record<Coder | "chatgpt", string>>>({ label: "models.providers" });

/** How it calls the provider. Only a start file has the network. */
const wire = tag<typeof fetch>({ label: "models.wire" });

const signInSlot = tag<Operation.Handle<Promise<SignIn>, { name: string }>>({
  label: "models.signIn",
});

/** Hears what the provider says about an account. */
const newsSlot = tag<
  Operation.Handle<Promise<void>, { account: string; signIn: SignIn; word: Word }>
>({ label: "models.news" });

/** What you decide for an account, in `turnyard.json`. */
export const accountShape = z
  .strictObject({
    /** So many model calls at once, from all machines together. None: no limit. */
    calls: z.optional(z.int().check(z.minimum(1))),
    /** It pays only for these models. None: for each one that its provider has. */
    models: z.optional(z.array(z.string()).check(z.minLength(1))),
  })
  .check(
    z.refine(({ calls, models }) => calls !== undefined || models !== undefined, {
      error: 'It needs "calls" or "models".',
    }),
  );

export type Limits = Readonly<Record<string, z.infer<typeof accountShape>>>;

const accounts = tag<Limits>({
  label: "models.accounts",
});

/** The header that names the account, from a machine to the gate at the server. */
export const ACCOUNT = "x-turnyard-account";

/** A place that nobody keeps is free again after this time. */
const KEPT = 20_000;
/** Then it says again that it has the place. */
const AGAIN = 7_000;
/** It looks again for a place that another server gave back. */
const LOOK = 500;
/** An agent gives up after some minutes. It hears before that to come back later. */
const PATIENCE = 4 * 60_000;

/** An agent needs only these. With them it cannot read or change the account. */
const paths = {
  claude: ["/v1/messages", "/v1/messages/count_tokens"],
  codex: ["/v1/responses", "/v1/chat/completions"],
};

/** These are about one connection, or they are the sign-in, so they do not go on. */
const own = [
  "accept-encoding",
  "authorization",
  "connection",
  "content-length",
  "cookie",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "transfer-encoding",
  "x-api-key",
  ACCOUNT,
];

/** The places of each account with a limit. The calls of one server wait in one line. */
const places = resource({
  label: "models.places",
  depends: { accounts: accounts.optional, limits: limitsSlot.required },
  factory: ({ accounts: given, limits }, { clock }) => {
    const accounts = given.present ? given.value : {};
    const lines = new Map<string, Promise<unknown>>();
    /** Who is the first in each line. */
    const firsts = new Map<string, AbortController>();

    const isMine = (at: { name: string; who: string; most: number }) =>
      limits.take({ ...at, until: clock.currentTimeMillis() + KEPT });

    const wait = async (at: { name: string; who: string; most: number }, until: AbortSignal) => {
      for (;;) {
        until.throwIfAborted();
        const rung = new AbortController();
        firsts.set(at.name, rung);
        if (await isMine(at)) {
          if (!until.aborted) return;
          await limits.give({ name: at.name, who: at.who });
        }
        await clock.sleep(LOOK, AbortSignal.any([rung.signal, until])).catch(() => undefined);
      }
    };

    const keep = async (at: { name: string; who: string; most: number }, over: AbortSignal) => {
      while (!over.aborted) {
        await clock.sleep(AGAIN, over).catch(() => undefined);
        if (!over.aborted) await isMine(at).catch(() => undefined);
      }
    };

    return {
      /** Takes a place for one call. The answer gives it back. */
      take: async (account: string, until: AbortSignal) => {
        const most = Object.hasOwn(accounts, account) ? accounts[account]?.calls : undefined;
        if (most === undefined) return () => undefined;

        const at = { name: `calls ${account}`, who: crypto.randomUUID(), most };
        const mine = (lines.get(account) ?? Promise.resolve()).then(() => wait(at, until));
        lines.set(
          account,
          mine.catch(() => undefined),
        );
        // The ones before it can wait longer than it does.
        await Promise.race([
          mine,
          new Promise<never>((_, reject) => {
            if (until.aborted) reject(until.reason);
            until.addEventListener("abort", () => reject(until.reason), { once: true });
          }),
        ]);

        const over = new AbortController();
        void keep(at, over.signal);
        return () => {
          if (over.signal.aborted) return;
          over.abort();
          void limits.give({ name: at.name, who: at.who }).then(
            () => firsts.get(at.name)?.abort(),
            () => undefined,
          );
        };
      },
    };
  },
});

/** Where a model call goes. None: it is something else, and the gate has only model calls. */
const placeOf = operation({
  label: "models.placeOf",
  input: z.object({ method: z.string(), path: z.string(), agent: z.custom<Coder>() }),
  run: (_, { input: { method, path, agent } }) => {
    // With a base, a full address in the call cannot send the sign-in to another place.
    const { pathname, search } = new URL(path, "http://gate");
    if (method !== "POST" || !paths[agent].includes(pathname)) return undefined;
    return pathname + search;
  },
});

/** Names the account before the model: a proxy then uses only that one. Nothing else changes. None:
 * the call names an account itself, and a container cannot choose one. */
const nameAccount = operation({
  label: "models.nameAccount",
  input: z.object({ body: z.instanceof(Uint8Array), as: z.string() }),
  run: (_, { input: { body, as } }) => {
    const call: unknown = JSON.parse(Buffer.from(body).toString());
    const { model } = z.looseObject({ model: z.string() }).parse(call);
    if (model.includes("/")) return undefined;
    return Buffer.from(JSON.stringify(Object.assign({}, call, { model: `${as}/${model}` })));
  },
});

const modelShape = z.looseObject({ model: z.string() });

/** Why this account does not pay for this call. None: it does. */
const whyNot = operation({
  label: "models.whyNot",
  input: z.object({ account: z.string(), body: z.instanceof(Uint8Array) }),
  depends: { accounts: accounts.optional },
  run: ({ accounts }, { input: { account, body } }) => {
    const all = accounts.present ? accounts.value : {};
    const only = Object.hasOwn(all, account) ? all[account]?.models : undefined;
    if (!only) return undefined;

    const { model } = modelShape.parse(JSON.parse(Buffer.from(body).toString()));
    if (only.includes(model)) return undefined;
    return `The account "${account}" pays only for ${only.join(", ")}, and not for ${model}.`;
  },
});

type Signed = {
  readonly to: string;
  readonly path: string;
  /** None: the call names an account, and it must not. */
  readonly body: Uint8Array<ArrayBuffer> | undefined;
  readonly header: Readonly<Record<string, string>>;
};

/** What the sign-in changes in a call. */
const signed = operation({
  label: "models.signed",
  input: z.object({
    signIn: z.custom<SignIn>(),
    body: z.custom<Uint8Array<ArrayBuffer>>(),
    path: z.string(),
  }),
  depends: { providers: providers.required, nameAccount },
  run: ({ providers, nameAccount }, { input: { signIn, body, path } }): Signed => {
    switch (signIn.kind) {
      case "key":
      case "plan": {
        const { kind, agent, token } = signIn;
        const own = kind === "key" && agent === "claude";
        const header: Signed["header"] = own
          ? { "x-api-key": token }
          : { authorization: `Bearer ${token}` };
        return { to: providers[agent], path, body, header };
      }
      case "chatgpt": {
        const { token, id } = signIn;
        const header = { authorization: `Bearer ${token}`, "chatgpt-account-id": id };
        return { to: providers.chatgpt, path: path.replace("/v1", ""), body, header };
      }
      case "proxy": {
        const { url: to, key, as } = signIn;
        const named = as === undefined ? body : nameAccount.run({ input: { body, as } });
        return { to, path, body: named, header: { authorization: `Bearer ${key}` } };
      }
      case "gate": {
        const { url, key, as } = signIn;
        const header = { authorization: `Bearer ${key}`, [ACCOUNT]: as };
        return { to: `${url}/gate`, path, body, header };
      }
    }
  },
});

const fullShape = z.object({ error: z.object({ resets_at: z.number() }) });

/** Until when a plan is full. Claude says it beside its words, and ChatGPT in them. None: it is
 * only too many calls at once. */
const fullUntil = operation({
  label: "models.fullUntil",
  input: z.object({ got: z.instanceof(Response) }),
  run: async (_, { input: { got } }) => {
    const { headers } = got;
    if (headers.get("anthropic-ratelimit-unified-status") === "rejected") {
      return Number(headers.get("anthropic-ratelimit-unified-reset") ?? 0) * 1000;
    }
    const words = await got
      .clone()
      .json()
      .catch(() => undefined);
    const known = fullShape.safeParse(words).data;
    return known && known.error.resets_at * 1000;
  },
});

type Heard = {
  /** What the answer says about the account. None: nothing. */
  readonly word?: Word | undefined;
  /** When the account has room again. 0: it has room, or nobody knows. None: nothing new. */
  readonly resets?: number | undefined;
};

/** The account has no room now. Its provider says for how long. */
const hearFull = operation({
  label: "models.hearFull",
  input: z.object({ got: z.instanceof(Response) }),
  depends: { fullUntil },
  run: async ({ fullUntil }, { input: { got }, clock }): Promise<Heard> => {
    const until = await fullUntil.run({ input: { got } });
    if (until !== undefined) return { word: { kind: "full", until }, resets: until };
    const wait = Number(got.headers.get("retry-after") ?? 0) * 1000;
    return { resets: wait > 0 ? clock.currentTimeMillis() + wait : 0 };
  },
});

/** Claude says 403 for a sign-in that someone took back. */
const TAKEN = /token has been revoked/;

const heardOf = operation({
  label: "models.heardOf",
  input: z.object({ got: z.instanceof(Response) }),
  depends: { hearFull },
  run: async ({ hearFull }, { input: { got } }): Promise<Heard> => {
    if (got.ok) return { word: { kind: "works" }, resets: 0 };
    switch (got.status) {
      case 401:
        return { word: { kind: "refused" } };
      case 403:
        return TAKEN.test(await got.clone().text()) ? { word: { kind: "refused" } } : {};
      case 429:
        return hearFull.run({ input: { got } });
      default:
        return {};
    }
  },
});

/** What the agent wrote beside its call, with the sign-in in place of the pass. */
const headersOf = operation({
  label: "models.headersOf",
  input: z.object({
    headers: z.custom<Readonly<Record<string, string | string[] | undefined>>>(),
    header: z.custom<Readonly<Record<string, string>>>(),
  }),
  run: (_, { input: { headers, header } }) => {
    const out = new Headers();
    for (const [name, value] of Object.entries(headers)) {
      if (typeof value === "string" && !own.includes(name)) out.set(name, value);
    }

    for (const [name, value] of Object.entries(header)) out.set(name, value);
    return out;
  },
});

/** A no of ours, as the providers say it. */
export const noAs = operation({
  label: "models.noAs",
  input: z.object({
    status: z.number(),
    why: z.string(),
    /** Seconds until the agent may ask again. None: never. */
    after: z.optional(z.number()),
  }),
  run: (_, { input: { status, why, after } }) =>
    Response.json(
      {
        type: "error",
        error: { type: after ? "overloaded_error" : "permission_error", message: why },
      },
      {
        status,
        headers: after
          ? { "retry-after": String(after), "x-should-retry": "true" }
          : { "x-should-retry": "false" },
      },
    ),
});

type Answer = {
  readonly got: Response;
  readonly resets?: number | undefined;
};

const sentShape = z.object({
  account: z.string(),
  body: z.custom<Uint8Array<ArrayBuffer>>(),
  path: z.string(),
  headers: z.custom<Readonly<Record<string, string | string[] | undefined>>>(),
  until: z.instanceof(AbortSignal),
});

/** One call to the provider, and what its answer says about the account. */
const callOnce = operation({
  label: "models.callOnce",
  input: z.extend(sentShape, { known: z.custom<SignIn>() }),
  depends: {
    wire: wire.required,
    news: newsSlot.optional,
    signed,
    headersOf,
    heardOf,
    noAs,
    unpacked,
  },
  run: async (deps, { input }): Promise<Answer> => {
    const { account, known, until } = input;
    const call = deps.signed.run({ input: { ...input, signIn: known } });
    const { body, header } = call;
    if (!body) {
      const why = "A call cannot name an account.";
      return { got: deps.noAs.run({ input: { status: 403, why } }) };
    }

    const headers = deps.headersOf.run({ input: { headers: input.headers, header } });
    // The sign-in goes to the provider only, never to an address that an answer names.
    const redirect = "manual";
    const url = call.to.replace(/\/$/, "") + call.path;
    const raw = await deps.wire(url, { method: "POST", headers, body, redirect, signal: until });
    const isPacked = known.kind === "gate" && raw.ok && raw.body;
    const got = isPacked ? await deps.unpacked.run({ input: { body: isPacked } }) : raw;

    const said = await deps.heardOf.settle({ input: { got } });
    const heard: Heard = said.status === "success" ? said.value : {};
    const { word, resets } = heard;
    if (word && deps.news.present) {
      await deps.news.value.settle({ input: { account, signIn: known, word } });
    }
    return { got, resets };
  },
});

/** Waits for a place, and no longer than an agent does. It answers how to give it back. None: it was
 * too long. */
const placeFor = operation({
  label: "models.placeFor",
  input: z.object({ account: z.string(), until: z.instanceof(AbortSignal) }),
  depends: { places },
  run: async ({ places }, { input: { account, until }, clock }) => {
    const late = new AbortController();
    const patient = new AbortController();
    void clock.sleep(PATIENCE, patient.signal).then(
      () => late.abort(),
      () => undefined,
    );
    try {
      return await places.take(account, AbortSignal.any([until, late.signal]));
    } catch (error) {
      if (late.signal.aborted) return undefined;
      throw error;
    } finally {
      patient.abort();
    }
  },
});

/** The same answer. Its end gives the place back. */
const withEnd = operation({
  label: "models.withEnd",
  input: z.object({ got: z.instanceof(Response), end: z.custom<() => void>() }),
  run: (_, { input: { got, end } }) => {
    const headers = new Headers(
      [...got.headers].filter(([name]) => !own.includes(name) && name !== "content-encoding"),
    );
    const reader = got.body?.getReader();
    if (!reader) {
      end();
      return new Response(null, { status: got.status, headers });
    }

    const words = new ReadableStream<Uint8Array>({
      async pull(out) {
        try {
          const { done, value } = await reader.read();
          if (!done) return out.enqueue(value);
          end();
          out.close();
        } catch (error) {
          end();
          throw error;
        }
      },
      cancel: () => {
        end();
        return reader.cancel();
      },
    });
    return new Response(words, { status: got.status, headers });
  },
});

/** Sends a call of an agent to its model, with the sign-in of this account. It waits for a place
 * first, when the account has a limit. */
const send = operation({
  label: "models.send",
  input: z.extend(sentShape, { agent: z.custom<Coder>(), method: z.string() }),
  depends: { signIn: signInSlot.required, whyNot, placeFor, placeOf, callOnce, withEnd, noAs },
  run: async (deps, { input: { agent, method, ...call } }): Promise<Answer> => {
    const { account, until } = call;
    const path = deps.placeOf.run({ input: { method, path: call.path, agent } });
    if (!path) {
      const why = "The gate has only model calls, Git and our tools.";
      return { got: deps.noAs.run({ input: { status: 403, why } }) };
    }

    const why = deps.whyNot.run({ input: call });
    if (why) return { got: deps.noAs.run({ input: { status: 403, why } }) };

    const known = await deps.signIn.run({ input: { name: account } });
    // The gate that has the key counts, and only that one.
    const isFar = known.kind === "gate";
    const end = isFar ? () => undefined : await deps.placeFor.run({ input: { account, until } });
    if (!end) {
      const why = `All places of the account "${account}" are taken.`;
      return { got: deps.noAs.run({ input: { status: 429, why, after: 30 } }) };
    }

    const sent = await deps.callOnce.settle({ input: { ...call, known, path } });
    if (sent.status === "success") {
      const { got, resets } = sent.value;
      return { got: deps.withEnd.run({ input: { got, end } }), resets };
    }
    end();
    throw sent.status === "failed" ? sent.error : new Error("The server closes.");
  },
});

export const models = capsule({
  label: "models",
  config: {
    providers: providers.required,
    wire: wire.required,
    /** The sign-in of an account. */
    signIn: signInSlot.required,
    /** What the provider says about an account goes there. */
    news: newsSlot.optional,
    /** What you decided for each account. One that is not here has no limit. */
    accounts: accounts.optional,
    limits: limitsSlot.required,
  },
  exports: { send },
});
