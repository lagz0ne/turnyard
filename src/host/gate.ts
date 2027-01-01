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

import type { SignIn } from "./accounts";
import type { Caller } from "./wishes";

// The one door of a container. It is a file, so a container needs no network at all. A run gets a
// pass, and the pass ends with the run. For a model call the gate puts the sign-in in the place of
// the pass, so no sign-in goes into a container. For the rest it opens only listed addresses.

/** The folder with the door. Containers see it. */
const dir = tag<string>({ label: "gate.dir" });

const FILE = "gate.sock";

/** Where the model calls go. */
const provider = tag<string>({ label: "gate.provider" });

/** How it calls the provider. Only a start file has the network. */
const wire = tag<typeof fetch>({ label: "gate.wire" });

const signInSlot = tag<Operation.Handle<Promise<SignIn>, { name: string }>>({
  label: "gate.signIn",
});

/** Answers a call of the Git in a container. */
const gitSlot = tag<
  Operation.Handle<Promise<void>, { ask: IncomingMessage; answer: ServerResponse; thread: Caller }>
>({ label: "gate.git" });

type Run = { readonly account: string; readonly thread: Caller };

export type Grant = {
  readonly hosts: readonly string[];
  /** Whose run it is, and who pays. None: it gets only the listed addresses. */
  readonly run?: Run;
};

/** With all tokens of its run. */
type Counted = Run & { readonly used: Used };

type Known = { readonly hosts: readonly string[]; readonly run?: Counted };

type Passes = Map<string, Known>;

