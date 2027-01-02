import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { missed, wordId, type Words } from "@/agents/missed";
import { about, nameOfWords } from "@/agents/words";
import type { Coder } from "@/host/accounts";
import type { Heard, Job, Said, Skills, Talk } from "@/host/agent";
import type { Box } from "@/host/boxes";
import type { Task, Thread } from "@/thread/shapes";

import { hear, type Hearing } from "./hear";
import { type Answer, connect, type Wire } from "./wire";

// Codex as an agent: the real program in a container, by its app server. It keeps its own loop,
// tools and session. When it asks a person, it stops, and a new program goes on with the answer.

/** None: the one that Codex takes by itself. */
const model = tag<string | undefined>({ label: "codex.model", default: undefined });

const boxSlot = tag<
  Operation.Handle<Promise<Box>, { thread: Thread; agent: Coder; until?: AbortSignal | undefined }>
>({ label: "codex.box" });

const programSlot = tag<Operation.Handle<Promise<{ file: string; version: string }>, void>>({
  label: "codex.program",
});

const BESIDE = "When you end your turn, each command that still runs is stopped.";

/** Its home folder, in the one of the agent. */
const HOME = ".codex";

const ask = {
  type: "function",
  name: "ask",
  description:
    "Asks the person one question, and gives you the answer. Only this tool reaches the person. Give two to four short choices, or none for an open question.",
  inputSchema: {
    type: "object",
    properties: {
      question: { type: "string", description: "The whole question, in plain words." },
      choices: { type: "array", items: { type: "string" } },
    },
    required: ["question"],
    additionalProperties: false,
  },
};

/** Its settings. The model calls go to our gate, with the pass of this run. */
const settingsOf = operation({
  label: "codex.settingsOf",
  input: z.object({ url: z.string(), work: z.string(), skills: z.custom<Skills>() }),
  depends: { model },
  run: (
    { model },
    { input: { url, work, skills } },
  ) => `${model ? `model = ${JSON.stringify(model)}\n` : ""}\
model_provider = "gate"
check_for_update_on_startup = false

[model_providers.gate]
name = "gate"
base_url = ${JSON.stringify(`${url}/v1`)}
env_key = "TURNYARD_PASS"
wire_api = "responses"
request_max_retries = 2
stream_max_retries = 2

[mcp_servers.turnyard]
url = ${JSON.stringify(`${url}/mcp`)}
bearer_token_env_var = "TURNYARD_PASS"
required = true

[features]
enable_request_compression = false
goals = false
memories = false
sleep_tool = false

[agents]
enabled = false

[analytics]
enabled = false

[skills.bundled]
enabled = false
${skills.off
  .map(
    (file) => `
[[skills.config]]
path = ${JSON.stringify(join(work, file))}
enabled = false
`,
  )
  .join("")}`,
});

/** Copies the session of the thread that this one branched from. The program reads only its own
 * home folder. */
const copyOrigin = operation({
  label: "codex.copyOrigin",
  input: z.object({ box: z.custom<Box>(), session: z.string() }),
  run: async (_, { input: { box, session } }) => {
    const { origin, state } = box;
    if (origin === undefined) return false;

    const from = join(origin, HOME, "sessions");
    const files = await readdir(from, { recursive: true }).catch(() => []);
    const file = files.find((one) => one.endsWith(`-${session}.jsonl`));
    if (!file) return false;

    const copy = join(state, HOME, "sessions", file);
    await mkdir(dirname(copy), { recursive: true });
    await copyFile(join(from, file), copy);
    return true;
  },
});

const sessionShape = z.object({
  model: z.string(),
  thread: z.object({
    id: z.string(),
    turns: z._default(
      z.array(
        z.object({
          items: z.array(z.looseObject({ clientId: z.nullish(z.string()) })),
        }),
      ),
      [],
    ),
  }),
});

/** How a session starts: what runs, and what it knows. */
type Session = {
  readonly id: string;
  readonly model: string;
  /** The names of what it heard already. */
  readonly known: ReadonlySet<string>;
  readonly fresh: boolean;
};

const readSession = operation({
  label: "codex.readSession",
  input: z.object({ result: z.unknown(), fresh: z.boolean() }),
  run: (_, { input: { result, fresh } }): Session => {
    const { model, thread } = sessionShape.parse(result);
    const items = thread.turns.flatMap((turn) => turn.items);
    const known = new Set(items.flatMap(({ clientId }) => clientId?.split(" ") ?? []));
    return { id: thread.id, model, known, fresh };
  },
});

const resultOf = operation({
  label: "codex.resultOf",
  input: z.object({ answer: z.custom<Answer>(), wire: z.custom<Wire>() }),
  run: (_, { input: { answer, wire } }) => {
    if (answer.kind === "ok") return answer.result;
    throw new Error([answer.why, wire.trouble()].filter(Boolean).join(" "));
  },
});

const opening = z.object({
  wire: z.custom<Wire>(),
  box: z.custom<Box>(),
  thread: z.custom<Thread>(),
  /** Where it works, and what it may do. */
  common: z.looseObject({}),
});

