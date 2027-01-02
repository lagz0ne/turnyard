import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { type Mine, mineSlot, type Sent, sendSlot, USE } from "@/secrets/shapes";
import type { Call } from "@/thread/shapes";

import { certFor, newAuthority } from "./certs";
import type { Caller, Told } from "./wishes";

// The way out to an address that has a secret. TLS ends here, so the request can get the real text on its
// way. This machine never has that text: the server puts it in, and sends the request. Each pass has its
// own way for each address, and both end together.

/** Only this program sees it. */
const dir = tag<string>({ label: "outlet.dir" });

/** The folder with the door of the gate. Containers see it. */
const door = tag<string>({ label: "outlet.door" });

const wishSlot = tag<Operation.Handle<Promise<Told>, { thread: string; call: Call }>>({
  label: "outlet.wish",
});

/** In the container: our authority, and the usual ones with it. The start of a container makes the second. */
const CA = "/gate/ca.pem";
export const BUNDLE = "/tmp/turnyard-ca.pem";

const authority = resource({
  label: "outlet.authority",
  depends: { dir: dir.required, door: door.required, newAuthority },
  factory: async ({ dir, door, newAuthority }) => {
    const made = await newAuthority.run();

    // A server that died left its files here.
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true, mode: 0o700 });

    await mkdir(door, { recursive: true, mode: 0o700 });
    await writeFile(join(door, "ca.pem"), made.cert.toString("pem"));
    return made;
  },
});

/** What a program in a container needs for its secrets. A role with none gets nothing. */
const envFor = operation({
  label: "outlet.envFor",
  input: z.object({ who: z.custom<Caller>() }),
  depends: { authority, mine: mineSlot.required },
  run: async ({ mine }, { input: { who } }): Promise<Record<string, string>> => {
    if (!who.role?.secrets || who.outside) return {};

    const all = await mine.run({ input: { who } });
    return {
      ...Object.fromEntries(all.map(({ name, standIn }) => [name, standIn])),
      SSL_CERT_FILE: BUNDLE,
      CURL_CA_BUNDLE: BUNDLE,
      REQUESTS_CA_BUNDLE: BUNDLE,
      GIT_SSL_CAINFO: BUNDLE,
      NODE_EXTRA_CA_CERTS: CA,
      // Else its `fetch` does not know the gate.
      NODE_USE_ENV_PROXY: "1",
    };
  },
});

/** Does this thread have a secret for this address? */
const has = operation({
  label: "outlet.has",
  input: z.object({ who: z.optional(z.custom<Caller>()), host: z.string() }),
  depends: { mine: mineSlot.required },
  run: async ({ mine }, { input: { who, host } }) => {
    if (!who?.role?.secrets || who.outside) return false;
    const all: readonly Mine[] = await mine.run({ input: { who } });
    return all.some(({ hosts }) => hosts.includes(host));
  },
});

/** The questions that wait now. Two requests at once ask one time. */
const waiting = resource({
  label: "outlet.waiting",
  factory: () => new Map<string, Promise<Told>>(),
});

/** Asks the person if this thread may use the secret. */
const askFor = operation({
  label: "outlet.askFor",
  input: z.object({ who: z.custom<Caller>(), name: z.string(), hosts: z.array(z.string()) }),
  depends: { waiting, wish: wishSlot.required },
  run: ({ waiting, wish }, { input: { who, name, hosts } }) => {
    const { id: thread, project } = who;
    const key = `${thread} ${name}`;
    const note = `For ${hosts.join(", ")}. The agent does not see it. Your yes counts for this thread.`;
    const data = JSON.stringify({ project, thread, hosts });

    const mine =
      waiting.get(key) ??
      wish
        .run({ input: { thread, call: { name: USE, input: name, note, data } } })
        .finally(() => void waiting.delete(key));

    waiting.set(key, mine);
    return mine;
  },
});

