import {
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type InitializeResponse,
  type SessionConfigOption,
  type StopReason,
} from "@agentclientprotocol/sdk";
import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { missed, wordId, type Words } from "@/agents/missed";
import { about, nameOfWords, OURS } from "@/agents/words";
import type { Coder } from "@/host/accounts";
import type { Heard, Job, Said, Skills, Talk } from "@/host/agent";
import type { Box } from "@/host/boxes";
import type { Guest } from "@/host/guests";
import type { AsksPerson } from "@/host/wishes";
import type { Thread } from "@/thread/shapes";

import { hear, type Hearing, release } from "./hear";
import { connect, type News, type Wire } from "./wire";

// Each agent that speaks ACP, in one adapter. When it asks a person, it stops, and a new program
// loads its session and goes on with the answer.

type Loaded = Guest & {
  readonly name: string;
  /** The file of its program, and what the program gets. */
  readonly file: string;
  readonly args: readonly string[];
};

const findSlot = tag<Operation.Handle<Guest | undefined, { name: string }>>({ label: "acp.find" });

const loadSlot = tag<Operation.Handle<Promise<Loaded>, { name: string }>>({ label: "acp.load" });

const boxSlot = tag<
  Operation.Handle<Promise<Box>, { thread: Thread; agent: Coder; until?: AbortSignal | undefined }>
>({ label: "acp.box" });

/** From now on, this run hears when its agent asks the person. It answers a stop. */
const listenSlot = tag<Operation.Handle<() => void, { thread: string; hears: AsksPerson }>>({
  label: "acp.listen",
});

const BESIDE = "When you end your turn, each command that still runs is stopped.";

/** What its program finds in its environment, with the address of our gate and the pass. */
const envOf = operation({
  label: "acp.envOf",
  input: z.object({
    env: z.custom<Guest["env"]>(),
    box: z.custom<Box>(),
    model: z.optional(z.string()),
    skills: z.custom<Skills>(),
    role: z.optional(z.custom<Thread["role"]>()),
  }),
  run: (_, { input: { env, box, model = "", skills, role } }) => {
    const names = skills.names?.join(",") ?? "any";
    const all = Object.entries(env).map(([name, value]) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      const told = text.replaceAll("{url}", box.url).replaceAll("{pass}", box.pass);
      const more = told.replaceAll("{model}", model).replaceAll("{skills}", names);
      return [name, more.replaceAll("{maxContext}", String(role?.maxContext ?? "none"))];
    });
    return { ...box.env, ...Object.fromEntries(all) };
  },
});

/** Our words have their ids behind them. A program that loads the session shows them again. */
const markOf = operation({
  label: "acp.markOf",
  input: z.object({ ids: z.array(z.string()) }),
  run: (_, { input: { ids } }) => `(turnyard: ${ids.join(" ")})`,
});

const MARK = /\(turnyard: ([^)]*)\)/g;

/** The ids in the old words of a session. */
const knownIn = operation({
  label: "acp.knownIn",
  input: z.object({ news: z.custom<readonly News[]>() }),
  run: (_, { input: { news } }): ReadonlySet<string> => {
    const words = news.flatMap((one) => {
      if (one.kind !== "update" || one.update.sessionUpdate !== "user_message_chunk") return [];
      return one.update.content.type === "text" ? [one.update.content.text] : [];
    });
    const marks = [...words.join("").matchAll(MARK)];
    return new Set(marks.flatMap(([, ids = ""]) => ids.split(" ")));
  },
});

/** Why a call got no good answer, with the last words of the program. */
const whyOf = operation({
  label: "acp.whyOf",
  input: z.object({ error: z.unknown(), wire: z.custom<Wire>() }),
  run: (_, { input: { error, wire } }) => {
    const why = error instanceof Error ? error.message : "It failed.";
    const more = z.safeParse(z.object({ data: z.object({ message: z.string() }) }), error).data;
    return [why, more?.data.message, wire.trouble()].filter(Boolean).join(" ");
  },
});

type Session = {
  readonly id: string;
  readonly options: readonly SessionConfigOption[];
  /** The ids of what it heard already. */
  readonly known: ReadonlySet<string>;
  readonly fresh: boolean;
};

type Opening = {
  readonly wire: Wire;
  readonly hello: InitializeResponse;
  readonly box: Box;
  readonly words: string;
};

/** Where it works, and our tools and words for it. */
const commonOf = operation({
  label: "acp.commonOf",
  input: z.custom<Opening>(),
  run: (_, { input: { hello, box, words } }) => {
    const ours = hello.agentCapabilities?.sessionCapabilities?.systemPrompt;
    return {
      cwd: box.work,
      mcpServers: [
        {
          type: "http" as const,
          name: "turnyard",
          url: `${box.url}/mcp`,
          headers: [{ name: "Authorization", value: `Bearer ${box.pass}` }],
        },
      ],
      ...(ours && {
        systemPrompt: {
          mode: "append" as const,
          content: [{ type: "text" as const, text: words }],
        },
      }),
    };
  },
});

