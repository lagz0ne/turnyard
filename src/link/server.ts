import type { Handler } from "@tinkered/bun";
import { capsule, operation, tag, type Operation, type Scope } from "@tinkered/core";
import { z } from "zod/mini";

import type { RecordAnswer, RecordAsk } from "@/entities/shapes";
import type { Projects } from "@/host/projects";
import type { Offer, Used } from "@/mediator/shapes";
import { countSlot, type Sums } from "@/numbers/shape";
import type { Recall, Recalled } from "@/presets/shapes";
import type { Wish, Wished } from "@/screens/shapes";
import { mineSlot, sendSlot } from "@/secrets/shapes";
import type { Row } from "@/stores/slots";
import type { Fact } from "@/thread/crew";
import type { Gone } from "@/thread/gone";
import type { Ask, HostHears, HostSays } from "@/thread/harness";
import type { Grown } from "@/thread/hint";
import type { Later, Line, Thread } from "@/thread/shapes";
import { homeOf } from "@/thread/view";

import { callBase, doneSlot, findSlot as packSlot, readSlot as pieceSlot, writeSlot } from "./base";
import { asks, type Call, LONG, VERSION, VERSION_HEADER } from "./contract";
import { callSecret } from "./secret";

// The server's side of the link. Each call names its machine by its key, and never in words. A
// machine reaches only the projects that name it, and writes only to the threads that it has.

type Op<T, I> = Operation.Handle<T, I>;

const joinSlot = tag<Op<Promise<{ name: string; key: string } | undefined>, { code: string }>>({
  label: "link.join",
});

const knownSlot = tag<Op<Promise<string | undefined>, { header: string | null }>>({
  label: "link.known",
});

const allowedSlot = tag<Op<readonly string[], { project: string }>>({ label: "link.allowed" });

const projectsSlot = tag<Op<Projects, { machine?: string | undefined }>>({
  label: "link.projects",
});

/** The accounts that you paused. */
const pausedSlot = tag<Op<Promise<readonly string[]>, void>>({ label: "link.paused" });

const nextSlot = tag<Op<Promise<Thread[]>, Ask & { host: string; until: AbortSignal }>>({
  label: "link.next",
});

const waitSlot = tag<
  Op<Promise<Thread | undefined>, { thread: string; rev: number; until: AbortSignal }>
>({ label: "link.wait" });

const readSlot = tag<
  Op<Promise<readonly Line[]>, { thread: string; after: number; most?: number | undefined }>
>({ label: "link.read" });

const saysSlot = tag<Op<Promise<HostHears>, { thread: string; host: string; says: HostSays }>>({
  label: "link.says",
});

const growSlot = tag<Op<Promise<void>, { all: Grown[] }>>({ label: "link.grow" });

const laterSlot = tag<Op<Promise<string | undefined>, Later>>({ label: "link.later" });

const screenSlot = tag<Op<Promise<Wished>, { thread: string; wish: Wish }>>({
  label: "link.screen",
});

const entitySlot = tag<Op<Promise<RecordAnswer>, { thread: string; ask: RecordAsk }>>({
  label: "link.entity",
});

const recallSlot = tag<Op<Promise<Recalled>, { thread: string; ask: Recall }>>({
  label: "link.recall",
});

const worksOnSlot = tag<Op<Promise<readonly string[]>, { host: string }>>({
  label: "link.worksOn",
});

const lookedSlot = tag<Op<Promise<void>, { host: string; facts: Fact[]; press: number }>>({
  label: "link.looked",
});

/** A machine came with a Turnyard that is too old. */
const oldSlot = tag<Op<Promise<void>, { host: string }>>({ label: "link.old" });

const countedSlot = tag<Op<Promise<void>, { sums: Sums }>>({ label: "link.counted" });

const pressedSlot = tag<
  Op<Promise<number>, { host: string; after: number; most: number; until: AbortSignal }>
>({ label: "link.pressed" });

const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({ label: "link.state" });

