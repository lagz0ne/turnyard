import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import type {
  HookCallback,
  HookJSONOutput,
  Options,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { about, nameOfWords, newsOf, noteOf } from "@/agents/words";
import type { Coder } from "@/host/accounts";
import type { Heard, Job, Said, Skills, Talk } from "@/host/agent";
import type { Box } from "@/host/boxes";
import type { Rights } from "@/presets/shapes";
import type { Line, Task, Thread } from "@/thread/shapes";

import { lostWorks, stopWorks } from "./beside";
import { hear, type Hearing } from "./hear";
import type { Kit } from "./kit";
import { answersFor } from "./person";

// Claude Code as an agent: the real program in a container, by its Agent SDK. It keeps its own
// loop, tools and session. When it asks a person, it stops, and a new program goes on after the
// answer.

/** None: the one that Claude Code takes by itself. */
const model = tag<string | undefined>({ label: "claude.model", default: undefined });

/** How long subagents and background commands can go on after the last words of the agent. */
const linger = tag<number>({ label: "claude.linger", default: 10 * 60_000 });

const BESIDE =
  "Your subagents and background commands belong to the task: it is done when they are done. What still runs ten minutes after your last words is stopped.";

const boxSlot = tag<
  Operation.Handle<Promise<Box>, { thread: Thread; agent: Coder; until?: AbortSignal | undefined }>
>({
  label: "claude.box",
});

const kitSlot = tag<Operation.Handle<Promise<Kit>, void>>({ label: "claude.kit" });

/** The same id for the same task, so that its words go to the session once. */
const wordId = operation({
  label: "claude.wordId",
  input: z.object({ thread: z.string(), task: z.string() }),
  run: (_, { input: { thread, task } }) => {
    const hash = createHash("sha256")
      .update(JSON.stringify([thread, task]))
      .digest("hex");
    const [a, b, c, d] = [
      hash.slice(0, 8),
      hash.slice(8, 12),
      hash.slice(13, 16),
      hash.slice(17, 20),
    ];
    return `${a}-${b}-4${c}-8${d}-${hash.slice(20, 32)}` as const;
  },
});

/** The program makes the file of a session first, and writes the messages a moment later. When it
 * broke between the two, it cannot go on with this session, and it does not start one with the same
 * name. */
const hasWords = operation({
  label: "claude.hasWords",
  input: z.string(),
  run: (_, { input }) => /^\{.*"type":"user","message":/m.test(input),
});

/** Each file that a session has in this home folder. */
const filesOf = operation({
  label: "claude.filesOf",
  input: z.object({ state: z.string(), session: z.string() }),
  run: async (_, { input: { state, session } }) => {
    const all = join(state, ".claude", "projects");
    const files: { file: string; text: string }[] = [];
    for (const project of await readdir(all).catch(() => [])) {
      const file = join(all, project, `${session}.jsonl`);
      const text = await readFile(file, "utf8").catch(() => undefined);
      if (text !== undefined) files.push({ file, text });
    }
    return files;
  },
});

/** The file of a session. None: this home folder has no such session. */
const findSession = operation({
  label: "claude.findSession",
  input: z.object({ state: z.string(), session: z.string() }),
  depends: { filesOf, hasWords },
  run: async ({ filesOf, hasWords }, { input }) => {
    const files = await filesOf.run({ input });
    return files.find(({ text }) => hasWords.run({ input: text }));
  },
});

/** Takes away what is left of a session with no words, so that its name is free. */
const freeName = operation({
  label: "claude.freeName",
  input: z.object({ state: z.string(), session: z.string() }),
  depends: { filesOf, hasWords },
  run: async ({ filesOf, hasWords }, { input }) => {
    for (const { file, text } of await filesOf.run({ input })) {
      if (!hasWords.run({ input: text })) await rm(file, { force: true });
    }
  },
});

/** Copies the session of the thread that this one branched from. The program reads only its own
 * home folder. None: there is no such session. */
const copyOrigin = operation({
  label: "claude.copyOrigin",
  input: z.object({ box: z.custom<Box>(), session: z.string() }),
  depends: { findSession },
  run: async ({ findSession }, { input: { box, session } }) => {
    const { origin, state } = box;
    if (origin === undefined) return false;

    const found = await findSession.run({ input: { state: origin, session } });
    if (!found) return false;

    const copy = join(state, relative(origin, found.file));
    await mkdir(dirname(copy), { recursive: true });
    await writeFile(copy, found.text);
    return true;
  },
});

/** A new session, the old one, or one that branches from the session of another thread. */
const startOf = operation({
  label: "claude.startOf",
  input: z.object({
    box: z.custom<Box>(),
    thread: z.custom<Thread>(),
    session: z.string(),
    old: z.boolean(),
  }),
  depends: { copyOrigin, freeName },
  run: async ({ copyOrigin, freeName }, { input: { box, thread, session, old } }) => {
    if (old) return { resume: session };
    await freeName.run({ input: { state: box.state, session } });

    const { session: from, point } = thread.origin ?? {};
    if (!from || !point) return { sessionId: session };

    const copied = await copyOrigin.run({ input: { box, session: from } });
    if (!copied) return { sessionId: session };
    return { resume: from, resumeSessionAt: point, forkSession: true, sessionId: session };
  },
});

const callShape = z.object({
  tool_use_id: z.string(),
  tool_name: z.string(),
  tool_input: z.record(z.string(), z.unknown()),
});

/** It may do all in its container. Only its questions need a person. */
const guard = operation({
  label: "claude.guard",
  input: z.object({
    call: callShape,
    lines: z.custom<readonly Line[]>(),
    hearing: z.custom<Hearing>(),
  }),
  depends: { answersFor },
  run: async ({ answersFor }, { input: { call, lines, hearing } }): Promise<HookJSONOutput> => {
    const { tool_name: name, tool_input: input } = call;
    // A question that waited for its answer comes only here: an earlier program had its message.
    hearing.calls.set(call.tool_use_id, { name, input });
    const hookEventName = "PreToolUse";
    if (name !== "AskUserQuestion") {
      return { hookSpecificOutput: { hookEventName, permissionDecision: "allow" } };
    }

    const asked = answersFor.run({ input: { input, lines } });
    switch (asked.kind) {
      case "answered": {
        const { input: updatedInput } = asked;
        return { hookSpecificOutput: { hookEventName, permissionDecision: "allow", updatedInput } };
      }
      case "open":
        hearing.asking ??= asked.asking;
        return { hookSpecificOutput: { hookEventName, permissionDecision: "defer" } };
    }
  },
});

/** How the program starts. */
const optionsOf = operation({
  label: "claude.optionsOf",
  input: z.object({
    box: z.custom<Box>(),
    lines: z.custom<readonly Line[]>(),
    hearing: z.custom<Hearing>(),
    /** What we add to its own prompt. */
    words: z.string(),
    /** Its preset lets it ask the person. */
    role: z.optional(z.custom<Rights>()),
    /** The skills that it is told about. */
    skills: z.custom<Skills>(),
    model: z.optional(z.string()),
    /** How its session starts: a new one, the old one, or a branch. */
    start: z.custom<Pick<Options, "resume" | "sessionId" | "forkSession" | "resumeSessionAt">>(),
  }),
  depends: { usual: model, guard },
  run: ({ usual, guard }, { input }): Options => {
    const { box, lines, hearing, words, start, role, skills, model = usual } = input;
    const first: HookCallback = (raw) =>
      guard.run({ input: { call: callShape.parse(raw), lines, hearing } });

    return {
      cwd: box.work,
      model,
      ...start,
      env: {
        ...box.env,
        ANTHROPIC_BASE_URL: box.url,
        // The gate takes this pass, and puts the sign-in in its place.
        [box.kind === "key" ? "ANTHROPIC_API_KEY" : "CLAUDE_CODE_OAUTH_TOKEN"]: box.pass,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        // When the provider is full, the thread waits and gives its place to another one.
        CLAUDE_CODE_MAX_RETRIES: "2",
        // It says when it is really done, also after work in the background.
        CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
        // An answer of a person often takes more than five minutes. A plan has one hour already.
        CLAUDE_CODE_PROMPT_CACHE_TTL: "1h",
        // Only the skills of the project.
        CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1",
        // Its own memory ends with its thread. The one of the project reaches the others.
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      },
      settingSources: ["project"],
      skills: skills.names ? [...skills.names] : "all",
      systemPrompt: { type: "preset", preset: "claude_code", append: words },
      tools: [
        "Read",
        "Glob",
        "Grep",
        "Edit",
        "Write",
        "Bash",
        "WebSearch",
        ...(role?.tools.includes("ask") ? ["AskUserQuestion"] : []),
        "Agent",
        "TaskStop",
        "Skill",
      ],
      permissionMode: "acceptEdits",
      // With no such function, the program takes its question tool away.
      canUseTool: async () => ({ behavior: "deny", message: "Nobody can allow this here." }),
      strictMcpConfig: true,
      // Our own tools are at the gate too.
      mcpServers: {
        turnyard: {
          type: "http",
          url: `${box.url}/mcp`,
          headers: { Authorization: `Bearer ${box.pass}` },
          alwaysLoad: true,
        },
      },
      includePartialMessages: true,
      // It costs nothing more, and you see that it works.
      settings: { showThinkingSummaries: true },
      hooks: { PreToolUse: [{ hooks: [first] }] },
    };
  },
});

type Word = NonNullable<SDKUserMessage["uuid"]>;

type Program = {
  readonly messages: ReturnType<Kit["query"]>;
  readonly tell: (task: Task, around?: { before?: string; after?: string }) => Promise<void>;
  /** Words of ours. They have a name too, so that we hear when it reads them. */
  readonly say: (text: string, word: Word) => Promise<void>;
  /** From then on its container ends, and the program with it. */
  readonly until: AbortSignal;
};

const start = operation({
  label: "claude.start",
  input: z.object({
    thread: z.string(),
    options: z.custom<Options>(),
    hearing: z.custom<Hearing>(),
    box: z.custom<Box>(),
    kit: z.custom<Kit>(),
    until: z.instanceof(AbortSignal),
  }),
  depends: { wordId },
  run: ({ wordId }, { input: { thread, options, hearing, box, kit, until } }): Program => {
    const words = new TransformStream<SDKUserMessage, SDKUserMessage>(undefined, undefined, {
      highWaterMark: Infinity,
    });
    const into = words.writable.getWriter();
    const messages = kit.query({
      prompt: words.readable,
      options: {
        ...options,
        pathToClaudeCodeExecutable: kit.program,
        spawnClaudeCodeProcess: (program) => box.start(program),
      },
    });
    const stop = () => void box.end().catch(() => undefined);
    until.addEventListener("abort", stop, { once: true });
    if (until.aborted) stop();

    const write = (text: string, uuid: Word) =>
      into.write({
        type: "user",
        uuid,
        parent_tool_use_id: null,
        message: { role: "user", content: [{ type: "text", text }] },
      });
    return {
      messages,
      tell: async ({ id, text }, { before = "", after = "" } = {}) => {
        const word = wordId.run({ input: { thread, task: id } });
        hearing.unread.add(word);
        await write(`${before}${text}${after}`, word);
      },
      say: write,
      until,
    };
  },
});

/** Gives a program its first words. After an answer it goes on by itself, and needs none. */
const brief = operation({
  label: "claude.brief",
  input: z.object({
    program: z.custom<Program>(),
    thread: z.string(),
    lines: z.custom<readonly Line[]>(),
    known: z.string(),
    /** What a session that knows nothing reads first. */
    past: z.string(),
    hearing: z.custom<Hearing>(),
  }),
  depends: { wordId, noteOf, newsOf },
  run: async ({ wordId, noteOf, newsOf }, { input, random }) => {
    const { program, thread, lines, known, past, hearing } = input;
    const tasks = lines.flatMap(({ body }) => (body.kind === "task" ? [body.task] : []));
    const fresh = tasks.filter(
      (task) => !known.includes(wordId.run({ input: { thread, task: task.id } })),
    );
    for (const task of fresh) {
      const before = task === fresh[0] ? past : "";
      await program.tell(task, { before, after: noteOf.run({ input: { task, lines } }) });
    }

    if (fresh.length) return;
    // It can end a turn of its own before our words: it says that the work beside it is lost.
    // That is not the end of the task.
    const word = wordId.run({ input: { thread, task: random.uuid() } });
    hearing.unread.add(word);
    const { resumes_deferred_tool: goesOn } = await program.messages.initializationResult();
    if (goesOn) {
      hearing.unread.delete(word);
      return;
    }

    const news = newsOf.run({ input: { lines } });
    const stopped = "You were stopped in the middle of this task.";
    await program.say(
      `${stopped} ${news ?? "Look at what is done,"} ${news ? "Go" : "and go"} on.`,
      word,
    );
  },
});

/** The next words of the program. None: it has no more, or it had its last ones long ago. */
const listen = operation({
  label: "claude.listen",
  input: z.object({ program: z.custom<Program>(), hearing: z.custom<Hearing>() }),
  depends: { hear, stopWorks },
  run: async ({ hear, stopWorks }, { input: { program, hearing }, clock }) => {
    const next = program.messages.next().catch((error: unknown) => {
      // We ended it. So it has no more words, and that is no fault.
      if (program.until.aborted) return { done: true, value: undefined } as const;
      throw error;
    });
    const { end, limit } = hearing;
    const quiet = new AbortController();
    const late = end
      ? clock.sleep(Math.max(0, limit - clock.currentTimeMillis()), quiet.signal)
      : new Promise<void>(() => undefined);
    const got = await Promise.race([next, late.catch(() => undefined)]);
    quiet.abort();
    if (got) return got.done ? undefined : hear.run({ input: { message: got.value, hearing } });

    // The end of its container ends this message too.
    next.catch(() => undefined);
    return end ? [...stopWorks.run({ input: { hearing } }), end] : undefined;
  },
});

/** Talks with the program until its last word. */
const converse = operation({
  label: "claude.converse",
  input: z.object({
    program: z.custom<Program>(),
    hearing: z.custom<Hearing>(),
    used: z.custom<Box["used"]>(),
  }),
  depends: { listen },
  run: async function* ({ listen }, { input: { program, hearing, used } }): Talk {
    for (;;) {
      const heard = await listen.run({ input: { program, hearing } });
      if (!heard) return;
      for (const said of heard) {
        const tokens = used();
        const last = ["ask", "fault", "end"].includes(said.kind);
        if (last && tokens.size) yield { kind: "used", ...tokens };
        const { words } = yield said;
        for (const task of words) await program.tell(task);
      }
    }
  },
});

const play = operation({
  label: "claude.play",
  input: z.custom<Job>(),
  depends: {
    box: boxSlot.required,
    kit: kitSlot.required,
    about,
    nameOfWords,
    findSession,
    startOf,
    optionsOf,
    start,
    brief,
    converse,
    lostWorks,
    linger,
  },
  run: async function* (deps, { input, random }): AsyncGenerator<Said, void, Heard> {
    const { thread, lines, until } = input;
    const { session = random.uuid() } = thread;
    const kit = await deps.kit.run();
    const box = await deps.box.run({ input: { thread, agent: "claude", until } });
    try {
      const known = await deps.findSession.run({ input: { state: box.state, session } });
      const start = await deps.startOf.run({
        input: { box, thread, session, old: known !== undefined },
      });
      const words = deps.about.run({
        input: {
          hosts: box.hosts,
          remote: box.remote,
          ask: "AskUserQuestion",
          instructions: input.instructions,
          beside: BESIDE,
          thread,
        },
      });
      // A session keeps the words that it started with.
      const goesOn = "resume" in start;
      const prompt = goesOn ? undefined : deps.nameOfWords.run({ input: { words } });
      const skills = await input.skills();
      // The thread knows the session before the program does anything.
      yield { kind: "session", session, prompt };
      for (const lost of deps.lostWorks.run({ input: { lines } })) yield lost;

      const hearing: Hearing = {
        work: box.work,
        calls: new Map(),
        unread: new Set(),
        thought: "",
        payer: box.payer,
        resets: box.resets,
        opened: false,
        works: new Map(),
        beside: new Set(),
        live: false,
        limit: 0,
        linger: deps.linger,
      };
      const options = deps.optionsOf.run({
        input: {
          box,
          lines,
          hearing,
          words,
          skills,
          role: thread.role,
          model: thread.model,
          start,
        },
      });
      const program = deps.start.run({
        input: { thread: thread.id, options, hearing, box, kit, until },
      });
      const past = goesOn ? "" : await input.past();
      const briefing = deps.brief.settle({
        input: { program, thread: thread.id, lines, known: known?.text ?? "", past, hearing },
      });
      yield* deps.converse.run({ input: { program, hearing, used: box.used } });
      await briefing;
    } finally {
      await box.end();
    }
  },
});

const work = operation({
  label: "claude.work",
  input: z.custom<Job>(),
  depends: { play },
  run: ({ play }, { input }) => (input.thread.agent === "claude" ? play.run({ input }) : undefined),
});

export const claude = capsule({
  label: "claude",
  config: {
    model,
    linger,
    /** Opens a container for a run. */
    box: boxSlot.required,
    /** Claude Code itself. */
    kit: kitSlot.required,
  },
  exports: { work },
});