/** Another account cannot read the thoughts in a session, and OpenAI then refuses all of it. */
const canRead = operation({
  label: "codex.canRead",
  input: z.object({ box: z.custom<Box>(), payer: z.optional(z.string()) }),
  run: (_, { input: { box, payer } }) => payer === undefined || payer === box.payer.account,
});

/** The session that this thread has already. None: there is none, or it is lost. */
const resume = operation({
  label: "codex.resume",
  input: opening,
  depends: { canRead, readSession },
  run: async ({ canRead, readSession }, { input: { wire, box, thread, common } }) => {
    const { session, payer } = thread;
    if (!session || !canRead.run({ input: { box, payer } })) return undefined;
    const old = await wire.call("thread/resume", { ...common, threadId: session });
    if (old.kind === "no") return undefined;
    return readSession.run({ input: { result: old.result, fresh: false } });
  },
});

/** A branch from the session of another thread, up to the end of a task. */
const fork = operation({
  label: "codex.fork",
  input: opening,
  depends: { copyOrigin, canRead, readSession },
  run: async ({ copyOrigin, canRead, readSession }, { input: { wire, box, thread, common } }) => {
    const { session, point, payer } = thread.origin ?? {};
    if (thread.session || !session || !point) return undefined;
    if (!canRead.run({ input: { box, payer } })) return undefined;
    if (!(await copyOrigin.run({ input: { box, session } }))) return undefined;

    const branch = { ...common, threadId: session, lastTurnId: point };
    const made = await wire.call("thread/fork", branch);
    if (made.kind === "no") return undefined;
    return readSession.run({ input: { result: made.result, fresh: false } });
  },
});

/** The old session, a branch from the one of another thread, or a new one. */
const openSession = operation({
  label: "codex.openSession",
  input: z.object({
    wire: z.custom<Wire>(),
    box: z.custom<Box>(),
    thread: z.custom<Thread>(),
    words: z.string(),
  }),
  depends: { resume, fork, resultOf, readSession },
  run: async (deps, { input: { wire, box, thread, words } }): Promise<Session> => {
    const common = {
      cwd: box.work,
      // The container is the wall around it.
      approvalPolicy: "never",
      sandbox: "danger-full-access",
      developerInstructions: words,
      ...(thread.model ? { model: thread.model } : {}),
    };
    const input = { wire, box, thread, common };
    const old = (await deps.resume.run({ input })) ?? (await deps.fork.run({ input }));
    if (old) return old;

    // Its preset says if it may ask the person.
    const dynamicTools = thread.role?.tools.includes("ask") ? [ask] : [];
    const answer = await wire.call("thread/start", { ...common, dynamicTools });
    const result = deps.resultOf.run({ input: { answer, wire } });
    return deps.readSession.run({ input: { result, fresh: true } });
  },
});

type Program = { readonly wire: Wire; readonly session: string; turn: string };

const inputOf = operation({
  label: "codex.inputOf",
  input: z.object({ session: z.string(), words: z.custom<Words>() }),
  run: (_, { input: { session, words } }) => ({
    threadId: session,
    clientUserMessageId: [...words.keys()].join(" "),
    input: [...words.values()].map((text) => ({ type: "text", text, text_elements: [] })),
  }),
});

/** A turn with these words. */
const startTurn = operation({
  label: "codex.startTurn",
  input: z.object({ program: z.custom<Program>(), words: z.custom<Words>() }),
  depends: { inputOf, resultOf },
  run: async ({ inputOf, resultOf }, { input: { program, words } }) => {
    const { wire, session } = program;
    const answer = await wire.call("turn/start", inputOf.run({ input: { session, words } }));
    const result = resultOf.run({ input: { answer, wire } });
    program.turn = z.object({ turn: z.object({ id: z.string() }) }).parse(result).turn.id;
  },
});

/** Words for the turn that runs. When it is over already, they wait for the next one. */
const steer = operation({
  label: "codex.steer",
  input: z.object({
    program: z.custom<Program>(),
    hearing: z.custom<Hearing>(),
    thread: z.string(),
    task: z.custom<Task>(),
  }),
  depends: { wordId, inputOf },
  run: async ({ wordId, inputOf }, { input: { program, hearing, thread, task } }) => {
    const id = wordId.run({ input: { thread, what: `task ${task.id}` } });
    hearing.unread.set(id, task.text);

    const { wire, session, turn } = program;
    const words = new Map([[id, task.text]]);
    const input = inputOf.run({ input: { session, words } });
    await wire.call("turn/steer", { ...input, expectedTurnId: turn });
  },
});

const LAST: readonly Said["kind"][] = ["ask", "fault", "end"];