const findSlot = tag<Op<Promise<readonly Row[]>, { project?: string | undefined }>>({
  label: "link.find",
});

const wordsSlot = tag<Op<Promise<string>, { thread: string }>>({ label: "link.words" });

const goneSlot = tag<Op<Promise<Gone>, void>>({ label: "link.gone" });

const offerSlot = tag<Op<Promise<readonly Offer[]>, { project: string }>>({ label: "link.offer" });

const useSlot = tag<
  Op<Promise<Used>, { project: string; name: string; args: Record<string, unknown> }>
>({ label: "link.use" });

const gitSlot = tag<
  Op<Promise<Response | undefined>, { request: Request; project: string; rest: string[] }>
>({ label: "link.git" });

type Asked = { readonly host: string; readonly body: unknown; readonly until: AbortSignal };

const asked = z.custom<Asked>();

const no = operation({
  label: "link.no",
  input: z.object({ status: z.number(), why: z.string() }),
  run: (_, { input: { status, why } }) => Response.json({ why }, { status }),
});

/** This machine may see the project. */
const maySee = operation({
  label: "link.maySee",
  input: z.object({ host: z.string(), project: z.string() }),
  depends: { allowed: allowedSlot.required },
  run: ({ allowed }, { input: { host, project } }) =>
    allowed.run({ input: { project } }).includes(host),
});

/** A thread, as far as this machine may see it. */
const seen = operation({
  label: "link.seen",
  input: z.object({ host: z.string(), thread: z.string() }),
  depends: { state: stateSlot.required, maySee },
  run: async ({ state, maySee }, { input: { host, thread: id } }) => {
    const thread = await state.run({ input: { thread: id } });
    return thread && maySee.run({ input: { host, project: thread.project } }) ? thread : undefined;
  },
});

/** The thread is on this machine, also when the project does not name it any more: what is at work
 * ends there. */
const has = operation({
  label: "link.has",
  input: z.object({ host: z.string(), thread: z.string() }),
  depends: { state: stateSlot.required, homeOf },
  run: async ({ state, homeOf }, { input: { host, thread: id } }) => {
    const thread = await state.run({ input: { thread: id } });
    return thread !== undefined && homeOf.run({ input: { thread } }) === host;
  },
});

/** The settings of a machine, with a name that is new when they are. */
const settingsOf = operation({
  label: "link.settingsOf",
  input: z.object({ host: z.string() }),
  depends: { projects: projectsSlot.required, paused: pausedSlot.required },
  run: async ({ projects, paused: pausedNow }, { input: { host } }) => {
    const paused = await pausedNow.run();
    const all = Object.entries(projects.run({ input: { machine: host } })).map(
      ([name, { repo, ...more }]) => [name, repo === undefined ? more : { ...more, repo: "here" }],
    );
    const text = JSON.stringify(Object.fromEntries(all));
    const seen = new Bun.CryptoHasher("sha256").update(text).update(paused.join()).digest("hex");
    return { seen, paused, projects: z.record(z.string(), z.json()).parse(JSON.parse(text)) };
  },
});

const next = operation({
  label: "link.callNext",
  input: asked,
  depends: { settingsOf, next: nextSlot.required },
  run: async ({ settingsOf, next }, { input: { host, body, until } }) => {
    const { seen, ...ask } = asks.next.parse(body);
    const settings = await settingsOf.run({ input: { host } });
    if (settings.seen !== seen) return Response.json({ kind: "settings", ...settings });

    const threads = await next.run({ input: { ...ask, host, until } });
    return Response.json({ kind: "threads", threads });
  },
});

const wait = operation({
  label: "link.callWait",
  input: asked,
  depends: { has, wait: waitSlot.required },
  run: async ({ has, wait }, { input: { host, body, until } }) => {
    const { thread, rev } = asks.wait.parse(body);
    if (!(await has.run({ input: { host, thread } }))) return Response.json({});
    return Response.json({ thread: await wait.run({ input: { thread, rev, until } }) });
  },
});

