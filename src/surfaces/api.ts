import type { Handler } from "@tinkered/bun";
import { capsule, operation, tag, type Operation, type Scope } from "@tinkered/core";
import { z } from "zod/mini";

import type { Alarm } from "@/alarms/shape";
import {
  type Head,
  type Make,
  type Shown as OneRecord,
  type Write,
  writeShape,
} from "@/entities/shapes";
import { DAYS, type Sums } from "@/numbers/shape";
import { type Paused, pausedShape } from "@/pauses";
import type { Following, Kept, Shown } from "@/presets";
import type { Instructed, Instructions } from "@/presets/instructions";
import type { Migrated, Planned } from "@/presets/migration";
import { type MemoryShown, type Moves, movesShape } from "@/presets/shapes";
import { type Recorded, usedSlot } from "@/records/shape";
import type { Kept as KeptScreens } from "@/screens";
import type { Kept as KeptSecret } from "@/secrets";
import { guardSlot, type Listed } from "@/secrets/shapes";
import type { Row } from "@/stores/slots";
import type { Phone } from "@/surfaces/phones";
import { type Need, type Program, type Right, rightShape } from "@/surfaces/programs";
import type { Followed } from "@/surfaces/webhooks";
import { wantShape } from "@/surfaces/webhooks/kept";
import type { Changed } from "@/thread/change";
import type { News } from "@/thread/harness";
import type { Machines } from "@/thread/looks";
import { type Said, saidShape } from "@/thread/said";
import { copiesShape, type Line, type Thread } from "@/thread/shapes";
import type { Why } from "@/thread/why";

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
  role?: string | undefined;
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

const recordsSlot = tag<Op<Promise<readonly Recorded[]>, { days: number }>>({
  label: "api.records",
});

const numbersSlot = tag<Op<Promise<Sums>, { days: number }>>({ label: "api.numbers" });

const removeSlot = tag<Op<Promise<Changed>, { thread: string; by: string }>>({
  label: "api.remove",
});

const readSlot = tag<
  Op<Promise<readonly Line[]>, { thread: string; after: number; most?: number | undefined }>
>({ label: "api.read" });

const followSlot = tag<
  Op<AsyncGenerator<News, void>, { thread: string; after: number; until: AbortSignal }>
>({ label: "api.follow" });

const whySlot = tag<Op<Promise<Why | undefined>, { thread: string }>>({ label: "api.why" });

const hostsSlot = tag<Op<Promise<Machines>, void>>({ label: "api.hosts" });

const pausesSlot = tag<Op<Promise<readonly Paused[]>, void>>({ label: "api.pauses" });

const turnSlot = tag<
  Op<Promise<void>, { kind: Paused["kind"]; name: string; by: string; on: boolean }>
>({ label: "api.turn" });

/** The accounts that the projects name. */
const accountsSlot = tag<Op<{ accounts: string[] }, void>>({ label: "api.accounts" });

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

const whoSlot = tag<Op<Promise<Program | undefined>, { key: string }>>({ label: "api.who" });

const keysSlot = tag<Op<Promise<readonly Program[]>, void>>({ label: "api.keys" });

const addKeySlot = tag<Op<Promise<string>, { name: string; may: Right[] }>>({
  label: "api.addKey",
});

const removeKeySlot = tag<Op<Promise<boolean>, { name: string }>>({ label: "api.removeKey" });

const presetsSlot = tag<Op<Promise<readonly Shown[]>, void>>({ label: "api.presets" });

const showPresetSlot = tag<
  Op<Promise<{ preset: string; version: number; text: string } | undefined>, { name: string }>
>({ label: "api.showPreset" });

const savePresetSlot = tag<Op<Promise<Kept>, { text: string; by: string }>>({
  label: "api.savePreset",
});

const selectPresetSlot = tag<Op<Promise<Kept>, { project: string; preset: string; by: string }>>({
  label: "api.selectPreset",
});

const followingSlot = tag<Op<Promise<readonly Following[]>, void>>({ label: "api.following" });

const plannedSlot = tag<
  Op<Promise<Planned>, { project: string; preset: string; moves?: Moves | undefined }>
>({ label: "api.planned" });

const migrateSlot = tag<
  Op<
    Promise<Migrated>,
    { project: string; preset: string; from: string; by: string; moves?: Moves | undefined }
  >
>({ label: "api.migrate" });

const memoriesSlot = tag<Op<Promise<readonly MemoryShown[]>, { project: string }>>({
  label: "api.memories",
});

const entitiesSlot = tag<Op<Promise<readonly Head[]>, { project?: string | undefined }>>({
  label: "api.entities",
});

const makesSlot = tag<Op<Promise<readonly Make[]>, void>>({ label: "api.makes" });

const showEntitySlot = tag<Op<Promise<OneRecord | undefined>, { project: string; key: string }>>({
  label: "api.showEntity",
});