/** All that it says until the end of its answer. */
const hearAll = operation({
  label: "acp.hearAll",
  input: z.object({ wire: z.custom<Wire>() }),
  run: async (_, { input: { wire } }) => {
    const all: News[] = [];
    while (all.at(-1)?.kind !== "over") {
      const one = await wire.next();
      if (one.kind === "broke") throw new Error(`${one.why} ${wire.trouble()}`.trim());
      all.push(one);
    }
    return all;
  },
});

/** The old session of this thread. None: there is none, or the agent cannot load it. */
const loadSession = operation({
  label: "acp.loadSession",
  input: z.extend(z.object({ session: z.optional(z.string()) }), {
    opening: z.custom<Opening>(),
  }),
  depends: { commonOf, hearAll, knownIn },
  run: async ({ commonOf, hearAll, knownIn }, { input: { session, opening }, log }) => {
    const { wire, hello } = opening;
    if (session === undefined || !hello.agentCapabilities?.loadSession) return undefined;

    const common = commonOf.run({ input: opening });
    // It says all of its old words again, before its answer.
    const asked = wire
      .call(methods.agent.session.load, { ...common, sessionId: session })
      .then(
        (answer) => ({ options: answer?.configOptions ?? [] }),
        () => undefined,
      )
      .then((answer) => {
        wire.tell({ kind: "over", reason: "end_turn" });
        return answer;
      });
    const old = await hearAll.run({ input: { wire } });
    const answer = await asked;
    if (!answer) {
      log.warn("acp: a session is lost");
      return undefined;
    }
    const known = knownIn.run({ input: { news: old } });
    return { id: session, known, fresh: false, ...answer } satisfies Session;
  },
});

/** The old session, or a new one. */
const openSession = operation({
  label: "acp.openSession",
  input: z.object({ session: z.optional(z.string()), opening: z.custom<Opening>() }),
  depends: { commonOf, loadSession },
  run: async ({ commonOf, loadSession }, { input }): Promise<Session> => {
    const old = await loadSession.run({ input });
    if (old) return old;

    const { opening } = input;
    const common = commonOf.run({ input: opening });
    const made = await opening.wire.call(methods.agent.session.new, common);
    return {
      id: made.sessionId,
      options: made.configOptions ?? [],
      known: new Set(),
      fresh: true,
    };
  },
});

/** Where the session has its model, and which one it is now. */
const modelOf = operation({
  label: "acp.modelOf",
  input: z.object({ session: z.custom<Session>() }),
  run: (_, { input: { session } }) => {
    const option = session.options.find((one) => one.category === "model");
    return { id: option?.id, now: option?.type === "select" ? option.currentValue : undefined };
  },
});

/** The model that runs: your choice, or the one that the agent took. */
const setModel = operation({
  label: "acp.setModel",
  input: z.object({
    wire: z.custom<Wire>(),
    session: z.custom<Session>(),
    model: z.optional(z.string()),
  }),
  depends: { modelOf },
  run: async ({ modelOf }, { input: { wire, session, model } }) => {
    const { id, now } = modelOf.run({ input: { session } });
    if (model === undefined) return now ?? "its own model";
    if (now === model) return model;
    if (id === undefined) {
      throw new Error("This agent lets nobody choose its model. Take `model` out.");
    }

    await wire.call(methods.agent.session.setConfigOption, {
      sessionId: session.id,
      configId: id,
      value: model,
    });
    return model;
  },
});

/** The first words with the program. It must have what we need. */
const greet = operation({
  label: "acp.greet",
  input: z.object({ wire: z.custom<Wire>() }),
  run: async (_, { input: { wire } }) => {
    const hello = await wire.call(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: "turnyard", title: "Turnyard", version: "1" },
      clientCapabilities: {},
    });
    if (hello.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(`It speaks ACP ${hello.protocolVersion}, and we ${PROTOCOL_VERSION}.`);
    }
    if (!hello.agentCapabilities?.mcpCapabilities?.http) {
      throw new Error("It cannot use our tools: it has no MCP over HTTP.");
    }

    const told = Boolean(hello.agentCapabilities.sessionCapabilities?.systemPrompt);
    return { hello, told, version: hello.agentInfo?.version ?? "" };
  },
});

