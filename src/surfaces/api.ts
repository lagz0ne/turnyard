import type { Handler } from "@tinkered/bun";
import { capsule, operation, tag, type Operation, type Scope } from "@tinkered/core";
import { z } from "zod/mini";

import type { Alarm } from "@/alarms/shape";
import { DAYS, type Sums } from "@/numbers/shape";
import type { Row } from "@/stores/slots";
import type { Phone } from "@/surfaces/phones";
import type { Changed } from "@/thread/change";
import type { News } from "@/thread/harness";
import type { Machines } from "@/thread/looks";
import { type Said, saidShape } from "@/thread/said";
import { copiesShape, type Line, type Thread } from "@/thread/shapes";
import type { Why } from "@/thread/why";
import { inWay, wayShape } from "@/ways";

// The calls over HTTP. Each other surface can use them: the command line does.

type Op<T, I> = Operation.Handle<T, I>;

type Sent = {
  thread: string;
  id: string;
  by: string;
  text?: string | undefined;
  take?: string | undefined;
  branch?: { thread: string; after?: string | undefined } | undefined;
  how?: "next" | "now" | undefined;
  notBefore?: number | undefined;
  project?: string | undefined;
  agent?: string | undefined;
  on?: string | undefined;
  way?: string | undefined;
  check?: string | undefined;
};

const key = tag<string>({ label: "api.key" });

const sendSlot = tag<Op<Promise<Changed>, Sent>>({ label: "api.send" });

const tellSlot = tag<Op<Promise<Changed>, { thread: string; said: Said }>>({ label: "api.tell" });

const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({ label: "api.state" });

const findSlot = tag<Op<Promise<readonly Row[]>, { project?: string | undefined }>>({
  label: "api.find",
});

const alarmsSlot = tag<Op<Promise<readonly Alarm[]>, void>>({ label: "api.alarms" });

const numbersSlot = tag<Op<Promise<Sums>, { days: number }>>({ label: "api.numbers" });

const readSlot = tag<
  Op<Promise<readonly Line[]>, { thread: string; after: number; most?: number | undefined }>
>({ label: "api.read" });

const followSlot = tag<
  Op<AsyncGenerator<News, void>, { thread: string; after: number; until: AbortSignal }>
>({ label: "api.follow" });

const whySlot = tag<Op<Promise<Why | undefined>, { thread: string }>>({ label: "api.why" });

const hostsSlot = tag<Op<Promise<Machines>, void>>({ label: "api.hosts" });

const pressSlot = tag<Op<Promise<Machines>, void>>({ label: "api.press" });

type Invited =
  | { kind: "code"; url: string; code: string; until: number }
  | { kind: "no"; why: string };

const addHostSlot = tag<Op<Promise<Invited>, { name: string }>>({ label: "api.addHost" });

const removeHostSlot = tag<Op<Promise<boolean>, { name: string }>>({ label: "api.removeHost" });

const inviteSlot = tag<Op<Promise<{ link: string; until: number }>, { name: string }>>({
  label: "api.invite",
});

const phonesSlot = tag<Op<Promise<readonly Phone[]>, void>>({ label: "api.phones" });

const forgetSlot = tag<Op<Promise<boolean>, { id: string }>>({ label: "api.forget" });

/** An open page hears something at least this often, so that nobody closes the line. */
const PULSE = 15_000;

type Asked = {
  readonly request: Request;
  readonly url: URL;
  /** The parts of the path that have a name. */
  readonly at: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly closing: AbortSignal;
};

const asked = z.custom<Asked>();

const no = operation({
  label: "api.no",
  input: z.object({ status: z.number(), why: z.string() }),
  run: (_, { input: { status, why } }) => Response.json({ why }, { status }),
});

/** What a change gave: the new state, or why not. */
const changed = operation({
  label: "api.changed",
  input: z.object({ got: z.custom<Changed>(), task: z.optional(z.string()) }),
  depends: { no },
  run: ({ no }, { input: { got, task } }) => {
    if (got.kind === "no") {
      return no.run({ input: { status: got.thread ? 409 : 404, why: got.why } });
    }
    return Response.json({ kind: got.kind, task, thread: got.thread });
  },
});

const sentShape = z.object({
  text: z.optional(z.string().check(z.minLength(1))),
  /** Bring the work of this thread in first. */
  take: z.optional(z.string()),
  /** A new thread that knows this one, up to the end of a task. */
  branch: z.optional(z.object({ thread: z.string(), after: z.optional(z.string()) })),
  by: z._default(z.string(), "api"),
  how: z.optional(z.enum(["next", "now"])),
  /** Start it at this time, in milliseconds. */
  notBefore: z.optional(z.number()),
  /** What `POST /files` gave. */
  files: z.optional(copiesShape),
  project: z.optional(z.string()),
  agent: z.optional(z.string()),
  /** The machine for a new thread. */
  on: z.optional(z.string()),
  /** How the agent of a new thread works. */
  way: z.optional(wayShape),
  /** The task is done only when this command passes. It must fail now. */
  check: z.optional(z.string().check(z.minLength(1))),
});