/** What the program says next. Before its last word come the tokens of the run. */
const listen = operation({
  label: "codex.listen",
  input: z.object({
    program: z.custom<Program>(),
    hearing: z.custom<Hearing>(),
    used: z.custom<Box["used"]>(),
  }),
  depends: { hear, startTurn },
  run: async ({ hear, startTurn }, { input }): Promise<Said[] | undefined> => {
    const { program, hearing, used } = input;
    const news = await program.wire.next();
    if (!news) return undefined;

    const said = hear.run({ input: { news, hearing } });
    if (said.some(({ kind }) => LAST.includes(kind))) {
      const tokens = used();
      if (tokens.size) said.splice(-1, 0, { kind: "used", ...tokens });
    } else if (news.method === "turn/completed") {
      // Words came in its last moment: they get a turn of their own.
      await startTurn.run({ input: { program, words: new Map(hearing.unread) } });
    }
    return said;
  },
});

/** Talks with the program until its last word. */
const converse = operation({
  label: "codex.converse",
  input: z.object({
    program: z.custom<Program>(),
    hearing: z.custom<Hearing>(),
    job: z.custom<Job>(),
    used: z.custom<Box["used"]>(),
    first: z.custom<Said>(),
  }),
  depends: { listen, steer },
  run: async function* ({ listen, steer }, { input }): Talk {
    const { program, hearing, job, used, first } = input;
    const { thread, until } = job;
    let said: Said[] | undefined = [first];
    while (said) {
      for (const one of said) {
        const { words } = yield one;
        for (const task of words) {
          await steer.run({ input: { program, hearing, thread: thread.id, task } });
        }
      }

      said = await listen.run({ input: { program, hearing, used } });
      if (until.aborted) return;
    }
    throw new Error(`Codex ended too early. ${program.wire.trouble()}`.trim());
  },
});

/** Starts the program, and opens its session. */
const launch = operation({
  label: "codex.launch",
  input: z.object({
    box: z.custom<Box>(),
    file: z.string(),
    thread: z.custom<Thread>(),
    words: z.string(),
    skills: z.custom<Skills>(),
    until: z.instanceof(AbortSignal),
  }),
  depends: { settingsOf, connect, openSession, resultOf },
  run: async (deps, { input: { box, file, thread, words, skills, until } }) => {
    const home = join(box.state, HOME);
    await mkdir(home, { recursive: true });
    const { url, work } = box;
    const settings = deps.settingsOf.run({ input: { url, work, skills } });
    await writeFile(join(home, "config.toml"), settings);

    const child = box.start({
      command: file,
      args: ["app-server"],
      env: { ...box.env, CODEX_HOME: `/home/agent/${HOME}`, TURNYARD_PASS: box.pass },
    });
    const stop = () => void box.end().catch(() => undefined);
    until.addEventListener("abort", stop, { once: true });
    if (until.aborted) stop();

    const wire = deps.connect.run({ input: { program: child } });
    const hello = await wire.call("initialize", {
      clientInfo: { name: "turnyard", title: "Turnyard", version: "1" },
      // Our question tool needs it.
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    deps.resultOf.run({ input: { answer: hello, wire } });
    wire.tell("initialized");
    return { wire, session: await deps.openSession.run({ input: { wire, box, thread, words } }) };
  },
});

const play = operation({
  label: "codex.play",
  input: z.custom<Job>(),
  depends: {
    box: boxSlot.required,
    program: programSlot.required,
    about,
    nameOfWords,
    launch,
    missed,
    startTurn,
    converse,
  },
  run: async function* (deps, { input }): AsyncGenerator<Said, void, Heard> {
    const { thread, lines, until } = input;
    const { file, version } = await deps.program.run();
    const box = await deps.box.run({ input: { thread, agent: "codex", until } });
    try {
      const words = deps.about.run({
        input: {
          hosts: box.hosts,
          remote: box.remote,
          ask: "the tool `ask`",
          instructions: input.instructions,
          beside: BESIDE,
          thread,
        },
      });
      const { wire, session } = await deps.launch.run({
        input: { box, file, thread, words, skills: await input.skills(), until },
      });
      const { id, model, fresh } = session;
      // A session keeps the words that it started with.
      const prompt = fresh ? deps.nameOfWords.run({ input: { words } }) : undefined;
      // The thread knows the session before the program does anything.
      yield { kind: "session", session: id, prompt };

      const past = fresh ? await input.past() : "";
      const program: Program = { wire, session: id, turn: "" };
      const first = deps.missed.run({
        input: { thread: thread.id, lines, known: session.known, past },
      });
      await deps.startTurn.run({ input: { program, words: first } });
      const hearing: Hearing = {
        work: box.work,
        unread: new Map(),
        context: 0,
        thought: "",
        resets: box.resets,
      };
      const run: Said = { kind: "run", agent: "codex", version, model, ...box.payer };
      yield* deps.converse.run({
        input: { program, hearing, job: input, used: box.used, first: run },
      });
    } finally {
      await box.end();
    }
  },
});

const work = operation({
  label: "codex.work",
  input: z.custom<Job>(),
  depends: { play },
  run: ({ play }, { input }) => (input.thread.agent === "codex" ? play.run({ input }) : undefined),
});

export const codex = capsule({
  label: "codex",
  config: {
    model,
    /** Opens a container for a run. */
    box: boxSlot.required,
    /** Codex itself. */
    program: programSlot.required,
  },
  exports: { work },
});