const read = operation({
  label: "link.callRead",
  input: asked,
  depends: { seen, read: readSlot.required },
  run: async ({ seen, read }, { input: { host, body } }) => {
    const input = asks.read.parse(body);
    const there = await seen.run({ input: { host, thread: input.thread } });
    return Response.json({ lines: there ? await read.run({ input }) : [] });
  },
});

const says = operation({
  label: "link.callSays",
  input: asked,
  depends: { has, says: saysSlot.required },
  run: async ({ has, says }, { input: { host, body } }) => {
    const input = asks.says.parse(body);
    if (!(await has.run({ input: { host, thread: input.thread } }))) {
      return Response.json({ kind: "no", why: "This thread is not on this machine." });
    }
    return Response.json(await says.run({ input: { ...input, host } }));
  },
});

/** What the agents of a machine write. It counts for the threads that work there. */
const grow = operation({
  label: "link.callGrow",
  input: asked,
  depends: { worksOn: worksOnSlot.required, grow: growSlot.required, count: countSlot.required },
  run: async ({ worksOn, grow, count }, { input: { host, body } }) => {
    const { all, took } = asks.grow.parse(body);
    if (took !== undefined) count.run({ input: { name: "delay", value: took } });
    const here = new Set(await worksOn.run({ input: { host } }));
    await grow.run({ input: { all: all.filter(({ thread }) => here.has(thread)) } });
    return Response.json({});
  },
});

const looked = operation({
  label: "link.callLooked",
  input: asked,
  depends: { looked: lookedSlot.required },
  run: async ({ looked }, { input: { host, body } }) => {
    await looked.run({ input: { ...asks.looked.parse(body), host } });
    return Response.json({});
  },
});

/** The numbers of a machine. */
const counted = operation({
  label: "link.callCounted",
  input: asked,
  depends: { counted: countedSlot.required },
  run: async ({ counted }, { input: { body } }) => {
    await counted.run({ input: asks.counted.parse(body) });
    return Response.json({});
  },
});

const pressed = operation({
  label: "link.callPressed",
  input: asked,
  depends: { pressed: pressedSlot.required },
  run: async ({ pressed }, { input: { host, body, until } }) => {
    const { after } = asks.pressed.parse(body);
    return Response.json({
      press: await pressed.run({ input: { host, after, most: LONG, until } }),
    });
  },
});

const state = operation({
  label: "link.callState",
  input: asked,
  depends: { seen },
  run: async ({ seen }, { input: { host, body } }) => {
    const { thread } = asks.state.parse(body);
    return Response.json({ thread: await seen.run({ input: { host, thread } }) });
  },
});

const find = operation({
  label: "link.callFind",
  input: asked,
  depends: { maySee, find: findSlot.required },
  run: async ({ maySee, find }, { input: { host, body } }) => {
    const { project } = asks.find.parse(body);
    const may = maySee.run({ input: { host, project } });
    return Response.json({ rows: may ? await find.run({ input: { project } }) : [] });
  },
});

const words = operation({
  label: "link.callWords",
  input: asked,
  depends: { seen, words: wordsSlot.required },
  run: async ({ seen, words }, { input: { host, body } }) => {
    const { thread } = asks.words.parse(body);
    const there = await seen.run({ input: { host, thread } });
    return Response.json({ text: there ? await words.run({ input: { thread } }) : "" });
  },
});

const offer = operation({
  label: "link.callOffer",
  input: asked,
  depends: { maySee, offer: offerSlot.required },
  run: async ({ maySee, offer }, { input: { host, body } }) => {
    const { project } = asks.offer.parse(body);
    const may = maySee.run({ input: { host, project } });
    return Response.json({ tools: may ? await offer.run({ input: { project } }) : [] });
  },
});

/** The deleted threads of the projects that this machine may see. */
const gone = operation({
  label: "link.callGone",
  input: asked,
  depends: { maySee, gone: goneSlot.required },
  run: async ({ maySee, gone }, { input: { host } }) => {
    const { kept, ...all } = await gone.run();
    const may = all.gone.filter(({ project }) => maySee.run({ input: { host, project } }));
    return Response.json({ gone: may, kept });
  },
});

