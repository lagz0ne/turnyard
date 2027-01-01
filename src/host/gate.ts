import { mkdir, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { buffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";

import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Tokens } from "@/thread/shapes";

import type { Coder, SignIn } from "./accounts";
import type { Word } from "./payers";
import type { Caller } from "./wishes";

// The one door of a container. It is a file, so a container needs no network at all. A run gets a
// pass, and the pass ends with the run. For a model call the gate puts the sign-in in the place of
// the pass, so no sign-in goes into a container. For the rest it opens only listed addresses.

/** The folder with the door. Containers see it. */
const dir = tag<string>({ label: "gate.dir" });

const FILE = "gate.sock";

/** Where the model calls of each agent go. A ChatGPT plan has a place of its own. */
const providers = tag<Readonly<Record<Coder | "chatgpt", string>>>({ label: "gate.providers" });

/** How it calls the provider. Only a start file has the network. */
const wire = tag<typeof fetch>({ label: "gate.wire" });

const signInSlot = tag<Operation.Handle<Promise<SignIn>, { name: string }>>({
  label: "gate.signIn",
});

/** Hears what the provider says about an account. */
const newsSlot = tag<
  Operation.Handle<Promise<void>, { account: string; signIn: SignIn; word: Word }>
>({ label: "gate.news" });

type Serve = Operation.Handle<
  Promise<void>,
  { ask: IncomingMessage; answer: ServerResponse; thread: Caller }
>;

/** Answers a call of the Git in a container. */
const gitSlot = tag<Serve>({ label: "gate.git" });

/** Answers a call of our own tools. */
const toolsSlot = tag<Serve>({ label: "gate.tools" });

type Run = {
  readonly account: string;
  /** What calls: each agent has its own kind of calls. */
  readonly agent: Coder;
  readonly thread: Caller;
};

export type Grant = {
  readonly hosts: readonly string[];
  /** Whose run it is, and who pays. None: it gets only the listed addresses. */
  readonly run?: Run;
};

/** With all tokens of its run, and when its account has room again. */
type Counted = Run & { readonly used: Used; resets: number };

type Known = { readonly hosts: readonly string[]; readonly run?: Counted };

type Passes = Map<string, Known>;

/** An agent needs only these. With them it cannot read or change the account. */
const paths = {
  claude: ["/v1/messages", "/v1/messages/count_tokens"],
  codex: ["/v1/responses"],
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
];

const refuse = operation({
  label: "gate.refuse",
  input: z.object({ answer: z.custom<ServerResponse>(), status: z.number(), why: z.string() }),
  run: (_, { input: { answer, status, why } }) => {
    if (answer.headersSent) {
      answer.destroy();
      return;
    }

    const body = { type: "error", error: { type: "permission_error", message: why } };
    answer.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" });
    answer.end(JSON.stringify(body));
  },
});

/** What this pass allows. A model call has it as its key or sign-in, and a tunnel as a password. */
const grantOf = operation({
  label: "gate.grantOf",
  input: z.object({ words: z.optional(z.string()), passes: z.custom<Passes>() }),
  run: (_, { input: { words = "", passes } }) => {
    const [kind, value = ""] = words.split(" ");
    if (kind === "Bearer") return passes.get(value);
    const [, pass = ""] = Buffer.from(value, "base64").toString().split(":");
    return passes.get(pass);
  },
});

/** Where a model call goes. None: it is something else, and the gate has only model calls. */
const placeOf = operation({
  label: "gate.placeOf",
  input: z.object({
    method: z.optional(z.string()),
    path: z.optional(z.string()),
    agent: z.custom<Coder>(),
  }),
  run: (_, { input: { method, path = "", agent } }) => {
    // With a base, a full address in the call cannot send the sign-in to another place.
    const { pathname, search } = new URL(path, "http://gate");
    if (method !== "POST" || !paths[agent].includes(pathname)) return undefined;
    return pathname + search;
  },
});

/** Names the account before the model: a proxy then uses only that one. Nothing else changes. None:
 * the call names an account itself, and a container cannot choose one. */
const nameAccount = operation({
  label: "gate.nameAccount",
  input: z.object({ body: z.instanceof(Uint8Array), as: z.string() }),
  run: (_, { input: { body, as } }) => {
    const call: unknown = JSON.parse(Buffer.from(body).toString());
    const { model } = z.looseObject({ model: z.string() }).parse(call);
    if (model.includes("/")) return undefined;
    return Buffer.from(JSON.stringify(Object.assign({}, call, { model: `${as}/${model}` })));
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
  label: "gate.signed",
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
    }
  },
});