const send = operation({
  label: "api.sendTask",
  input: asked,
  depends: { send: sendSlot.required, inWay, changed, no },
  run: async ({ send, inWay, changed, no }, { input: { at, body, request }, random }) => {
    const sent = sentShape.safeParse(body);
    if (!sent.success) return no.run({ input: { status: 400, why: z.prettifyError(sent.error) } });
    if (!sent.data.text && sent.data.take === undefined) {
      return no.run({ input: { status: 400, why: "A task needs words." } });
    }

    // The same key twice is one task. So a caller can repeat a call that got no answer.
    const id = request.headers.get("idempotency-key") || random.uuid();
    const { way, ...task } = sent.data;
    const text = task.text && inWay.run({ input: { text: task.text, way } });
    const got = await send.run({ input: { ...task, text, way, thread: at.thread ?? "", id } });
    return changed.run({ input: { got, task: id } });
  },
});

/** Everything else that a person says. The path gives the kind, and the task when there is one. */
const say = operation({
  label: "api.say",
  input: z.object({ kind: z.string(), asked }),
  depends: { tell: tellSlot.required, changed, no },
  run: async ({ tell, changed, no }, { input: { kind, asked } }) => {
    const body = z.record(z.string(), z.unknown()).safeParse(asked.body ?? {});
    const { thread = "", task } = asked.at;
    const said = saidShape.safeParse({ by: "api", ...body.data, kind, task });
    if (!said.success) return no.run({ input: { status: 400, why: z.prettifyError(said.error) } });

    const got = await tell.run({ input: { thread, said: said.data } });
    return changed.run({ input: { got } });
  },
});

const answer = operation({
  label: "api.answer",
  input: asked,
  depends: { say },
  run: ({ say }, { input }) => say.run({ input: { kind: "answer", asked: input } }),
});

const stop = operation({
  label: "api.stop",
  input: asked,
  depends: { say },
  run: ({ say }, { input }) => say.run({ input: { kind: "stop", asked: input } }),
});

const go = operation({
  label: "api.go",
  input: asked,
  depends: { say },
  run: ({ say }, { input }) => say.run({ input: { kind: "go", asked: input } }),
});

/** New words for a waiting task, or another place in the list. */
const patch = operation({
  label: "api.patch",
  input: asked,
  depends: { say },
  run: ({ say }, { input }) => {
    const words = z.object({ text: z.string() }).safeParse(input.body);
    return say.run({ input: { kind: words.success ? "edit" : "move", asked: input } });
  },
});

const drop = operation({
  label: "api.drop",
  input: asked,
  depends: { say },
  run: ({ say }, { input }) => say.run({ input: { kind: "drop", asked: input } }),
});

/** Another account pays from now on. */
const use = operation({
  label: "api.use",
  input: asked,
  depends: { say },
  run: ({ say }, { input }) => say.run({ input: { kind: "use", asked: input } }),
});

/** Another machine works on it from now on. */
const on = operation({
  label: "api.on",
  input: asked,
  depends: { say },
  run: ({ say }, { input }) => say.run({ input: { kind: "on", asked: input } }),
});

const list = operation({
  label: "api.list",
  input: asked,
  depends: { find: findSlot.required, alarms: alarmsSlot.required },
  run: async ({ find, alarms }, { input: { url } }) => {
    const project = url.searchParams.get("project") ?? undefined;
    const threads = await find.run({ input: { project } });
    return Response.json({ threads, alarms: await alarms.run() });
  },
});

const show = operation({
  label: "api.show",
  input: asked,
  depends: { state: stateSlot.required, no },
  run: async ({ state, no }, { input: { at } }) => {
    const { thread: id = "" } = at;
    const thread = await state.run({ input: { thread: id } });
    if (!thread) return no.run({ input: { status: 404, why: `There is no "${id}".` } });
    return Response.json({ thread });
  },
});

const why = operation({
  label: "api.why",
  input: asked,
  depends: { why: whySlot.required, no },
  run: async ({ why, no }, { input: { at } }) => {
    const { thread: id = "" } = at;
    const got = await why.run({ input: { thread: id } });
    return got
      ? Response.json(got)
      : no.run({ input: { status: 404, why: `There is no "${id}".` } });
  },
});

const hosts = operation({
  label: "api.hostList",
  input: asked,
  depends: { hosts: hostsSlot.required },
  run: async ({ hosts }) => Response.json(await hosts.run()),
});