/** An agent there goes on at a later time. */
const later = operation({
  label: "link.callLater",
  input: asked,
  depends: { worksOn: worksOnSlot.required, later: laterSlot.required },
  run: async ({ worksOn, later }, { input: { host, body } }) => {
    const input = asks.later.parse(body);
    const here = await worksOn.run({ input: { host } });
    const why = here.includes(input.thread)
      ? await later.run({ input })
      : "This machine does not work on this thread.";
    return Response.json({ why });
  },
});

/** An agent there reads or writes the memory of its project. */
const recall = operation({
  label: "link.callRecall",
  input: asked,
  depends: { worksOn: worksOnSlot.required, recall: recallSlot.required },
  run: async ({ worksOn, recall }, { input: { host, body } }) => {
    const input = asks.recall.parse(body);
    const here = await worksOn.run({ input: { host } });
    const no: Recalled = { text: "This machine does not work on this thread.", good: false };
    return Response.json(here.includes(input.thread) ? await recall.run({ input }) : no);
  },
});

/** An agent there reads or changes the records of its project. */
const entity = operation({
  label: "link.callEntity",
  input: asked,
  depends: { worksOn: worksOnSlot.required, entity: entitySlot.required },
  run: async ({ worksOn, entity }, { input: { host, body } }) => {
    const input = asks.entity.parse(body);
    const here = await worksOn.run({ input: { host } });
    const no: RecordAnswer = { text: "This machine does not work on this thread.", good: false };
    return Response.json(here.includes(input.thread) ? await entity.run({ input }) : no);
  },
});

/** An agent there reads the screens, or wants to change one. */
const screen = operation({
  label: "link.callScreen",
  input: asked,
  depends: { worksOn: worksOnSlot.required, screen: screenSlot.required },
  run: async ({ worksOn, screen }, { input: { host, body } }) => {
    const input = asks.screen.parse(body);
    const here = await worksOn.run({ input: { host } });
    const no: Wished = {
      kind: "text",
      text: "This machine does not work on this thread.",
      good: false,
    };
    return Response.json(here.includes(input.thread) ? await screen.run({ input }) : no);
  },
});

/** The thread, when this machine works on it. */
const working = operation({
  label: "link.working",
  input: z.object({ host: z.string(), thread: z.string() }),
  depends: { worksOn: worksOnSlot.required, state: stateSlot.required },
  run: async ({ worksOn, state }, { input: { host, thread } }) => {
    const here = await worksOn.run({ input: { host } });
    return here.includes(thread) ? state.run({ input: { thread } }) : undefined;
  },
});

/** What an agent there may know of the secrets. */
const secrets = operation({
  label: "link.callSecrets",
  input: asked,
  depends: { working, mine: mineSlot.required },
  run: async ({ working, mine }, { input: { host, body } }) => {
    const { thread } = asks.secrets.parse(body);
    const who = await working.run({ input: { host, thread } });
    return Response.json({ secrets: who ? await mine.run({ input: { who } }) : [] });
  },
});

const use = operation({
  label: "link.callUse",
  input: asked,
  depends: { maySee, use: useSlot.required },
  run: async ({ maySee, use }, { input: { host, body } }) => {
    const input = asks.use.parse(body);
    const may = maySee.run({ input: { host, project: input.project } });
    const no: Used = { kind: "no", why: "This machine has no such project." };
    return Response.json(may ? await use.run({ input }) : no);
  },
});

const calls: Readonly<Record<Call, Op<Promise<Response>, Asked>>> = {
  next,
  wait,
  read,
  says,
  grow,
  looked,
  counted,
  pressed,
  state,
  find,
  words,
  offer,
  gone,
  later,
  recall,
  entity,
  screen,
  secrets,
  use,
};