/** It grows while the run works. */
type Used = { -readonly [K in keyof Tokens]: Tokens[K] };

type Heard = { [K in "fresh" | "written" | "cached" | "out"]: number | undefined };

const number = z.optional(z.nullable(z.number()));

const usageShape = z.object({
  input_tokens: number,
  cache_creation_input_tokens: number,
  cache_read_input_tokens: number,
  output_tokens: number,
});

/** Claude says its tokens at the start of an answer, and again at its end. */
const claudeShape = z.pipe(
  z.union([
    z.pipe(
      z.object({ message: z.object({ usage: usageShape }) }),
      z.transform((said) => said.message),
    ),
    z.object({ usage: usageShape }),
  ]),
  z.transform(({ usage }): Partial<Heard> => ({
    fresh: usage.input_tokens ?? undefined,
    written: usage.cache_creation_input_tokens ?? undefined,
    cached: usage.cache_read_input_tokens ?? undefined,
    out: usage.output_tokens ?? undefined,
  })),
);

/** GPT says them at the end. Its first number has the words of the cache in it. */
const gptShape = z.pipe(
  z.object({
    response: z.object({
      usage: z.object({
        input_tokens: z.number(),
        input_tokens_details: z.optional(z.object({ cached_tokens: z._default(z.number(), 0) })),
        output_tokens: z.number(),
      }),
    }),
  }),
  z.transform(({ response: { usage } }): Partial<Heard> => {
    const cached = usage.input_tokens_details?.cached_tokens ?? 0;
    return { fresh: usage.input_tokens - cached, cached, out: usage.output_tokens };
  }),
);

const saidShape = z.union([claudeShape, gptShape]);

/** What one line of an answer adds. A number that comes again takes the place of the old one. */
const countLine = operation({
  label: "gate.countLine",
  input: z.object({ line: z.string(), call: z.custom<Used>(), used: z.custom<Used>() }),
  run: (_, { input: { line, call, used } }) => {
    if (!line.includes('"usage"')) return;
    const words = z.safeParse(saidShape, JSON.parse(line.replace(/^data: /, ""))).data;
    if (!words) return;

    const now = {
      fresh: words.fresh ?? call.fresh,
      written: words.written ?? call.written,
      cached: words.cached ?? call.cached,
      out: words.out ?? call.out,
    };
    used.fresh += now.fresh - call.fresh;
    used.written += now.written - call.written;
    used.cached += now.cached - call.cached;
    used.out += now.out - call.out;
    used.size = Math.max(used.size, now.fresh + now.written + now.cached);
    Object.assign(call, now);
  },
});