const changeEntitySlot = tag<
  Op<
    Promise<{ kind: "done"; key: string } | { kind: "no"; why: string }>,
    { project: string; by: string; write: Write }
  >
>({ label: "api.changeEntity" });

const dropMemorySlot = tag<Op<Promise<boolean>, { project: string; id: number; by: string }>>({
  label: "api.dropMemory",
});

const instructionsSlot = tag<Op<Promise<Instructions | undefined>, { project: string }>>({
  label: "api.instructions",
});

const screensSlot = tag<Op<Promise<{ version: number; by: string; text: string }>, void>>({
  label: "api.screens",
});

const saveScreensSlot = tag<
  Op<Promise<KeptScreens>, { text: string; version: number; by: string }>
>({ label: "api.saveScreens" });

type Back = Op<Promise<KeptScreens>, { version: number; by: string }>;

const secretsSlot = tag<Op<Promise<readonly Listed[]>, void>>({ label: "api.secrets" });

const saveSecretSlot = tag<Op<Promise<KeptSecret>, { words: unknown; by: string }>>({
  label: "api.saveSecret",
});

type OneSecret = Op<Promise<boolean>, { name: string; by: string }>;

const removeSecretSlot = tag<OneSecret>({ label: "api.removeSecret" });
const closeSecretSlot = tag<OneSecret>({ label: "api.closeSecret" });

const undoScreensSlot = tag<Back>({ label: "api.undoScreens" });
const resetScreensSlot = tag<Back>({ label: "api.resetScreens" });

const instructSlot = tag<Op<Promise<Instructed>, { project: string; text: string; by: string }>>({
  label: "api.instruct",
});

type Want = z.infer<typeof wantShape>;

const followsSlot = tag<Op<Promise<readonly Followed[]>, { thread: string }>>({
  label: "api.follows",
});

const addFollowSlot = tag<
  Op<
    Promise<{ kind: "added"; id: string; secret: string } | { kind: "no"; why: string }>,
    { thread: string; url: string; want: Want[]; after?: number | undefined; by: string }
  >
>({ label: "api.addFollow" });

const removeFollowSlot = tag<Op<Promise<boolean>, { thread: string; id: string }>>({
  label: "api.removeFollow",
});

/** An open page hears something at least this often, so that nobody closes the line. */
const PULSE = 15_000;

type Asked = {
  readonly request: Request;
  readonly url: URL;
  /** The parts of the path that have a name. */
  readonly at: Readonly<Record<string, string>>;
  readonly body: unknown;
  /** The program that asks. None: it is you, with your own key. */
  readonly program?: string | undefined;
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
      // With a task, it is a new thread that we refuse.
      const unknown = task === undefined ? 404 : 400;
      return no.run({ input: { status: got.thread ? 409 : unknown, why: got.why } });
    }
    return Response.json({ kind: got.kind, task, thread: got.thread });
  },
});

const allSent = z.object({
  text: z.optional(z.string().check(z.minLength(1))),
  /** Bring the work of this thread in first. */
  take: z.optional(z.string()),
  /** A new thread that knows this one, up to the end of a task. */
  branch: z.optional(z.object({ thread: z.string(), after: z.optional(z.string()) })),
  by: z._default(z.string(), "api"),
  /** `immediate`: for the task that runs now. None: after the ones that wait. */
  delivery: z.optional(z.enum(["queued", "immediate"])),
  /** Start it at this time, in milliseconds. */
  notBefore: z.optional(z.number()),
  /** What `POST /files` gave. */
  files: z.optional(copiesShape),
  project: z.optional(z.string()),
  agent: z.optional(z.string()),
  /** The machine for a new thread. */
  on: z.optional(z.string()),
  /** Its role in the preset of the project. */
  role: z.optional(z.string()),
  /** The task is done only when this command passes. It must fail now. */
  check: z.optional(z.string().check(z.minLength(1))),
  anyway: z.optional(z.boolean()),
});

const sentShape = allSent.check(
  z.refine(({ text, take }) => Boolean(text) || take !== undefined, {
    error: "A task needs words.",
  }),
);

/** No, when there is a key in these words, and the caller did not say "anyway". */
const keyIn = operation({
  label: "api.keyIn",
  input: z.object({ body: z.unknown() }),
  depends: { guard: guardSlot.required },
  run: async ({ guard }, { input: { body } }) => {
    const {
      anyway,
      text: own,
      value,
      check,
      title,
    } = z.record(z.string(), z.unknown()).safeParse(body).data ?? {};
    if (anyway === true) return undefined;

    const text = [title, own, value, check].filter((one) => typeof one === "string").join("\n");
    const why = await guard.run({ input: { text } });
    return why === undefined ? undefined : Response.json({ why, isKey: true }, { status: 422 });
  },
});