/** The skills that we must tell it about. Most programs have no switch for a skill, so they get words. */
const toldSkills = operation({
  label: "acp.toldSkills",
  input: z.object({
    guest: z.custom<Guest>(),
    names: z.optional(z.custom<readonly string[]>()),
  }),
  run: (_, { input: { guest, names } }) =>
    JSON.stringify(guest.env).includes("{skills}") ? undefined : names,
});

/** Starts the program, and opens its session. */
const launch = operation({
  label: "acp.launch",
  input: z.object({
    box: z.custom<Box>(),
    guest: z.custom<Loaded>(),
    session: z.optional(z.string()),
    words: z.string(),
    model: z.optional(z.string()),
    skills: z.custom<Skills>(),
    role: z.optional(z.custom<Thread["role"]>()),
    until: z.instanceof(AbortSignal),
  }),
  depends: { envOf, connect, greet, openSession, setModel, whyOf },
  run: async (deps, { input: { box, guest, session, words, model, skills, role, until } }) => {
    const child = box.start({
      command: guest.file,
      alone: true,
      args: guest.args,
      env: deps.envOf.run({ input: { env: guest.env, box, model, skills, role } }),
    });
    const stop = () => void box.end().catch(() => undefined);
    until.addEventListener("abort", stop, { once: true });
    if (until.aborted) stop();

    const wire = deps.connect.run({ input: { program: child } });
    try {
      const { hello, told, version } = await deps.greet.run({ input: { wire } });
      const opening = { wire, hello, box, words };
      const open = await deps.openSession.run({ input: { session, opening } });
      const runs = await deps.setModel.run({ input: { wire, session: open, model } });
      return { wire, session: open, model: runs, version, told };
    } catch (error) {
      throw new Error(`${guest.name}: ${deps.whyOf.run({ input: { error, wire } })}`);
    }
  },
});

type Program = {
  readonly wire: Wire;
  readonly session: string;
  /** What it did not get yet. It hears new words only between two turns. */
  readonly later: Map<string, string>;
};

/** A turn with these words. Its end comes as news. */
const startTurn = operation({
  label: "acp.startTurn",
  input: z.object({ program: z.custom<Program>(), words: z.custom<Words>() }),
  depends: { markOf, whyOf },
  run: ({ markOf, whyOf }, { input: { program, words } }) => {
    const { wire, session } = program;
    const texts = [...words.values(), markOf.run({ input: { ids: [...words.keys()] } })];
    const prompt = texts.map((text) => ({ type: "text" as const, text }));
    void wire.call(methods.agent.session.prompt, { sessionId: session, prompt }).then(
      ({ stopReason }) => wire.tell({ kind: "over", reason: stopReason }),
      (error: unknown) => {
        // A program that ended says it once.
        if (error instanceof RequestError) {
          wire.tell({ kind: "broke", why: whyOf.run({ input: { error, wire } }) });
        }
      },
    );
  },
});

const reasons: Record<Exclude<StopReason, "end_turn">, string> = {
  max_tokens: "Its answer was too long for the model.",
  max_turn_requests: "It made too many calls in one turn.",
  refusal: "The model refused to go on.",
  cancelled: "It stopped in the middle.",
};

/** Its turn is over: these are its last words, or what broke. */
const hearEnd = operation({
  label: "acp.hearEnd",
  input: z.object({
    why: z.optional(z.string()),
    hearing: z.custom<Hearing>(),
    box: z.custom<Box>(),
  }),
  depends: { release },
  run: ({ release }, { input: { why, hearing, box }, clock }): Said[] => {
    const tokens = box.used();
    const used: Said[] = tokens.size ? [{ kind: "used", ...tokens }] : [];
    if (why === undefined) return [...used, { kind: "end", text: hearing.held }];

    const resets = box.resets();
    const again = resets ? Math.max(0, resets - clock.currentTimeMillis()) : undefined;
    return [...release.run({ input: { hearing } }), ...used, { kind: "fault", why, again }];
  },
});

const talking = z.object({
  program: z.custom<Program>(),
  hearing: z.custom<Hearing>(),
  box: z.custom<Box>(),
});

/** What the program says next. */
const listen = operation({
  label: "acp.listen",
  input: talking,
  depends: { hear, hearEnd, release, startTurn },
  run: async (deps, { input: { program, hearing, box } }): Promise<Said[]> => {
    const news = await program.wire.next();
    switch (news.kind) {
      case "update":
        return deps.hear.run({ input: { update: news.update, hearing } });
      case "ask": {
        const { ask, choices } = news;
        const before = deps.hearEnd.run({ input: { why: "", hearing, box } }).slice(0, -1);
        return [...before, { kind: "ask", ask, choices }];
      }
      case "over": {
        if (news.reason !== "end_turn") {
          return deps.hearEnd.run({ input: { why: reasons[news.reason], hearing, box } });
        }
        if (!program.later.size) return deps.hearEnd.run({ input: { hearing, box } });

        // Words came while it worked: they get a turn of their own.
        const words = new Map(program.later);
        program.later.clear();
        deps.startTurn.run({ input: { program, words } });
        return deps.release.run({ input: { hearing } });
      }
      case "broke": {
        const why = [news.why, program.wire.trouble()].filter(Boolean).join(" ");
        return deps.hearEnd.run({ input: { why, hearing, box } });
      }
    }
  },
});