/** The same answer. On its way, its tokens count. */
const counted = operation({
  label: "gate.counted",
  input: z.object({ body: z.custom<ReadableStream<Uint8Array>>(), used: z.custom<Used>() }),
  depends: { countLine },
  run: async function* ({ countLine }, { input: { body, used } }) {
    const call: Used = { fresh: 0, written: 0, cached: 0, out: 0, size: 0 };
    const text = new TextDecoder();
    let rest = "";
    for await (const bytes of body) {
      const lines = (rest + text.decode(bytes, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      // Before the agent has them: it can end its run with these words.
      for (const line of lines) countLine.settle({ input: { line, call, used } });
      yield bytes;
    }
    countLine.settle({ input: { line: rest, call, used } });
  },
});

const fullShape = z.object({ error: z.object({ resets_at: z.number() }) });

/** Until when a plan is full. Claude says it beside its words, and ChatGPT in them. None: it is
 * only too many calls at once. */
const fullUntil = operation({
  label: "gate.fullUntil",
  input: z.object({ got: z.instanceof(Response) }),
  run: async (_, { input: { got } }) => {
    const { headers } = got;
    if (headers.get("anthropic-ratelimit-unified-status") === "rejected") {
      return Number(headers.get("anthropic-ratelimit-unified-reset") ?? 0) * 1000;
    }
    const words = await got.clone().text();
    const known = fullShape.safeParse(words.startsWith("{") ? JSON.parse(words) : words).data;
    return known && known.error.resets_at * 1000;
  },
});

type Full = Extract<Word, { kind: "full" }>;

/** The account has no room now. Its provider says for how long. */
const hearFull = operation({
  label: "gate.hearFull",
  input: z.object({ got: z.instanceof(Response), run: z.custom<Counted>() }),
  depends: { fullUntil },
  run: async ({ fullUntil }, { input: { got, run }, clock }): Promise<Full | undefined> => {
    const until = await fullUntil.run({ input: { got } });
    const wait = Number(got.headers.get("retry-after") ?? 0) * 1000;
    run.resets = until ?? (wait > 0 ? clock.currentTimeMillis() + wait : 0);
    return until === undefined ? undefined : { kind: "full", until };
  },
});

/** Claude says 403 for a sign-in that someone took back. */
const TAKEN = /token has been revoked/;

/** What an answer says about the account. None: nothing. */
const wordOf = operation({
  label: "gate.wordOf",
  input: z.object({ got: z.instanceof(Response), run: z.custom<Counted>() }),
  depends: { hearFull },
  run: async ({ hearFull }, { input: { got, run } }): Promise<Word | undefined> => {
    if (got.ok) {
      run.resets = 0;
      return { kind: "works" };
    }
    switch (got.status) {
      case 401:
        return { kind: "refused" };
      case 403:
        return TAKEN.test(await got.clone().text()) ? { kind: "refused" } : undefined;
      case 429:
        return hearFull.run({ input: { got, run } });
      default:
        return undefined;
    }
  },
});

/** What the agent wrote beside its call, with the sign-in in place of the pass. */
const headersOf = operation({
  label: "gate.headersOf",
  input: z.object({
    headers: z.custom<IncomingMessage["headers"]>(),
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

/** Sends the call on, with the sign-in in place of the pass. */
const sendOn = operation({
  label: "gate.sendOn",
  input: z.object({
    ask: z.custom<IncomingMessage>(),
    answer: z.custom<ServerResponse>(),
    path: z.string(),
    run: z.custom<Counted>(),
  }),
  depends: {
    wire: wire.required,
    signIn: signInSlot.required,
    signed,
    headersOf,
    counted,
    wordOf,
    news: newsSlot.required,
    refuse,
  },
  run: async (deps, { input: { ask, answer, path, run } }) => {
    const { account, used } = run;
    const { wire, signIn, signed, headersOf, counted, wordOf, news, refuse } = deps;
    const words = await buffer(ask);
    const known = await signIn.run({ input: { name: account } });
    const call = signed.run({ input: { signIn: known, body: words, path } });
    const { body, header } = call;
    if (!body) {
      const why = "A call cannot name an account.";
      return refuse.run({ input: { answer, status: 403, why } });
    }

    const headers = headersOf.run({ input: { headers: ask.headers, header } });
    const gone = new AbortController();
    answer.once("close", () => gone.abort());
    // The sign-in goes to the provider only, never to an address that an answer names.
    const redirect = "manual";
    const url = call.to.replace(/\/$/, "") + call.path;
    const got = await wire(url, { method: "POST", headers, body, redirect, signal: gone.signal });
    const said = await wordOf.settle({ input: { got, run } });
    const word = said.status === "success" ? said.value : undefined;
    if (word) await news.settle({ input: { account, signIn: known, word } });

    const back = [...got.headers].filter(([name]) => !own.includes(name));
    answer.writeHead(
      got.status,
      Object.fromEntries(back.filter(([name]) => name !== "content-encoding")),
    );
    if (got.body) await pipeline(counted.run({ input: { body: got.body, used } }), answer);
    else answer.end();
  },
});

const callIn = {
  ask: z.custom<IncomingMessage>(),
  answer: z.custom<ServerResponse>(),
  run: z.custom<Counted>(),
};

/** A call that someone else answers: the Git of the folder, or our own tools. */
const callOther = operation({
  label: "gate.callOther",
  input: z.object({ ...callIn, who: z.enum(["git", "tools"]) }),
  depends: { git: gitSlot.required, tools: toolsSlot.required },
  run: async (others, { input: { ask, answer, run, who }, log }) => {
    const { thread } = run;
    const got = await others[who].settle({ input: { ask, answer, thread } });
    if (got.status !== "failed") return;
    if (answer.headersSent) return void answer.destroy();

    log.warn("gate: a call failed", { thread: thread.id });
    const why = got.error instanceof Error ? got.error.message : "It failed.";
    answer.writeHead(502, { "content-type": "text/plain" }).end(why);
  },
});

const callModel = operation({
  label: "gate.callModel",
  input: z.object(callIn),
  depends: { placeOf, sendOn, refuse },
  run: async ({ placeOf, sendOn, refuse }, { input: { ask, answer, run } }) => {
    const path = placeOf.run({ input: { method: ask.method, path: ask.url, agent: run.agent } });
    if (!path) {
      const why = "The gate has only model calls, Git and our tools.";
      return refuse.run({ input: { answer, status: 403, why } });
    }

    const sent = await sendOn.settle({ input: { ask, answer, path, run } });
    if (sent.status !== "failed") return;
    const why = sent.error instanceof Error ? sent.error.message : "";
    refuse.run({ input: { answer, status: 502, why: `The gate got no answer. ${why}` } });
  },
});

/** One call from a container, with its pass. */
const hear = operation({
  label: "gate.hear",
  input: z.object({
    ask: z.custom<IncomingMessage>(),
    answer: z.custom<ServerResponse>(),
    passes: z.custom<Passes>(),
  }),
  depends: {
    grantOf,
    callOther,
    callModel,
    refuse,
  },
  run: async (deps, { input: { ask, answer, passes } }) => {
    const { grantOf, callOther, callModel, refuse } = deps;
    const { authorization, "x-api-key": key } = ask.headers;
    const grant =
      grantOf.run({ input: { words: authorization, passes } }) ??
      grantOf.run({ input: { words: `Bearer ${String(key)}`, passes } });
    if (!grant?.run) {
      return refuse.run({ input: { answer, status: 401, why: "This pass is over." } });
    }

    const input = { ask, answer, run: grant.run };
    if (ask.url?.startsWith("/git/")) return callOther.run({ input: { ...input, who: "git" } });
    if (ask.url === "/mcp") return callOther.run({ input: { ...input, who: "tools" } });
    return callModel.run({ input });
  },
});

/** Opens a way to a listed address. The gate cannot see what goes through. */
const tunnel = operation({
  label: "gate.tunnel",
  input: z.object({
    ask: z.custom<IncomingMessage>(),
    socket: z.custom<Duplex>(),
    head: z.custom<Buffer>(),
    passes: z.custom<Passes>(),
  }),
  depends: { grantOf },
  run: ({ grantOf }, { input: { ask, socket, head, passes } }) => {
    socket.on("error", () => socket.destroy());
    const grant = grantOf.run({ input: { words: ask.headers["proxy-authorization"], passes } });
    const [, host = "", port = ""] = /^([^:]+):(\d+)$/.exec(ask.url ?? "") ?? [];
    const name = port === "443" ? host : `${host}:${port}`;
    if (!grant?.hosts.includes(name)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }

    const far = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n");
      far.write(head);
      far.pipe(socket).pipe(far);
    });
    far.on("error", () => socket.destroy());
    socket.on("close", () => far.destroy());
  },
});

const door = resource({
  label: "gate.door",
  depends: { dir, hear, tunnel },
  factory: async ({ dir, hear, tunnel }, { defer }) => {
    const passes: Passes = new Map();
    // While the server closes, a last call can still come to this door. Nobody does its work then.
    const server = createServer(async (ask, answer) => {
      const heard = await hear.settle({ input: { ask, answer, passes } });
      if (heard.status === "failed") ask.destroy();
    });
    server.on("connect", (ask: IncomingMessage, socket: Duplex, head: Buffer) => {
      const opened = tunnel.settle({ input: { ask, socket, head, passes } });
      if (opened.status === "failed") socket.destroy();
    });

    await mkdir(dir, { recursive: true, mode: 0o700 });
    // A server that died left its file here.
    await rm(join(dir, FILE), { force: true });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(join(dir, FILE), resolve);
    });
    defer(() => {
      server.closeAllConnections();
      server.close();
    });
    return passes;
  },
});

export type Pass = {
  readonly pass: string;
  /** An API key and a plan come in different ways. An agent must know which one it has. */
  readonly kind: "key" | "plan";
  /** All tokens of the run until now. */
  readonly used: () => Tokens;
  /** When its account has room again, as the provider said it. 0: it said nothing. */
  readonly resets: () => number;
  readonly end: () => void;
};

/** A pass for one run. */
const open = operation({
  label: "gate.open",
  input: z.object({ grant: z.custom<Required<Grant>>() }),
  depends: { passes: door, signIn: signInSlot.required },
  run: async ({ passes, signIn }, { input: { grant }, random }): Promise<Pass> => {
    // It has the form of a sign-in, so that an agent works as it does with one. A proxy takes what
    // an agent with a key sends, and makes of it what its own sign-in needs.
    const { kind: from } = await signIn.run({ input: { name: grant.run.account } });
    const kind = from === "plan" ? "plan" : "key";
    const pass = `sk-ant-${kind === "key" ? "api03" : "oat01"}-pass-${random.uuid()}`;
    const used: Used = { fresh: 0, written: 0, cached: 0, out: 0, size: 0 };
    const run = { ...grant.run, used, resets: 0 };
    passes.set(pass, { ...grant, run });

    return {
      pass,
      kind,
      used: () => ({ ...used }),
      resets: () => run.resets,
      end: () => void passes.delete(pass),
    };
  },
});

/** A pass that gets only the listed addresses: no model, and no Git of ours. */
const openWay = operation({
  label: "gate.openWay",
  input: z.object({ hosts: z.array(z.string()) }),
  depends: { passes: door },
  run: async (
    { passes },
    { input: { hosts }, random },
  ): Promise<Omit<Pass, "kind" | "used" | "resets">> => {
    const pass = random.uuid();
    passes.set(pass, { hosts });
    return { pass, end: () => void passes.delete(pass) };
  },
});

export const gate = capsule({
  label: "gate",
  config: {
    dir: dir.required,
    providers: providers.required,
    wire: wire.required,
    /** The sign-in of an account. */
    signIn: signInSlot.required,
    /** What the provider says about an account goes there. */
    news: newsSlot.required,
    /** The Git remote of each folder. */
    git: gitSlot.required,
    /** Our own tools for an agent. */
    tools: toolsSlot.required,
  },
  exports: { open, openWay },
});