const callShape = z.keyof(z.object(asks));

/** One call, with its words. */
const callOne = operation({
  label: "link.callOne",
  input: z.object({
    host: z.string(),
    name: z.string(),
    /** None: it was no JSON. */
    body: z.unknown(),
    until: z.instanceof(AbortSignal),
  }),
  depends: { ...calls, no },
  run: async (deps, { input: { host, name, body, until } }) => {
    const call = callShape.safeParse(name);
    if (!call.success) {
      return deps.no.run({ input: { status: 404, why: "There is no such call." } });
    }

    if (!asks[call.data].safeParse(body).success) {
      return deps.no.run({ input: { status: 400, why: "These are not the words of this call." } });
    }

    return deps[call.data].run({ input: { host, body, until } });
  },
});

/** A call with its words. */
const callWith = operation({
  label: "link.callWith",
  input: z.object({
    host: z.string(),
    name: z.string(),
    request: z.instanceof(Request),
    closing: z.instanceof(AbortSignal),
  }),
  depends: { callOne },
  run: async ({ callOne }, { input: { host, name, request, closing } }) => {
    // No JSON at all is a wrong word too.
    const body: unknown = await request.json().catch(() => undefined);
    const until = AbortSignal.any([request.signal, closing, AbortSignal.timeout(LONG)]);
    return callOne.run({ input: { host, name, body, until } });
  },
});

/** This version of the link is one that the server knows. Git has its own protocol, so it says none. */
const talks = operation({
  label: "link.talks",
  input: z.object({ name: z.string(), version: z.nullable(z.string()) }),
  run: (_, { input: { name, version } }) => name === "git" || version === VERSION,
});

/** The answer to a machine that speaks another version. The server says to you when one is too old. */
const refuse = operation({
  label: "link.refuse",
  input: z.object({ host: z.optional(z.string()), version: z.nullable(z.string()) }),
  depends: { old: oldSlot.required, no },
  run: async ({ old, no }, { input: { host, version } }) => {
    const isOld = Number(version) < Number(VERSION);
    if (isOld && host !== undefined) await old.run({ input: { host } });
    const why = isOld
      ? "Turnyard on this machine is too old for its server. Update it here."
      : "The server has an older Turnyard than this machine. Update the server first.";
    return no.run({ input: { status: 426, why } });
  },
});

/** A call that is no JSON. `over`: the server closes, and a long one must end. */
const wayShape = z.object({
  host: z.string(),
  request: z.instanceof(Request),
  project: z.string(),
  rest: z.array(z.string()),
  over: z.instanceof(AbortSignal),
});

/** Git for one project. */
const callGit = operation({
  label: "link.callGit",
  input: wayShape,
  depends: { maySee, git: gitSlot.required, no },
  run: async ({ maySee, git, no }, { input: { host, request, project, rest } }) => {
    const may = maySee.run({ input: { host, project } });
    const got = may ? await git.run({ input: { request, project, rest } }) : undefined;
    return got ?? no.run({ input: { status: 404, why: "There is no such repository." } });
  },
});

/** A packed base of one project. */
const callPack = operation({
  label: "link.callPack",
  input: wayShape,
  depends: { maySee, callBase, no },
  run: async ({ maySee, callBase, no }, { input: { host, ...input } }) =>
    maySee.run({ input: { host, project: input.project } })
      ? callBase.run({ input })
      : no.run({ input: { status: 404, why: "There is no such base." } }),
});

/** A request with a secret in it. `project`: here it is the thread. */
const callOut = operation({
  label: "link.callOut",
  input: wayShape,
  depends: { working, callSecret, no },
  run: async (deps, { input: { host, request, project: thread, over } }) => {
    const who = await deps.working.run({ input: { host, thread } });
    if (who) return deps.callSecret.run({ input: { request, who, over } });
    const why = "This machine does not work on this thread.";
    return deps.no.run({ input: { status: 403, why } });
  },
});