const wayShape = z.object({
  pass: z.string(),
  who: z.custom<Caller>(),
  host: z.string(),
  /** false: nobody hears a question of this program, such as a check. */
  asks: z.boolean(),
});

const callIn = z.extend(z.omit(wayShape, { pass: true }), {
  ask: z.custom<IncomingMessage>(),
  answer: z.custom<ServerResponse>(),
});

/** Our own words in the place of an answer. */
const no = operation({
  label: "outlet.no",
  input: z.object({ answer: z.custom<ServerResponse>(), status: z.number(), why: z.string() }),
  run: (_, { input: { answer, status, why } }) => {
    if (answer.headersSent) return void answer.destroy();
    answer.writeHead(status, { "content-type": "application/json" });
    answer.end(JSON.stringify({ error: `Turnyard: ${why}` }));
  },
});

/** The answer of the service goes to the program. */
const giveBack = operation({
  label: "outlet.giveBack",
  input: z.object({ got: z.instanceof(Response), answer: z.custom<ServerResponse>() }),
  run: async (_, { input: { got, answer } }) => {
    answer.statusCode = got.status;
    for (const [name, text] of got.headers) {
      if (name !== "set-cookie") answer.setHeader(name, text);
    }
    const cookies = got.headers.getSetCookie();
    if (cookies.length) answer.setHeader("set-cookie", cookies);
    if (got.body) await pipeline(got.body, answer);
    else answer.end();
  },
});

type Yes = { readonly kind: "yes" } | { readonly kind: "no"; readonly why: string };

/** Your yes for a secret, or why not. None: its run is over. */
const yesFor = operation({
  label: "outlet.yesFor",
  input: z.object({
    who: z.custom<Caller>(),
    asks: z.boolean(),
    name: z.string(),
    hosts: z.array(z.string()),
  }),
  depends: { askFor },
  run: async ({ askFor }, { input: { asks, ...input } }): Promise<Yes | undefined> => {
    const { name } = input;
    if (!asks) {
      return { kind: "no", why: `The person did not say yes to ${name} in this thread yet.` };
    }

    const told = await askFor.run({ input });
    if (!told) return undefined;
    if (told.end === "done") return { kind: "yes" };
    return { kind: "no", why: told.text || `The person said no to ${name}.` };
  },
});

/** One can send a file so. */
const LARGE = 64 * 1024 * 1024;

/** What the program sends. None: it is too large. */
const bodyOf = operation({
  label: "outlet.bodyOf",
  input: z.object({ ask: z.custom<IncomingMessage>() }),
  run: async (_, { input: { ask } }) => {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of z.custom<AsyncIterable<Uint8Array>>().parse(ask)) {
      size += part.length;
      if (size > LARGE) return undefined;
      parts.push(part);
    }
    return new Uint8Array(Buffer.concat(parts));
  },
});

/** One request. When a secret in it needs your yes, it waits for that, and goes out after it. */
const pass = operation({
  label: "outlet.pass",
  input: callIn,
  depends: { send: sendSlot.required, yesFor, bodyOf, giveBack, no },
  run: async (deps, { input: { ask, answer, who, host, asks } }) => {
    const { send, yesFor, bodyOf, giveBack, no } = deps;
    const gone = new AbortController();
    answer.once("close", () => gone.abort());

    const { method = "GET", url: path = "/", rawHeaders } = ask;
    const headers = rawHeaders.flatMap((name, i): [string, string][] =>
      i % 2 ? [] : [[name, rawHeaders[i + 1] ?? ""]],
    );
    const body = await bodyOf.run({ input: { ask } });
    if (!body) {
      const why = "A request to an address with a secret can have 64 MB.";
      return no.run({ input: { answer, status: 413, why } });
    }

    const input = { who, host, method, path, headers, body, until: gone.signal };

    let sent: Sent = await send.run({ input });
    while (sent.kind === "ask") {
      const { name, hosts } = sent;
      const yes = await yesFor.run({ input: { who, asks, name, hosts: [...hosts] } });
      // The container ends now, and this request with it.
      if (!yes) return;
      if (yes.kind === "no") return no.run({ input: { answer, status: 403, why: yes.why } });

      sent = await send.run({ input });
    }
    await giveBack.run({ input: { got: sent.got, answer } });
  },
});