/** Talks with the program until its last word. */
const converse = operation({
  label: "acp.converse",
  input: z.extend(talking, { job: z.custom<Job>(), first: z.custom<Said>() }),
  depends: { listen, wordId },
  run: async function* ({ listen, wordId }, { input }): Talk {
    const { program, hearing, box, job, first } = input;
    let said: Said[] = [first];
    while (!job.until.aborted) {
      for (const one of said) {
        const { words } = yield one;
        for (const task of words) {
          // It reads this only after its turn, and then the work is over.
          if (task.id.startsWith(OURS)) continue;
          const what = `task ${task.id}`;
          program.later.set(wordId.run({ input: { thread: job.thread.id, what } }), task.text);
        }
      }
      said = await listen.run({ input: { program, hearing, box } });
    }
  },
});

const play = operation({
  label: "acp.play",
  input: z.object({ job: z.custom<Job>(), calls: z.custom<Coder>() }),
  depends: {
    load: loadSlot.required,
    box: boxSlot.required,
    listen: listenSlot.required,
    about,
    nameOfWords,
    launch,
    missed,
    toldSkills,
    startTurn,
    converse,
  },
  run: async function* (deps, { input: { job, calls } }): AsyncGenerator<Said, void, Heard> {
    const { thread, lines, until } = job;
    const guest = await deps.load.run({ input: { name: thread.agent } });
    const box = await deps.box.run({ input: { thread, agent: calls, until } });
    let hears: Wire["tell"] | undefined;
    let deaf: (() => void) | undefined;

    try {
      const ask = 'the tool "ask" of "turnyard"';
      const skills = await job.skills();
      const words = deps.about.run({
        input: {
          hosts: box.hosts,
          remote: box.remote,
          ask,
          instructions: job.instructions,
          beside: BESIDE,
          skills: deps.toldSkills.run({ input: { guest, names: skills.names } }),
          thread,
        },
      });

      // The program looks for our tools when its session opens, so we hear questions before that.
      deaf = deps.listen.run({
        input: { thread: thread.id, hears: (question) => hears?.({ kind: "ask", ...question }) },
      });

      const { session: had } = thread;
      const { wire, session, model, version, told } = await deps.launch.run({
        input: {
          box,
          guest,
          session: had,
          words,
          model: thread.model ?? guest.model,
          skills,
          role: thread.role,
          until,
        },
      });
      hears = wire.tell;
      const { id, known, fresh } = session;
      const prompt = fresh ? deps.nameOfWords.run({ input: { words } }) : undefined;
      // The thread knows the session before the program does anything.
      yield { kind: "session", session: id, prompt };

      const past = fresh ? await job.past() : "";
      const all = new Map(deps.missed.run({ input: { thread: thread.id, lines, known, past } }));
      const [first] = all;
      // An agent with no place for our words reads them before its first task.
      if (first && fresh && !told) all.set(first[0], `${words}\n\n${first[1]}`);

      const program: Program = { wire, session: id, later: new Map() };
      deps.startTurn.run({ input: { program, words: all } });
      const hearing: Hearing = {
        work: box.work,
        held: "",
        message: undefined,
        calls: new Map(),
        context: 0,
        thought: "",
      };
      const run: Said = { kind: "run", agent: thread.agent, version, model, ...box.payer };
      yield* deps.converse.run({ input: { program, hearing, box, job, first: run } });
    } finally {
      deaf?.();
      await box.end();
    }
  },
});

const work = operation({
  label: "acp.work",
  input: z.custom<Job>(),
  depends: { find: findSlot.required, play },
  run: ({ find, play }, { input: job }) => {
    const guest = find.run({ input: { name: job.thread.agent } });
    return guest ? play.run({ input: { job, calls: guest.calls } }) : undefined;
  },
});

export const acp = capsule({
  label: "acp",
  config: {
    /** An agent of yours. None: the thread wants another one. */
    find: findSlot.required,
    /** The same, with its program. */
    load: loadSlot.required,
    /** Opens a container for a run. */
    box: boxSlot.required,
    /** Hears its questions. */
    listen: listenSlot.required,
  },
  exports: { work },
});