/** What is wrong with a task, in our own words where we have them. */
const wrong = operation({
  label: "api.wrongTask",
  input: z.object({ error: z.custom<z.core.$ZodError>() }),
  depends: { no },
  run: ({ no }, { input: { error } }) => {
    const ours = error.issues.find(({ code }) => code === "custom");
    return no.run({ input: { status: 400, why: ours?.message ?? z.prettifyError(error) } });
  },
});

const send = operation({
  label: "api.sendTask",
  input: asked,
  depends: { send: sendSlot.required, changed, no, keyIn, wrong },
  run: async (
    { send, changed, no, keyIn, wrong },
    { input: { at, body, request, program }, random },
  ) => {
    const sent = sentShape.safeParse(body);
    if (!sent.success) return wrong.run({ input: { error: sent.error } });

    const stop = await keyIn.run({ input: { body } });
    if (stop) return stop;

    // The same key twice is one task. So a caller can repeat a call that got no answer.
    const id = request.headers.get("idempotency-key") || random.uuid();
    const { anyway: _sure, by, delivery, ...words } = sent.data;
    const how = delivery === "immediate" ? ("now" as const) : undefined;
    const task = { ...words, how, by: program ?? by };
    const got = await send.run({ input: { ...task, thread: at.thread ?? "", id } });
    return changed.run({ input: { got, task: id } });
  },
});

