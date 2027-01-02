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
import type { Caller } from "./wishes";

// The one door of a container. It is a file, so a container needs no network at all. A run gets a
// pass, and the pass ends with the run. For a model call the gate puts the sign-in in the place of
// the pass, so no sign-in goes into a container. For the rest it opens only listed addresses.

/** The folder with the door. Containers see it. */
const dir = tag<string>({ label: "gate.dir" });

const FILE = "gate.sock";

const signInSlot = tag<Operation.Handle<Promise<SignIn>, { name: string }>>({
  label: "gate.signIn",
});

const sendSlot = tag<
  Operation.Handle<
    Promise<{ got: Response; resets?: number | undefined }>,
    {
      account: string;
      agent: Coder;
      method: string;
      path: string;
      headers: Readonly<Record<string, string | string[] | undefined>>;
      body: Uint8Array<ArrayBuffer>;
      until: AbortSignal;
    }
  >
>({ label: "gate.send" });

type Serve = Operation.Handle<
  Promise<void>,
  { ask: IncomingMessage; answer: ServerResponse; thread: Caller }
>;

/** Answers a call of the Git in a container. */
const gitSlot = tag<Serve>({ label: "gate.git" });

/** Does a thread have a secret for this address? */
const hasSlot = tag<Operation.Handle<Promise<boolean>, { who?: Caller | undefined; host: string }>>(
  { label: "gate.has" },
);

/** The way to such an address: a socket that puts the secret in. */
const waySlot = tag<
  Operation.Handle<Promise<string>, { pass: string; who: Caller; host: string; asks: boolean }>
>({ label: "gate.way" });

/** The ways of this pass end. */
const shutSlot = tag<Operation.Handle<Promise<void>, { pass: string }>>({ label: "gate.shut" });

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
  /** Whose secrets its programs can use. None: nobody's. */
  readonly who?: Caller | undefined;
  /** Whose run it is, and who pays. None: it gets only the listed addresses. */
  readonly run?: Run;
};

/** With all tokens of its run, and when its account has room again. */
type Counted = Run & { readonly used: Used; resets: number };

type Known = Pick<Grant, "hosts" | "who"> & { readonly pass: string; readonly run?: Counted };

type Passes = Map<string, Known>;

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