/** How well the last days went. */
const numbers = operation({
  label: "api.numbersOf",
  input: asked,
  depends: { last: numbersSlot.required, no },
  run: async ({ last, no }, { input: { url } }) => {
    const given = z
      .object({ days: z.int().check(z.gte(1), z.lte(DAYS)) })
      .safeParse({ days: Number(url.searchParams.get("days") ?? 1) });
    if (!given.success) return no.run({ input: { status: 400, why: `1 to ${DAYS} days.` } });
    return Response.json({ sums: await last.run({ input: given.data }) });
  },
});

/** A code for a new machine. */
const addHost = operation({
  label: "api.addOneHost",
  input: asked,
  depends: { add: addHostSlot.required, no },
  run: async ({ add, no }, { input: { body } }) => {
    const given = z.object({ name: z.string() }).safeParse(body);
    if (!given.success) return no.run({ input: { status: 400, why: "It needs a name." } });

    const got = await add.run({ input: given.data });
    if (got.kind === "no") return no.run({ input: { status: 409, why: got.why } });
    return Response.json(got);
  },
});

const removeHost = operation({
  label: "api.removeOneHost",
  input: asked,
  depends: { remove: removeHostSlot.required, no },
  run: async ({ remove, no }, { input: { at } }) => {
    const { host: name = "" } = at;
    if (await remove.run({ input: { name } })) return Response.json({ name });
    return no.run({ input: { status: 404, why: `There is no machine "${name}".` } });
  },
});

const look = operation({
  label: "api.look",
  input: asked,
  depends: { press: pressSlot.required },
  run: async ({ press }) => Response.json(await press.run()),
});

/** A link that signs in one phone or computer. */
const invite = operation({
  label: "api.inviteOne",
  input: asked,
  depends: { invite: inviteSlot.required, no },
  run: async ({ invite, no }, { input: { body } }) => {
    const given = z.object({ name: z.string().check(z.minLength(1)) }).safeParse(body);
    if (!given.success) return no.run({ input: { status: 400, why: "It needs a name." } });
    return Response.json(await invite.run({ input: given.data }));
  },
});

const phones = operation({
  label: "api.phoneList",
  input: asked,
  depends: { phones: phonesSlot.required },
  run: async ({ phones }) => Response.json({ phones: await phones.run() }),
});

const forget = operation({
  label: "api.forgetOne",
  input: asked,
  depends: { forget: forgetSlot.required, no },
  run: async ({ forget, no }, { input: { at } }) => {
    const { phone: id = "" } = at;
    if (await forget.run({ input: { id } })) return Response.json({ id });
    return no.run({ input: { status: 404, why: `There is no "${id}".` } });
  },
});

/** Each line as an event, with its number. A client that comes back says the last one it has. */
const events = operation({
  label: "api.events",
  input: z.object({ thread: z.string(), after: z.number(), until: z.instanceof(AbortSignal) }),
  depends: { follow: followSlot.required },
  run: ({ follow }, { input, clock }) => {
    const left = new AbortController();
    const until = AbortSignal.any([input.until, left.signal]);
    const news = follow.run({ input: { ...input, until } });
    const text = new TextEncoder();
    let next = news.next();

    return new ReadableStream<Uint8Array>({
      async pull(out) {
        const quiet = new AbortController();
        const pulse = clock.sleep(PULSE, quiet.signal).then(
          () => "pulse" as const,
          () => "pulse" as const,
        );
        const got = await Promise.race([next, pulse]);
        quiet.abort();
        if (got === "pulse") return out.enqueue(text.encode(": still here\n\n"));
        if (got.done) return out.close();

        next = news.next();
        const { value } = got;
        const frame =
          value.kind === "line"
            ? `id: ${value.line.n}\ndata: ${JSON.stringify(value.line)}\n\n`
            : `event: grow\ndata: ${JSON.stringify(value.text)}\n\n`;
        out.enqueue(text.encode(frame));
      },
      cancel: () => left.abort(),
    });
  },
});

const lines = operation({
  label: "api.lines",
  input: asked,
  depends: { read: readSlot.required, state: stateSlot.required, events, no },
  run: async ({ read, state, events, no }, { input: { at, url, request, closing } }) => {
    const { thread = "" } = at;
    const last = request.headers.get("last-event-id") ?? url.searchParams.get("after") ?? "0";
    if (!/^\d{1,15}$/.test(last)) {
      return no.run({ input: { status: 400, why: `"${last}" is not the number of a line.` } });
    }
    if (!(await state.run({ input: { thread } }))) {
      return no.run({ input: { status: 404, why: `There is no "${thread}".` } });
    }

    const after = Number(last);
    if (!request.headers.get("accept")?.includes("text/event-stream")) {
      return Response.json({ lines: await read.run({ input: { thread, after } }) });
    }

    const until = AbortSignal.any([request.signal, closing]);
    return new Response(events.run({ input: { thread, after, until } }), {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
    });
  },
});