/** Everything else that a person says. The path gives the kind, and the task when there is one. */
const say = operation({
  label: "api.say",
  input: z.object({ kind: z.string(), asked }),
  depends: { tell: tellSlot.required, changed, no, keyIn },
  run: async ({ tell, changed, no, keyIn }, { input: { kind, asked } }) => {
    const body = z.record(z.string(), z.unknown()).safeParse(asked.body ?? {});
    const { thread = "", task } = asked.at;
    const said = saidShape.safeParse({
      by: "api",
      ...body.data,
      ...(asked.program === undefined ? {} : { by: asked.program }),
      kind,
      task,
    });
    if (!said.success) return no.run({ input: { status: 400, why: z.prettifyError(said.error) } });

    const stop = await keyIn.run({ input: { body: asked.body } });
    if (stop) return stop;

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

/** All of it goes, for good. */
const removeThread = operation({
  label: "api.removeThread",
  input: asked,
  depends: { remove: removeSlot.required, changed },
  run: async ({ remove, changed }, { input: { at } }) => {
    const got = await remove.run({ input: { thread: at.thread ?? "", by: "you" } });
    return changed.run({ input: { got } });
  },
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

const pauses = operation({
  label: "api.pauseList",
  input: asked,
  depends: { list: pausesSlot.required },
  run: async ({ list }) => Response.json({ paused: await list.run() }),
});

/** Why this cannot be paused. None: it can. A wrong name must not look like a pause. */
const noSuch = operation({
  label: "api.noSuch",
  input: pausedShape,
  depends: { hosts: hostsSlot.required, needs: accountsSlot.required },
  run: async ({ hosts, needs }, { input: { kind, name } }) => {
    if (kind === "all") return undefined;
    const all =
      kind === "machine"
        ? (await hosts.run()).hosts.map((host) => host.name)
        : needs.run().accounts;
    return all.includes(name)
      ? undefined
      : `There is no ${kind} "${name}". There is: ${all.join(", ")}.`;
  },
});

const pause = operation({
  label: "api.pause",
  input: asked,
  depends: { turn: turnSlot.required, noSuch, pauses, no },
  run: async ({ turn, noSuch, pauses, no }, { input }) => {
    const what = pausedShape.safeParse(input.body);
    if (!what.success) return no.run({ input: { status: 400, why: z.prettifyError(what.error) } });

    const why = await noSuch.run({ input: what.data });
    if (why !== undefined) return no.run({ input: { status: 404, why } });
    await turn.run({ input: { ...what.data, by: "you", on: true } });
    return pauses.run({ input });
  },
});

/** It goes on. Also a name that is not there any more: then nothing was paused. */
const resume = operation({
  label: "api.resume",
  input: asked,
  depends: { turn: turnSlot.required, pauses, no },
  run: async ({ turn, pauses, no }, { input }) => {
    const what = pausedShape.safeParse(input.body);
    if (!what.success) return no.run({ input: { status: 400, why: z.prettifyError(what.error) } });

    await turn.run({ input: { ...what.data, by: "you", on: false } });
    return pauses.run({ input });
  },
});

/** How well the last days went. */
/** How many days a call asks for. None: it is no good number. */
const daysOf = operation({
  label: "api.daysOf",
  input: asked,
  run: (_, { input: { url } }) => {
    const days = Number(url.searchParams.get("days") ?? 1);
    return Number.isInteger(days) && days >= 1 && days <= DAYS ? days : undefined;
  },
});

const numbers = operation({
  label: "api.numbersOf",
  input: asked,
  depends: { last: numbersSlot.required, daysOf, no },
  run: async ({ last, daysOf, no }, { input }) => {
    const days = daysOf.run({ input });
    if (days === undefined) return no.run({ input: { status: 400, why: `1 to ${DAYS} days.` } });
    return Response.json({ sums: await last.run({ input: { days } }) });
  },
});

/** Who was allowed what. */
const records = operation({
  label: "api.recordList",
  input: asked,
  depends: { last: recordsSlot.required, daysOf, no },
  run: async ({ last, daysOf, no }, { input }) => {
    const days = daysOf.run({ input });
    if (days === undefined) return no.run({ input: { status: 400, why: `1 to ${DAYS} days.` } });
    return Response.json({ records: await last.run({ input: { days } }) });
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

const keys = operation({
  label: "api.keyList",
  input: asked,
  depends: { keys: keysSlot.required },
  run: async ({ keys }) => Response.json({ keys: await keys.run() }),
});

/** A key for a program. Nobody sees it again. */
const addKey = operation({
  label: "api.addOneKey",
  input: asked,
  depends: { add: addKeySlot.required, no },
  run: async ({ add, no }, { input: { body } }) => {
    const given = z
      .object({
        name: z.string().check(z.regex(/^[\w.-]{1,40}$/)),
        may: z.array(rightShape).check(z.minLength(1)),
      })
      .safeParse(body);
    if (!given.success) {
      const why = 'It needs a name with no spaces, and "send", "read" or "answer".';
      return no.run({ input: { status: 400, why } });
    }
    return Response.json({ ...given.data, key: await add.run({ input: given.data }) });
  },
});

const removeKey = operation({
  label: "api.removeOneKey",
  input: asked,
  depends: { remove: removeKeySlot.required, no },
  run: async ({ remove, no }, { input: { at } }) => {
    const { key: name = "" } = at;
    if (await remove.run({ input: { name } })) return Response.json({ name });
    return no.run({ input: { status: 404, why: `There is no key "${name}".` } });
  },
});

const webhooks = operation({
  label: "api.webhookList",
  input: asked,
  depends: { follows: followsSlot.required },
  run: async ({ follows }, { input: { at } }) =>
    Response.json({ webhooks: await follows.run({ input: { thread: at.thread ?? "" } }) }),
});

/** A program wants a call when this thread asks something, or when a task of it is over. */
const follow = operation({
  label: "api.followOne",
  input: asked,
  depends: { add: addFollowSlot.required, no },
  run: async ({ add, no }, { input: { at, body, program = "api" } }) => {
    const given = z
      .object({
        url: z.string(),
        want: z.array(wantShape).check(z.minLength(1)),
        after: z.optional(z.int().check(z.gte(0))),
      })
      .safeParse(body);
    if (!given.success) {
      return no.run({ input: { status: 400, why: z.prettifyError(given.error) } });
    }

    const input = { ...given.data, thread: at.thread ?? "", by: program };
    const got = await add.run({ input });
    if (got.kind === "no") return no.run({ input: { status: 409, why: got.why } });
    return Response.json({ id: got.id, secret: got.secret });
  },
});

const unfollow = operation({
  label: "api.unfollowOne",
  input: asked,
  depends: { remove: removeFollowSlot.required, no },
  run: async ({ remove, no }, { input: { at } }) => {
    const { thread = "", webhook: id = "" } = at;
    if (await remove.run({ input: { thread, id } })) return Response.json({ id });
    return no.run({ input: { status: 404, why: `There is no webhook "${id}".` } });
  },
});

const presets = operation({
  label: "api.presetList",
  input: asked,
  depends: { presets: presetsSlot.required },
  run: async ({ presets }) => Response.json({ presets: await presets.run() }),
});

const showPreset = operation({
  label: "api.showOnePreset",
  input: asked,
  depends: { show: showPresetSlot.required, no },
  run: async ({ show, no }, { input: { at } }) => {
    const { preset: name = "" } = at;
    const got = await show.run({ input: { name } });
    if (got) return Response.json(got);
    return no.run({ input: { status: 404, why: `There is no preset "${name}".` } });
  },
});

/** Its text is the next version, when it is right. */
const savePreset = operation({
  label: "api.saveOnePreset",
  input: asked,
  depends: { save: savePresetSlot.required, no },
  run: async ({ save, no }, { input: { body } }) => {
    const given = z.object({ text: z.string(), by: z._default(z.string(), "api") }).safeParse(body);
    if (!given.success) {
      return no.run({ input: { status: 400, why: z.prettifyError(given.error) } });
    }

    const got = await save.run({ input: given.data });
    if (got.kind === "no") return no.run({ input: { status: 400, why: got.why.join("\n") } });
    return Response.json({ ...got.pin, isNew: got.isNew });
  },
});

/** Each project, and the preset that it follows. */
const projects = operation({
  label: "api.projectList",
  input: asked,
  depends: { following: followingSlot.required },
  run: async ({ following }) => {
    const all = await following.run();
    return Response.json({
      projects: all.map(({ project, pin }) => ({ project, ...pin })),
    });
  },
});

const selectPreset = operation({
  label: "api.selectOnePreset",
  input: asked,
  depends: { select: selectPresetSlot.required, no },
  run: async ({ select, no }, { input: { at, body } }) => {
    const { project = "" } = at;
    const shape = z.object({ preset: z.string(), by: z._default(z.string(), "api") });
    const given = shape.safeParse(body);
    if (!given.success) {
      return no.run({ input: { status: 400, why: z.prettifyError(given.error) } });
    }

    const got = await select.run({ input: { project, ...given.data } });
    if (got.kind === "no") return no.run({ input: { status: 400, why: got.why.join("\n") } });
    return Response.json({ project, ...got.pin, isNew: got.isNew });
  },
});

/** What a migration to this preset does. It changes nothing. */
const planMigration = operation({
  label: "api.planMigration",
  input: asked,
  depends: { planned: plannedSlot.required, no },
  run: async ({ planned, no }, { input: { at, url } }) => {
    const { project = "" } = at;
    const preset = url.searchParams.get("preset") ?? "";

    // Each one says where the memories of a place go: "notes/doer=notes/builder".
    const pairs = url.searchParams.getAll("move").map((text) => {
      const [from = "", to = ""] = text.split("=");
      return [from, to];
    });
    const moves = Object.fromEntries(pairs);
    const got = await planned.run({ input: { project, preset, moves } });
    if (got.kind === "no") return no.run({ input: { status: 400, why: got.why.join("\n") } });
    return Response.json(got.plan);
  },
});

const migrate = operation({
  label: "api.migrateOne",
  input: asked,
  depends: { migrate: migrateSlot.required, no },
  run: async ({ migrate, no }, { input: { at, body } }) => {
    const { project = "" } = at;
    const shape = z.object({
      preset: z.string(),
      from: z.string(),
      moves: z.optional(movesShape),
      by: z._default(z.string(), "api"),
    });
    const given = shape.safeParse(body);
    if (!given.success) {
      return no.run({ input: { status: 400, why: z.prettifyError(given.error) } });
    }

    const got = await migrate.run({ input: { project, ...given.data } });
    if (got.kind === "no") return no.run({ input: { status: 409, why: got.why.join("\n") } });
    return Response.json(got.plan);
  },
});

/** What agents kept for the later ones. */
const memories = operation({
  label: "api.memoryList",
  input: asked,
  depends: { memories: memoriesSlot.required },
  run: async ({ memories }, { input: { at } }) => {
    const { project = "" } = at;
    return Response.json({ memories: await memories.run({ input: { project } }) });
  },
});

const dropMemory = operation({
  label: "api.forgetMemory",
  input: asked,
  depends: { drop: dropMemorySlot.required, no },
  run: async ({ drop, no }, { input: { at, url } }) => {
    const { project = "", memory = "" } = at;
    const by = url.searchParams.get("by") ?? "api";
    const isGone = await drop.run({ input: { project, id: Number(memory), by } });
    if (isGone) return Response.json({});
    return no.run({ input: { status: 404, why: `There is no memory ${memory}.` } });
  },
});

/** The records of a project, and what a person can create there. */
const listEntities = operation({
  label: "api.listEntities",
  input: asked,
  depends: { list: entitiesSlot.required, makes: makesSlot.required },
  run: async ({ list, makes }, { input: { at } }) => {
    const { project = "" } = at;
    const mine = (await makes.run()).filter((one) => one.project === project);
    return Response.json({ records: await list.run({ input: { project } }), makes: mine });
  },
});

/** One record with all its lines. */
const showEntity = operation({
  label: "api.showOneEntity",
  input: asked,
  depends: { show: showEntitySlot.required, no },
  run: async ({ show, no }, { input: { at } }) => {
    const { project = "", entity = "", n = "" } = at;
    const key = `${entity}/${n}`;
    const record = await show.run({ input: { project, key } });
    if (record) return Response.json({ record });
    return no.run({ input: { status: 404, why: `There is no record ${key} in "${project}".` } });
  },
});

const writeAsked = z.object({ kind: z.enum(["create", "comment", "transition"]), asked });

/** The change that a call asks for. The path says the kind. */
const entityWrite = operation({
  label: "api.entityWrite",
  input: writeAsked,
  run: (_, { input: { kind, asked }, random }) => {
    const { at, body, request, program = "" } = asked;
    const said = z.looseObject({}).safeParse(body ?? {});
    const own = request.headers.get("idempotency-key");
    return writeShape.safeParse({
      text: "",
      ...said.data,
      kind,
      // The same key twice is one line. Two programs can have the same one.
      id: own ? `${program} ${own}` : random.uuid(),
      ...(kind === "create" ? {} : { record: `${at.entity}/${at.n}` }),
    });
  },
});

/** A person creates a record, writes a line, or changes the state. */
const writeEntity = operation({
  label: "api.writeEntity",
  input: writeAsked,
  depends: { change: changeEntitySlot.required, entityWrite, no, keyIn },
  run: async ({ change, entityWrite, no, keyIn }, { input }) => {
    const { at, body, program } = input.asked;
    const { project = "" } = at;
    const write = entityWrite.run({ input });
    if (!write.success) {
      return no.run({ input: { status: 400, why: z.prettifyError(write.error) } });
    }

    const stop = await keyIn.run({ input: { body } });
    if (stop) return stop;

    const named = z.looseObject({ by: z.string() }).safeParse(body);
    const by = program ?? named.data?.by ?? "api";
    const got = await change.run({ input: { project, by, write: write.data } });
    if (got.kind === "no") return no.run({ input: { status: 409, why: got.why } });
    return Response.json({ record: got.key });
  },
});

const createEntity = operation({
  label: "api.createEntity",
  input: asked,
  depends: { write: writeEntity },
  run: ({ write }, { input }) => write.run({ input: { kind: "create", asked: input } }),
});

const commentEntity = operation({
  label: "api.commentEntity",
  input: asked,
  depends: { write: writeEntity },
  run: ({ write }, { input }) => write.run({ input: { kind: "comment", asked: input } }),
});

const moveEntity = operation({
  label: "api.moveEntity",
  input: asked,
  depends: { write: writeEntity },
  run: ({ write }, { input }) => write.run({ input: { kind: "transition", asked: input } }),
});

/** What a person wrote for each agent of a project. */
const showInstructions = operation({
  label: "api.showInstructions",
  input: asked,
  depends: { instructions: instructionsSlot.required },
  run: async ({ instructions }, { input: { at } }) => {
    const { project = "" } = at;
    const had = await instructions.run({ input: { project } });
    return Response.json(had ?? { version: 0, text: "" });
  },
});

const instruct = operation({
  label: "api.instructAgents",
  input: asked,
  depends: { instruct: instructSlot.required, no },
  run: async ({ instruct, no }, { input: { at, body } }) => {
    const { project = "" } = at;
    const given = z.object({ text: z.string(), by: z._default(z.string(), "api") }).safeParse(body);
    if (!given.success) {
      return no.run({ input: { status: 400, why: z.prettifyError(given.error) } });
    }

    const got = await instruct.run({ input: { project, ...given.data } });
    if (got.kind === "no") return no.run({ input: { status: 400, why: got.why } });
    return Response.json({ version: got.version, isNew: got.isNew });
  },
});

/** All screens as one text, and its version. */
const showScreens = operation({
  label: "api.showScreens",
  input: asked,
  depends: { screens: screensSlot.required },
  run: async ({ screens }) => Response.json(await screens.run()),
});

/** What came of a change of the screens. */
const screensSaid = operation({
  label: "api.screensSaid",
  input: z.custom<KeptScreens>(),
  depends: { no },
  run: ({ no }, { input: got }) =>
    got.kind === "no"
      ? no.run({ input: { status: 409, why: got.why.join("\n") } })
      : Response.json({ version: got.version, isNew: got.isNew }),
});

/** The version that you read. Another one came since: nothing changes. */
const from = { version: z.int(), by: z._default(z.string(), "api") };

const saveScreens = operation({
  label: "api.saveAllScreens",
  input: asked,
  depends: { save: saveScreensSlot.required, screensSaid, no },
  run: async ({ save, screensSaid, no }, { input: { body } }) => {
    const given = z.object({ ...from, text: z.string() }).safeParse(body);
    if (given.success) return screensSaid.run({ input: await save.run({ input: given.data }) });
    return no.run({ input: { status: 400, why: z.prettifyError(given.error) } });
  },
});

const turnScreensBack = operation({
  label: "api.turnScreensBack",
  input: asked,
  depends: {
    undo: undoScreensSlot.required,
    reset: resetScreensSlot.required,
    screensSaid,
    no,
  },
  run: async ({ undo, reset, screensSaid, no }, { input: { body } }) => {
    const given = z.object({ ...from, to: z.enum(["last", "first"]) }).safeParse(body);
    if (!given.success) {
      return no.run({ input: { status: 400, why: z.prettifyError(given.error) } });
    }

    const { to, ...input } = given.data;
    return screensSaid.run({ input: await (to === "last" ? undo : reset).run({ input }) });
  },
});

/** Your secrets, without their texts. */
const showSecrets = operation({
  label: "api.showSecrets",
  input: asked,
  depends: { secrets: secretsSlot.required },
  run: async ({ secrets }) => Response.json({ secrets: await secrets.run() }),
});

/** A new secret, or a change. With no `text`, it keeps the one that it has. */
const saveSecret = operation({
  label: "api.saveOneSecret",
  input: asked,
  depends: { save: saveSecretSlot.required, no },
  run: async ({ save, no }, { input: { at, body } }) => {
    const given = z.looseObject({ by: z._default(z.string(), "api") }).safeParse(body ?? {});
    if (!given.success) return no.run({ input: { status: 400, why: "This is no secret." } });

    const { by, ...words } = given.data;
    const got = await save.run({ input: { words: { ...words, name: at.secret }, by } });
    if (got.kind === "no") return no.run({ input: { status: 400, why: got.why.join("\n") } });
    return Response.json({ isNew: got.isNew });
  },
});

/** Deletes one, or with `/threads` takes each yes for it back. */
const endSecret = operation({
  label: "api.endSecret",
  input: asked,
  depends: { remove: removeSecretSlot.required, close: closeSecretSlot.required, no },
  run: async ({ remove, close, no }, { input: { at, url } }) => {
    const { secret: name = "" } = at;
    const end = url.pathname.endsWith("/threads") ? close : remove;
    if (await end.run({ input: { name, by: "api" } })) return Response.json({});
    return no.run({ input: { status: 404, why: `There is no secret "${name}".` } });
  },
});

type Route = Op<Response | Promise<Response>, Asked>;

const routes: readonly (readonly [need: Need, method: string, path: string, op: Route])[] = [
  ["read", "GET", "/threads", list],
  ["read", "GET", "/threads/:thread", show],
  ["own", "DELETE", "/threads/:thread", removeThread],
  ["read", "GET", "/threads/:thread/lines", lines],
  ["read", "GET", "/threads/:thread/why", why],
  ["send", "POST", "/threads/:thread/tasks", send],
  ["send", "PATCH", "/threads/:thread/tasks/:task", patch],
  ["send", "DELETE", "/threads/:thread/tasks/:task", drop],
  ["answer", "POST", "/threads/:thread/answers", answer],
  ["send", "POST", "/threads/:thread/stop", stop],
  ["own", "POST", "/threads/:thread/use", use],
  ["own", "POST", "/threads/:thread/on", on],
  ["send", "POST", "/threads/:thread/go", go],
  ["read", "GET", "/numbers", numbers],
  ["own", "GET", "/records", records],
  ["read", "GET", "/hosts", hosts],
  ["own", "POST", "/hosts/look", look],
  ["own", "POST", "/hosts", addHost],
  ["own", "DELETE", "/hosts/:host", removeHost],
  ["read", "GET", "/pauses", pauses],
  ["own", "POST", "/pauses", pause],
  ["own", "DELETE", "/pauses", resume],
  ["read", "GET", "/presets", presets],
  ["read", "GET", "/presets/:preset", showPreset],
  ["own", "POST", "/presets", savePreset],
  ["read", "GET", "/projects", projects],
  ["own", "POST", "/projects/:project/preset", selectPreset],
  ["own", "GET", "/projects/:project/migration", planMigration],
  ["own", "POST", "/projects/:project/migration", migrate],
  ["read", "GET", "/projects/:project/memory", memories],
  ["own", "DELETE", "/projects/:project/memory/:memory", dropMemory],
  ["read", "GET", "/projects/:project/entities", listEntities],
  ["send", "POST", "/projects/:project/entities", createEntity],
  ["read", "GET", "/projects/:project/entities/:entity/:n", showEntity],
  ["send", "POST", "/projects/:project/entities/:entity/:n/comments", commentEntity],
  // A state can mean that you agree, so a program cannot say it.
  ["own", "POST", "/projects/:project/entities/:entity/:n/transitions", moveEntity],
  ["read", "GET", "/projects/:project/instructions", showInstructions],
  ["own", "PUT", "/projects/:project/instructions", instruct],
  ["read", "GET", "/screens", showScreens],
  ["own", "PUT", "/screens", saveScreens],
  ["own", "POST", "/screens/back", turnScreensBack],
  ["own", "GET", "/secrets", showSecrets],
  ["own", "PUT", "/secrets/:secret", saveSecret],
  ["own", "DELETE", "/secrets/:secret", endSecret],
  ["own", "DELETE", "/secrets/:secret/threads", endSecret],
  ["own", "GET", "/phones", phones],
  ["own", "POST", "/phones", invite],
  ["own", "DELETE", "/phones/:phone", forget],
  ["own", "GET", "/keys", keys],
  ["own", "POST", "/keys", addKey],
  ["own", "DELETE", "/keys/:key", removeKey],
  ["read", "GET", "/threads/:thread/webhooks", webhooks],
  ["read", "POST", "/threads/:thread/webhooks", follow],
  ["read", "DELETE", "/threads/:thread/webhooks/:webhook", unfollow],
];

/** The parts of a path that fit a route. */
const match = operation({
  label: "api.match",
  input: z.object({ method: z.string(), path: z.string() }),
  run: (_, { input: { method, path } }) => {
    const parts = path.split("/");
    for (const [need, verb, pattern, op] of routes) {
      const names = pattern.split("/");
      const fits =
        verb === method &&
        names.length === parts.length &&
        names.every((name, i) => (name.startsWith(":") ? parts[i] !== "" : name === parts[i]));
      if (!fits) continue;

      const at = names.flatMap((name, i) =>
        name.startsWith(":") ? [[name.slice(1), decodeURIComponent(parts[i] ?? "")]] : [],
      );
      return { need, op, at: z.record(z.string(), z.string()).parse(Object.fromEntries(at)) };
    }
    return undefined;
  },
});

/** Your own key. */
const isOwn = operation({
  label: "api.isOwn",
  input: z.object({ header: z.string() }),
  depends: { key: key.required },
  run: ({ key }, { input: { header } }) => {
    const given = new Bun.CryptoHasher("sha256").update(header).digest();
    const right = new Bun.CryptoHasher("sha256").update(`Bearer ${key}`).digest();
    return crypto.timingSafeEqual(given, right);
  },
});

/** Your own key may do all, and the key of a program only what it says. */
const allowed = operation({
  label: "api.allowed",
  input: z.object({ header: z.nullable(z.string()), need: z.custom<Need>() }),
  depends: { isOwn, who: whoSlot.required, used: usedSlot.required },
  run: async ({ isOwn, who, used }, { input: { header, need } }) => {
    const text = header ?? "";
    if (isOwn.run({ input: { header: text } })) return { kind: "yes" } as const;

    const program = await who.run({ input: { key: text.replace(/^Bearer /, "") } });
    if (!program) return { kind: "no", status: 401, why: "The key is missing or wrong." } as const;
    const { name, may } = program;
    const can = need !== "own" && may.includes(need);
    used.run({ input: { what: can ? need : `refused: ${need}`, by: `the key "${name}"` } });
    if (can) return { kind: "yes", program: name } as const;
    const why = `The key "${name}" may not do this. It may: ${may.join(", ")}.`;
    return { kind: "no", status: 403, why } as const;
  },
});

export const api = capsule({
  label: "api",
  config: {
    /** Who has it may do all. */
    key: key.required,
    /** The keys of programs, which may do less. */
    who: whoSlot.required,
    keys: keysSlot.required,
    addKey: addKeySlot.required,
    removeKey: removeKeySlot.required,
    follows: followsSlot.required,
    addFollow: addFollowSlot.required,
    removeFollow: removeFollowSlot.required,
    send: sendSlot.required,
    tell: tellSlot.required,
    remove: removeSlot.required,
    state: stateSlot.required,
    find: findSlot.required,
    alarms: alarmsSlot.required,
    numbers: numbersSlot.required,
    /** Who was allowed what, and the use of each key. */
    records: recordsSlot.required,
    used: usedSlot.required,
    read: readSlot.required,
    follow: followSlot.required,
    why: whySlot.required,
    hosts: hostsSlot.required,
    /** What you paused, and the switch. */
    pauses: pausesSlot.required,
    turn: turnSlot.required,
    accounts: accountsSlot.required,
    presets: presetsSlot.required,
    showPreset: showPresetSlot.required,
    savePreset: savePresetSlot.required,
    selectPreset: selectPresetSlot.required,
    following: followingSlot.required,
    planned: plannedSlot.required,
    migrate: migrateSlot.required,
    memories: memoriesSlot.required,
    dropMemory: dropMemorySlot.required,
    /** The records of the projects. */
    entities: entitiesSlot.required,
    makes: makesSlot.required,
    showEntity: showEntitySlot.required,
    changeEntity: changeEntitySlot.required,
    instructions: instructionsSlot.required,
    instruct: instructSlot.required,
    screens: screensSlot.required,
    saveScreens: saveScreensSlot.required,
    undoScreens: undoScreensSlot.required,
    resetScreens: resetScreensSlot.required,
    /** It stops words with a key in them. */
    guard: guardSlot.required,
    secrets: secretsSlot.required,
    saveSecret: saveSecretSlot.required,
    removeSecret: removeSecretSlot.required,
    closeSecret: closeSecretSlot.required,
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
        const { need, op, at } = found;
        const may = await scope.run(allowed, { input: { header, need } });
        if (may.kind === "no") return Response.json({ why: may.why }, { status: may.status });

        const text = await request.text();
        const body = text ? z.json().parse(JSON.parse(text)) : undefined;
        const { program } = may;
        return scope.run(op, { input: { request, url, at, body, program, closing } });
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