/** Sends a model call on, and its tokens count. */
const sendOn = operation({
  label: "gate.sendOn",
  input: z.object({
    ask: z.custom<IncomingMessage>(),
    answer: z.custom<ServerResponse>(),
    run: z.custom<Counted>(),
  }),
  depends: { send: sendSlot.required, counted },
  run: async ({ send, counted }, { input: { ask, answer, run } }) => {
    const { account, agent, used } = run;
    const { method = "", url: path = "", headers } = ask;
    const gone = new AbortController();
    answer.once("close", () => gone.abort());
    const body = await buffer(ask);
    const { got, resets } = await send.run({
      input: { account, agent, method, path, headers, body, until: gone.signal },
    });
    run.resets = resets ?? run.resets;

    answer.writeHead(got.status, Object.fromEntries(got.headers));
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
  depends: { sendOn, refuse },
  run: async ({ sendOn, refuse }, { input }) => {
    const sent = await sendOn.settle({ input });
    if (sent.status !== "failed") return;
    const why = sent.error instanceof Error ? sent.error.message : "";
    const { answer } = input;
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

/** Where a tunnel goes. None: nowhere. */
const placeOf = operation({
  label: "gate.placeOf",
  input: z.object({ grant: z.custom<Known>(), host: z.string(), port: z.string() }),
  depends: { has: hasSlot.required, way: waySlot.required },
  run: async ({ has, way }, { input: { grant, host, port } }) => {
    const { hosts, who, pass, run } = grant;
    const name = port === "443" ? host : `${host}:${port}`;
    const secret = await has.settle({ input: { who, host: name } });
    if (who && secret.status === "success" && secret.value) {
      const input = { pass, who, host: name, asks: run !== undefined };
      return { path: await way.run({ input }) };
    }
    // When nobody can say if it has one, the stand-in goes out, and that opens nothing.
    return hosts.includes(name) ? { host, port: Number(port) } : undefined;
  },
});

/** Opens a way to a listed address. The gate cannot see what goes through, if it is not a way for a
 * secret. */
const tunnel = operation({
  label: "gate.tunnel",
  input: z.object({
    ask: z.custom<IncomingMessage>(),
    socket: z.custom<Duplex>(),
    head: z.custom<Buffer>(),
    passes: z.custom<Passes>(),
  }),
  depends: { grantOf, placeOf },
  run: async ({ grantOf, placeOf }, { input: { ask, socket, head, passes } }) => {
    socket.on("error", () => socket.destroy());
    const grant = grantOf.run({ input: { words: ask.headers["proxy-authorization"], passes } });
    if (!grant) {
      // Git says its pass only when somebody asks for it. It comes on a new line then.
      const asks =
        'Proxy-Authenticate: Basic realm="turnyard"\r\nContent-Length: 0\r\nConnection: close';
      socket.end(`HTTP/1.1 407 Proxy Authentication Required\r\n${asks}\r\n\r\n`);
      return;
    }

    const [, host = "", port = ""] = /^([^:]+):(\d+)$/.exec(ask.url ?? "") ?? [];
    const place = await placeOf.run({ input: { grant, host, port } });
    if (!place) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }

    const far = connect(place, () => {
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
    server.on("connect", async (ask: IncomingMessage, socket: Duplex, head: Buffer) => {
      const opened = await tunnel.settle({ input: { ask, socket, head, passes } });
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
  input: z.object({ grant: z.custom<Grant & { readonly run: Run }>() }),
  depends: { passes: door, signIn: signInSlot.required, shut: shutSlot.required },
  run: async ({ passes, signIn, shut }, { input: { grant }, random }): Promise<Pass> => {
    // It has the form of a sign-in, so that an agent works as it does with one. A proxy takes what
    // an agent with a key sends, and makes of it what its own sign-in needs.
    const { kind: from } = await signIn.run({ input: { name: grant.run.account } });
    const kind = from === "plan" ? "plan" : "key";
    const pass = `sk-ant-${kind === "key" ? "api03" : "oat01"}-pass-${random.uuid()}`;
    const used: Used = { fresh: 0, written: 0, cached: 0, out: 0, size: 0 };
    const run = { ...grant.run, used, resets: 0 };
    const { hosts } = grant;
    passes.set(pass, { pass, hosts, who: run.thread, run });

    return {
      pass,
      kind,
      used: () => ({ ...used }),
      resets: () => run.resets,
      end: () => {
        passes.delete(pass);
        void shut.settle({ input: { pass } });
      },
    };
  },
});

/** A pass that gets only the listed addresses: no model, and no Git of ours. */
const openWay = operation({
  label: "gate.openWay",
  input: z.object({ hosts: z.array(z.string()), who: z.optional(z.custom<Caller>()) }),
  depends: { passes: door, shut: shutSlot.required },
  run: async (
    { passes, shut },
    { input: { hosts, who }, random },
  ): Promise<Omit<Pass, "kind" | "used" | "resets">> => {
    const pass = random.uuid();
    passes.set(pass, { pass, hosts, who });
    const end = () => {
      passes.delete(pass);
      void shut.settle({ input: { pass } });
    };
    return { pass, end };
  },
});

export const gate = capsule({
  label: "gate",
  config: {
    dir: dir.required,
    /** The sign-in of an account. */
    signIn: signInSlot.required,
    /** Sends a call to its model. */
    send: sendSlot.required,
    /** The Git remote of each folder. */
    git: gitSlot.required,
    /** Our own tools for an agent. */
    tools: toolsSlot.required,
    /** The ways to addresses that have a secret. */
    has: hasSlot.required,
    way: waySlot.required,
    shut: shutSlot.required,
  },
  exports: { open, openWay },
});