type Route = Op<Response | Promise<Response>, Asked>;

const routes: readonly (readonly [method: string, path: string, op: Route])[] = [
  ["GET", "/threads", list],
  ["GET", "/threads/:thread", show],
  ["GET", "/threads/:thread/lines", lines],
  ["GET", "/threads/:thread/why", why],
  ["POST", "/threads/:thread/tasks", send],
  ["PATCH", "/threads/:thread/tasks/:task", patch],
  ["DELETE", "/threads/:thread/tasks/:task", drop],
  ["POST", "/threads/:thread/answers", answer],
  ["POST", "/threads/:thread/stop", stop],
  ["POST", "/threads/:thread/use", use],
  ["POST", "/threads/:thread/on", on],
  ["POST", "/threads/:thread/go", go],
  ["GET", "/numbers", numbers],
  ["GET", "/hosts", hosts],
  ["POST", "/hosts/look", look],
  ["POST", "/hosts", addHost],
  ["DELETE", "/hosts/:host", removeHost],
  ["GET", "/phones", phones],
  ["POST", "/phones", invite],
  ["DELETE", "/phones/:phone", forget],
];

/** The parts of a path that fit a route. */
const match = operation({
  label: "api.match",
  input: z.object({ method: z.string(), path: z.string() }),
  run: (_, { input: { method, path } }) => {
    const parts = path.split("/");
    for (const [verb, pattern, op] of routes) {
      const names = pattern.split("/");
      const fits =
        verb === method &&
        names.length === parts.length &&
        names.every((name, i) => (name.startsWith(":") ? parts[i] !== "" : name === parts[i]));
      if (!fits) continue;

      const at = names.flatMap((name, i) =>
        name.startsWith(":") ? [[name.slice(1), decodeURIComponent(parts[i] ?? "")]] : [],
      );
      return { op, at: z.record(z.string(), z.string()).parse(Object.fromEntries(at)) };
    }
    return undefined;
  },
});

/** Only someone with the key gets in. */
const allowed = operation({
  label: "api.allowed",
  input: z.object({ header: z.nullable(z.string()) }),
  depends: { key: key.required },
  run: ({ key }, { input: { header } }) => {
    const given = new Bun.CryptoHasher("sha256").update(header ?? "").digest();
    const right = new Bun.CryptoHasher("sha256").update(`Bearer ${key}`).digest();
    return crypto.timingSafeEqual(given, right);
  },
});

export const api = capsule({
  label: "api",
  config: {
    /** Who has it may do all. */
    key: key.required,
    send: sendSlot.required,
    tell: tellSlot.required,
    state: stateSlot.required,
    find: findSlot.required,
    alarms: alarmsSlot.required,
    numbers: numbersSlot.required,
    read: readSlot.required,
    follow: followSlot.required,
    why: whySlot.required,
    hosts: hostsSlot.required,
    press: pressSlot.required,
    addHost: addHostSlot.required,
    removeHost: removeHostSlot.required,
    invite: inviteSlot.required,
    phones: phonesSlot.required,
    forget: forgetSlot.required,
  },
  exports: { allowed },
  hooks: {
    async start({ next, closing, log }): Promise<Handler> {
      await next();

      const answerTo = async (request: Request, scope: Scope.Handle) => {
        const url = new URL(request.url);
        const got = scope.settle(match, {
          input: { method: request.method, path: url.pathname },
        });
        // A bad path is the fault of the caller: as a value, it does not mark this server as failed.
        if (got.status !== "success") {
          return Response.json({ why: "This is not JSON, or not a path." }, { status: 400 });
        }

        const found = got.value;
        if (!found) return Response.json({ why: "There is no such call." }, { status: 404 });

        const header = request.headers.get("authorization");
        if (!scope.run(allowed, { input: { header } })) {
          return Response.json({ why: "The key is missing or wrong." }, { status: 401 });
        }

        const text = await request.text();
        const body = text ? z.json().parse(JSON.parse(text)) : undefined;
        const { op, at } = found;
        return scope.run(op, { input: { request, url, at, body, closing } });
      };

      return {
        fetch: async (request, scope) => {
          try {
            return await answerTo(request, scope);
          } catch (error) {
            if (error instanceof SyntaxError) {
              return Response.json({ why: "This is not JSON, or not a path." }, { status: 400 });
            }
            log.error("api: a call broke", { path: new URL(request.url).pathname });
            return Response.json({ why: "The server had a fault." }, { status: 500 });
          }
        },
      };
    },
  },
});