type Ways = {
  /** By the pass, and then by the address. */
  readonly servers: Map<string, Map<string, Promise<{ path: string; server: Server }>>>;
  /** So many requests of each pass. */
  readonly counts: Map<string, number>;
};

const ways = resource({
  label: "outlet.ways",
  factory: (_, { defer }): Ways => {
    const servers: Ways["servers"] = new Map();
    defer(async () => {
      for (const all of servers.values()) {
        for (const one of all.values()) {
          const way = await one.catch(() => undefined);
          way?.server.closeAllConnections();
          way?.server.close();
        }
      }
    });
    return { servers, counts: new Map() };
  },
});

/** A request that comes in on one way. */
const hear = operation({
  label: "outlet.hear",
  input: z.extend(callIn, { pass: z.string() }),
  depends: { ways, pass, no },
  run: async (deps, { input: { pass: mine, ...input }, log }) => {
    const { ways, pass, no } = deps;
    const { answer, who, host } = input;
    const most = who.role?.secrets?.maxCalls ?? 0;
    const count = (ways.counts.get(mine) ?? 0) + 1;
    if (count > most) {
      const why = `Your preset permits ${most} requests to addresses with a secret (maxCalls), and this run made them.`;
      return no.run({ input: { answer, status: 429, why } });
    }

    ways.counts.set(mine, count);
    const got = await pass.settle({ input });
    if (got.status !== "failed") return;
    log.warn("outlet: a request failed", { thread: who.id });
    no.run({ input: { answer, status: 502, why: `The request to ${host} failed on the way.` } });
  },
});

const start = operation({
  label: "outlet.start",
  input: wayShape,
  depends: { dir: dir.required, authority, certFor, hear },
  run: async ({ dir, authority, certFor, hear }, { input }) => {
    const { pass, host } = input;
    const [name = ""] = host.split(":");
    const cert = await certFor.run({ input: { authority, host: name } });
    const server = createServer(cert, (ask, answer) => {
      // While the server closes, a last request can still come.
      const heard = hear.settle({ input: { ...input, ask, answer } });
      void heard.then(({ status }) => {
        if (status === "failed") ask.destroy();
      });
    });

    // A path to a socket must be short.
    const file = createHash("sha256").update(`${pass} ${host}`).digest("hex").slice(0, 12);
    const path = join(dir, file);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
    return { path, server };
  },
});

/** The way of this pass to this address: a socket that talks TLS. */
const open = operation({
  label: "outlet.open",
  input: wayShape,
  depends: { ways, start },
  run: async ({ ways: { servers }, start }, { input }) => {
    const all = servers.get(input.pass) ?? new Map<string, ReturnType<typeof start.run>>();
    servers.set(input.pass, all);
    const one = all.get(input.host) ?? start.run({ input });
    all.set(input.host, one);
    return (await one).path;
  },
});

/** The pass is over. */
const close = operation({
  label: "outlet.close",
  input: z.object({ pass: z.string() }),
  depends: { ways },
  run: async ({ ways: { servers, counts } }, { input: { pass } }) => {
    const all = servers.get(pass);
    servers.delete(pass);
    counts.delete(pass);
    for (const one of all?.values() ?? []) {
      const way = await one.catch(() => undefined);
      way?.server.closeAllConnections();
      way?.server.close();
      if (way) await rm(way.path, { force: true });
    }
  },
});

export const outlet = capsule({
  label: "outlet",
  config: {
    dir: dir.required,
    door: door.required,
    /** The secrets of a thread, and who sends a request with one. */
    mine: mineSlot.required,
    send: sendSlot.required,
    wish: wishSlot.required,
  },
  exports: { envFor, has, open, close },
});