/** An agent needs only these. With them it cannot read or change the account. */
const paths = ["/v1/messages", "/v1/messages/count_tokens"];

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
  input: z.object({ method: z.optional(z.string()), path: z.optional(z.string()) }),
  run: (_, { input: { method, path = "" } }) => {
    // With a base, a full address in the call cannot send the sign-in to another place.
    const { pathname, search } = new URL(path, "http://gate");
    if (method !== "POST" || !paths.includes(pathname)) return undefined;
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

/** What the sign-in changes in a call. */
const signed = operation({
  label: "gate.signed",
  input: z.object({ signIn: z.custom<SignIn>(), body: z.instanceof(Uint8Array) }),
  depends: { provider: provider.required, nameAccount },
  run: ({ provider, nameAccount }, { input: { signIn, body } }) => {
    switch (signIn.kind) {
      case "key":
        return { to: provider, body, header: ["x-api-key", signIn.token] } as const;
      case "plan":
        return {
          to: provider,
          body,
          header: ["authorization", `Bearer ${signIn.token}`],
        } as const;
      case "proxy": {
        const { url: to, key, as } = signIn;
        const named = as === undefined ? body : nameAccount.run({ input: { body, as } });
        return { to, body: named, header: ["authorization", `Bearer ${key}`] } as const;
      }
    }
  },
});

/** It grows while the run works. */
type Used = { -readonly [K in keyof Tokens]: Tokens[K] };

const number = z.optional(z.nullable(z.number()));

const usageShape = z.object({
  input_tokens: number,
  cache_creation_input_tokens: number,
  cache_read_input_tokens: number,
  output_tokens: number,
});

/** An answer says its tokens at its start, and again at its end. */
const saidShape = z.union([
  z.object({ message: z.object({ usage: usageShape }) }),
  z.object({ usage: usageShape }),
]);

/** What one line of an answer adds. A number that comes again takes the place of the old one. */
const countLine = operation({
  label: "gate.countLine",
  input: z.object({ line: z.string(), call: z.custom<Used>(), used: z.custom<Used>() }),
  run: (_, { input: { line, call, used } }) => {
    if (!line.includes('"usage"')) return;
    const words = z.safeParse(saidShape, JSON.parse(line.replace(/^data: /, ""))).data;
    if (!words) return;

    const usage = "message" in words ? words.message.usage : words.usage;
    const now = {
      fresh: usage.input_tokens ?? call.fresh,
      written: usage.cache_creation_input_tokens ?? call.written,
      cached: usage.cache_read_input_tokens ?? call.cached,
      out: usage.output_tokens ?? call.out,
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

/** Sends the call on, with the sign-in in place of the pass. */
const sendOn = operation({
  label: "gate.sendOn",
  input: z.object({
    ask: z.custom<IncomingMessage>(),
    answer: z.custom<ServerResponse>(),
    path: z.string(),
    run: z.custom<Counted>(),
  }),
  depends: { wire: wire.required, signIn: signInSlot.required, signed, counted, refuse },
  run: async (deps, { input: { ask, answer, path, run } }) => {
    const { account, used } = run;
    const { wire, signIn, signed, counted, refuse } = deps;
    const headers = new Headers();
    for (const [name, value] of Object.entries(ask.headers)) {
      if (typeof value === "string" && !own.includes(name)) headers.set(name, value);
    }
    const words = await buffer(ask);
    const known = await signIn.run({ input: { name: account } });
    const { to, body, header } = signed.run({ input: { signIn: known, body: words } });
    if (!body) {
      const why = "A call cannot name an account.";
      return refuse.run({ input: { answer, status: 403, why } });
    }
    const [field, value] = header;
    headers.set(field, value);

    const gone = new AbortController();
    answer.once("close", () => gone.abort());
    // The sign-in goes to the provider only, never to an address that an answer names.
    const redirect = "manual";
    const url = to.replace(/\/$/, "") + path;
    const got = await wire(url, { method: "POST", headers, body, redirect, signal: gone.signal });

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

const callGit = operation({
  label: "gate.callGit",
  input: z.object(callIn),
  depends: { git: gitSlot.required },
  run: async (
    { git },
    {
      input: {
        ask,
        answer,
        run: { thread },
      },
      log,
    },
  ) => {
    const got = await git.settle({ input: { ask, answer, thread } });
    if (got.status !== "failed") return;
    if (answer.headersSent) return void answer.destroy();

    log.warn("gate: Git failed", { thread: thread.id });
    const why = got.error instanceof Error ? got.error.message : "Git failed.";
    answer.writeHead(502, { "content-type": "text/plain" }).end(why);
  },
});

const callModel = operation({
  label: "gate.callModel",
  input: z.object(callIn),
  depends: { placeOf, sendOn, refuse },
  run: async ({ placeOf, sendOn, refuse }, { input: { ask, answer, run } }) => {
    const path = placeOf.run({ input: { method: ask.method, path: ask.url } });
    if (!path) {
      const why = "The gate has only model calls and Git.";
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
  depends: { grantOf, callGit, callModel, refuse },
  run: async (deps, { input: { ask, answer, passes } }) => {
    const { grantOf, callGit, callModel, refuse } = deps;
    const { authorization, "x-api-key": key } = ask.headers;
    const grant =
      grantOf.run({ input: { words: authorization, passes } }) ??
      grantOf.run({ input: { words: `Bearer ${String(key)}`, passes } });
    if (!grant?.run) {
      return refuse.run({ input: { answer, status: 401, why: "This pass is over." } });
    }

    const call = ask.url?.startsWith("/git/") ? callGit : callModel;
    await call.run({ input: { ask, answer, run: grant.run } });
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
    const server = createServer(
      (ask, answer) => void hear.settle({ input: { ask, answer, passes } }),
    );
    server.on("connect", (ask: IncomingMessage, socket: Duplex, head: Buffer) =>
      tunnel.run({ input: { ask, socket, head, passes } }),
    );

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
    passes.set(pass, { ...grant, run: { ...grant.run, used } });

    return { pass, kind, used: () => ({ ...used }), end: () => void passes.delete(pass) };
  },
});

/** A pass that gets only the listed addresses: no model, and no Git of ours. */
const openWay = operation({
  label: "gate.openWay",
  input: z.object({ hosts: z.array(z.string()) }),
  depends: { passes: door },
  run: async ({ passes }, { input: { hosts }, random }): Promise<Omit<Pass, "kind" | "used">> => {
    const pass = random.uuid();
    passes.set(pass, { hosts });
    return { pass, end: () => void passes.delete(pass) };
  },
});

export const gate = capsule({
  label: "gate",
  config: {
    dir: dir.required,
    provider: provider.required,
    wire: wire.required,
    /** The sign-in of an account. */
    signIn: signInSlot.required,
    /** The Git remote of each folder. */
    git: gitSlot.required,
  },
  exports: { open, openWay },
});