/** The calls that are no JSON. */
const ways = new Map([
  ["git", callGit],
  ["base", callPack],
  ["secret", callOut],
]);

/** A new machine with its code. */
const callJoin = operation({
  label: "link.callJoin",
  input: z.object({ header: z.nullable(z.string()) }),
  depends: { join: joinSlot.required, no },
  run: async ({ join, no }, { input: { header } }) => {
    const code = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    const got = await join.run({ input: { code } });
    if (got) return Response.json(got);
    return no.run({
      input: { status: 403, why: "This code is over, or someone used it. Ask for a new one." },
    });
  },
});

/** The saves of a machine come as one body. Nothing of it is read before the machine is known. */
const LARGE = 4 * 1024 ** 3;

/** A server that closes lets a request with a secret go on for this time. */
const LAST = 3000;

export const linkServer = capsule({
  label: "link",
  config: {
    join: joinSlot.required,
    /** The machine that has a key. */
    known: knownSlot.required,
    allowed: allowedSlot.required,
    projects: projectsSlot.required,
    paused: pausedSlot.required,
    next: nextSlot.required,
    wait: waitSlot.required,
    read: readSlot.required,
    says: saysSlot.required,
    grow: growSlot.required,
    /** The threads that a machine works on. */
    worksOn: worksOnSlot.required,
    looked: lookedSlot.required,
    old: oldSlot.required,
    /** The numbers of a machine, and one of ours about the line to it. */
    counted: countedSlot.required,
    count: countSlot.required,
    pressed: pressedSlot.required,
    state: stateSlot.required,
    find: findSlot.required,
    /** What the preset of a thread says to its agent. */
    words: wordsSlot.required,
    /** The tools of other servers. */
    offer: offerSlot.required,
    gone: goneSlot.required,
    later: laterSlot.required,
    recall: recallSlot.required,
    entity: entitySlot.required,
    screen: screenSlot.required,
    /** The secrets of a thread, and who sends a request with one. */
    secrets: mineSlot.required,
    send: sendSlot.required,
    use: useSlot.required,
    git: gitSlot.required,
    /** The packed bases. */
    findPack: packSlot.required,
    readPack: pieceSlot.required,
    writePack: writeSlot.required,
    donePack: doneSlot.required,
  },
  hooks: {
    async start({ config, next, closing, log }): Promise<Handler> {
      await next();

      const over = new AbortController();
      closing.addEventListener("abort", () => setTimeout(() => over.abort(), LAST), { once: true });

      const answerTo = async (request: Request, scope: Scope.Handle, parts: readonly string[]) => {
        const say = (status: number, why: string) => scope.run(no, { input: { status, why } });
        const [name = "", project = "", ...rest] = parts;
        const header = request.headers.get("authorization");
        const version = request.headers.get(VERSION_HEADER);
        const isKnown = scope.run(talks, { input: { name, version } });
        if (name === "join") {
          if (!isKnown) return scope.run(refuse, { input: { version } });
          return scope.run(callJoin, { input: { header } });
        }

        // Before anything of the body is read.
        const host = await scope.run(config.known, { input: { header } });
        if (host === undefined) return say(401, "The server does not know this machine.");
        if (!isKnown) return scope.run(refuse, { input: { host, version } });
        const at = { host, request, project, rest, over: over.signal };
        const large = ways.get(name);
        if (large) return scope.run(large, { input: at });

        return scope.run(callWith, { input: { host, name, request, closing } });
      };

      return {
        maxBody: LARGE,
        fetch: async (request, scope) => {
          const [, first, ...parts] = new URL(request.url).pathname.split("/");
          if (first !== "link") return undefined;
          try {
            return await answerTo(request, scope, parts.map(decodeURIComponent));
          } catch (error) {
            if (error instanceof URIError) {
              return Response.json({ why: "This is not a path." }, { status: 400 });
            }
            log.error("link: a call broke", { call: parts[0] ?? "" });
            return Response.json({ why: "The server had a fault." }, { status: 500 });
          }
        },
      };
    },
  },
});
