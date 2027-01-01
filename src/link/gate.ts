import type { Handler } from "@tinkered/bun";
import { capsule, operation, tag, type Operation, type Scope } from "@tinkered/core";
import { z } from "zod/mini";

import type { Coder, SignIn } from "@/host/accounts";
import { headOf, packed } from "@/host/frames";
import { ACCOUNT, noAs } from "@/host/models";
import type { Projects } from "@/host/projects";

// The gate at the server. Your API keys are here, and a machine never gets one: it sends its model calls
// to this gate, with its own key and the name of the account. The gate can be a part of the server, or a
// program of its own. A plan is not for other machines, so the gate does not have it.

type Op<T, I> = Operation.Handle<T, I>;

const knownSlot = tag<Op<Promise<string | undefined>, { header: string | null }>>({
  label: "linkGate.known",
});

const projectsSlot = tag<Op<Projects, { machine?: string | undefined }>>({
  label: "linkGate.projects",
});

const signInSlot = tag<Op<Promise<SignIn>, { name: string }>>({ label: "linkGate.signIn" });

const sendSlot = tag<
  Op<
    Promise<{ got: Response }>,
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
>({ label: "linkGate.send" });

/** A gate that closes lets its calls go on for this time. Then an agent asks the next gate again. */
const LAST = 3000;

/** The gate runs alone, and this is its address. */
const alone = tag<string>({ label: "linkGate.alone" });

export const keyShape = z.object({
  name: z.string(),
  agent: z.enum(["claude", "codex"]),
  mark: z.string(),
});

export type FarKey = z.infer<typeof keyShape>;

/** `at`: ask the gate there. */
export const keysAnswer = z.object({
  keys: z._default(z.array(keyShape), []),
  at: z.optional(z.string()),
});

/** The API keys that the projects of this machine name. Only what they are for, never the key. */
const keysFor = operation({
  label: "linkGate.keysFor",
  input: z.object({ host: z.string() }),
  depends: { projects: projectsSlot.required, signIn: signInSlot.required },
  run: async ({ projects, signIn }, { input: { host } }): Promise<FarKey[]> => {
    const mine = Object.values(projects.run({ input: { machine: host } }));
    const names = [...new Set(mine.flatMap(({ accounts }) => accounts))];
    const all = await Promise.all(
      names.map(async (name) => {
        const got = await signIn.settle({ input: { name } });
        if (got.status !== "success" || got.value.kind !== "key") return [];
        const { agent, token } = got.value;
        const mark = new Bun.CryptoHasher("sha256").update(token).digest("hex").slice(0, 12);
        return [{ name, agent, mark }];
      }),
    );
    return all.flat();
  },
});

const callIn = z.object({
  host: z.string(),
  request: z.instanceof(Request),
  path: z.string(),
  body: z.custom<Uint8Array<ArrayBuffer>>(),
  until: z.instanceof(AbortSignal),
});

/** A long conversation with its pictures. The providers take less than this. */
const LARGE = 64 * 1024 * 1024;

/** What the model answers, its head first. */
const answerOf = operation({
  label: "linkGate.answerOf",
  input: callIn,
  depends: { keysFor, send: sendSlot.required, headOf, noAs },
  run: async function* (deps, { input: { host, request, path, body, until } }) {
    const account = request.headers.get(ACCOUNT) ?? "";
    const known = (await deps.keysFor.run({ input: { host } })).find(
      ({ name }) => name === account,
    );
    if (!known) {
      const why = `The server has no API key "${account}" for this machine.`;
      const no = deps.noAs.run({ input: { status: 403, why } });
      yield deps.headOf.run({ input: { answer: no } });
      yield await no.bytes();
      return;
    }

    const sent = await deps.send.settle({
      input: {
        account,
        agent: known.agent,
        method: request.method,
        path,
        headers: Object.fromEntries(request.headers),
        body,
        until,
      },
    });
    const why = "The gate at the server got no answer of the model.";
    const got =
      sent.status === "success"
        ? sent.value.got
        : deps.noAs.run({ input: { status: 502, why, after: 2 } });
    yield deps.headOf.run({ input: { answer: got } });
    if (got.body) yield* got.body;
  },
});

/** One call of a machine that the gate knows. */
const answer = operation({
  label: "linkGate.answer",
  input: z.object({
    host: z.string(),
    request: z.instanceof(Request),
    path: z.string(),
    over: z.instanceof(AbortSignal),
  }),
  depends: { keysFor, answerOf, packed },
  run: async ({ keysFor, answerOf, packed }, { input: { host, request, path, over } }) => {
    if (path === "/keys") return Response.json({ keys: await keysFor.run({ input: { host } }) });

    // All of it, before the first piece of the answer goes out.
    const body = await request.bytes();
    const left = new AbortController();
    const until = AbortSignal.any([request.signal, left.signal, over]);
    const from = answerOf.run({ input: { host, request, path, body, until } });
    return new Response(packed.run({ input: { from, left } }), {
      headers: { "content-type": "application/octet-stream", "cache-control": "no-cache" },
    });
  },
});

export const linkGate = capsule({
  label: "linkGate",
  config: {
    /** The machine that has a key. */
    known: knownSlot.required,
    projects: projectsSlot.required,
    signIn: signInSlot.required,
    /** Sends a call to its model. */
    send: sendSlot.required,
    alone: alone.optional,
  },
  hooks: {
    async start({ config, next, closing, log }): Promise<Handler> {
      await next();

      const over = new AbortController();
      closing.addEventListener("abort", () => setTimeout(() => over.abort(), LAST), { once: true });

      const answerTo = async (request: Request, scope: Scope.Handle, path: string) => {
        // For the proxy before some gates.
        if (path === "/health") return new Response("ok\n");
        const header = request.headers.get("authorization");
        const host = await scope.run(config.known, { input: { header } });

        if (host === undefined) {
          return Response.json({ why: "The gate does not know this machine." }, { status: 403 });
        }
        if (config.alone.present) return Response.json({ at: config.alone.value });
        return scope.run(answer, { input: { host, request, path, over: over.signal } });
      };

      return {
        maxBody: LARGE,
        fetch: async (request, scope) => {
          const { pathname, search } = new URL(request.url);
          if (!pathname.startsWith("/gate/")) return undefined;

          const path = pathname.slice("/gate".length) + search;
          try {
            return await answerTo(request, scope, path);
          } catch {
            log.error("gate: a call broke", {});
            return Response.json({ why: "The gate had a fault." }, { status: 500 });
          }
        },
      };
    },
  },
});
