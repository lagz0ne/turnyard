import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  type HookCallback,
  type HookJSONOutput,
  type Options,
  query,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Heard, Job, Said, Talk } from "@/host/agent";
import type { Line, Task } from "@/thread/shapes";

import { hear, type Hearing } from "./hear";
import { judge } from "./person";
import { endOld, endProgram, startProgram } from "./program";

// Claude Code as an agent: the real program, by its Agent SDK. It keeps its own loop, tools and
// session. When it needs a person, it stops, and a new program goes on after the answer.

/** The folder for its sessions, apart from the ones of the person. */
const home = tag<string>({ label: "claude.home" });

/** All of the environment that it gets: the start file names each part. */
const env = tag<Readonly<Record<string, string | undefined>>>({
  label: "claude.env",
  secret: true,
});

/** None: the one that Claude Code takes by itself. */
const model = tag<string | undefined>({ label: "claude.model", default: undefined });

const folderSlot = tag<Operation.Handle<Promise<string>, { thread: string }>>({
  label: "claude.folder",
});

const about = `You work on the tasks of a queue. The person is often away, and each question can wait for hours.
Ask with AskUserQuestion, and only when the answer changes your work.
A command can need a "yes" from the person. Make one such call at a time.`;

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

/** The session file of the program. None: it has no such session. */
const readSession = operation({
  label: "claude.readSession",
  input: z.object({ session: z.string() }),
  depends: { home: home.required },
  run: async ({ home }, { input: { session } }) => {
    const all = join(home, "projects");
    for (const project of await readdir(all).catch(() => [])) {
      const text = await readFile(join(all, project, `${session}.jsonl`), "utf8").catch(() => "");
      if (text) return text;
    }
    return undefined;
  },
});

const callShape = z.object({
  tool_use_id: z.string(),
  tool_name: z.string(),
  tool_input: z.record(z.string(), z.unknown()),
});

/** Asks the person first, when a call needs it. */
const guard = operation({
  label: "claude.guard",
  input: z.object({
    call: callShape,
    lines: z.custom<readonly Line[]>(),
    hearing: z.custom<Hearing>(),
  }),
  depends: { judge },
  run: async ({ judge }, { input: { call, lines, hearing } }): Promise<HookJSONOutput> => {
    const { tool_name: name, tool_input: input } = call;
    // A call that waited for an answer comes only here: an earlier program had its message.
    hearing.calls.set(call.tool_use_id, { name, input });
    const verdict = judge.run({ input: { call: { name, input }, lines } });
    const hookEventName = "PreToolUse";
    switch (verdict.kind) {
      case "yes": {
        // Its own rules still count: it cannot read or write outside its folder.
        if (["Read", "Glob", "Grep", "Edit", "Write"].includes(name)) return {};
        const updatedInput = verdict.input;
        return { hookSpecificOutput: { hookEventName, permissionDecision: "allow", updatedInput } };
      }
      case "no": {
        const permissionDecisionReason = verdict.why;
        return {
          hookSpecificOutput: {
            hookEventName,
            permissionDecision: "deny",
            permissionDecisionReason,
          },
        };
      }
      case "ask":
        hearing.asking ??= verdict.asking;
        return { hookSpecificOutput: { hookEventName, permissionDecision: "defer" } };
    }
  },
});

/** How the program starts. */
const optionsOf = operation({
  label: "claude.optionsOf",
  input: z.object({
    cwd: z.string(),
    lines: z.custom<readonly Line[]>(),
    hearing: z.custom<Hearing>(),
    session: z.string(),
    old: z.boolean(),
  }),
  depends: { home: home.required, env: env.required, model, guard },
  run: ({ home, env, model, guard }, { input: { cwd, lines, hearing, session, old } }): Options => {
    const first: HookCallback = (raw) =>
      guard.run({ input: { call: callShape.parse(raw), lines, hearing } });

    return {
      cwd,
      model,
      ...(old ? { resume: session } : { sessionId: session }),
      env: {
        ...env,
        CLAUDE_CONFIG_DIR: home,
        // When the provider is full, the thread waits and gives its place to another one.
        CLAUDE_CODE_MAX_RETRIES: "2",
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
      },
      settingSources: ["project"],
      systemPrompt: { type: "preset", preset: "claude_code", append: about },
      tools: [
        "Read",
        "Glob",
        "Grep",
        "Edit",
        "Write",
        "Bash",
        "WebFetch",
        "WebSearch",
        "AskUserQuestion",
      ],
      permissionMode: "acceptEdits",
      // What its own rules do not allow, such as a file outside its folder. With no such function,
      // the program takes its question tool away.
      canUseTool: async () => ({
        behavior: "deny",
        message: "Not allowed: outside your folder, or a protected file.",
      }),
      strictMcpConfig: true,
      includePartialMessages: true,
      hooks: { PreToolUse: [{ hooks: [first] }] },
    };
  },
});

type Program = {
  readonly messages: ReturnType<typeof query>;
  readonly tell: (task: Task) => Promise<void>;
  readonly say: (text: string) => Promise<void>;
  readonly end: () => Promise<void>;
};

const start = operation({
  label: "claude.start",
  input: z.object({
    thread: z.string(),
    options: z.custom<Options>(),
    hearing: z.custom<Hearing>(),
    pidFile: z.string(),
    until: z.instanceof(AbortSignal),
  }),
  depends: { wordId, startProgram, endProgram },
  run: (deps, { input: { thread, options, hearing, pidFile, until } }): Program => {
    const words = new TransformStream<SDKUserMessage, SDKUserMessage>(undefined, undefined, {
      highWaterMark: Infinity,
    });
    const into = words.writable.getWriter();
    let child: ChildProcess | undefined;
    const messages = query({
      prompt: words.readable,
      options: {
        ...options,
        spawnClaudeCodeProcess: (options) =>
          (child = deps.startProgram.run({ input: { options, pidFile } })),
      },
    });
    let ending: Promise<void> | undefined;
    const end = () =>
      (ending ??= child ? deps.endProgram.run({ input: { child, pidFile } }) : Promise.resolve());
    until.addEventListener("abort", () => void end(), { once: true });
    if (until.aborted) void end();

    const write = (text: string, uuid?: SDKUserMessage["uuid"]) =>
      into.write({
        type: "user",
        uuid,
        parent_tool_use_id: null,
        message: { role: "user", content: [{ type: "text", text }] },
      });
    return {
      messages,
      tell: async ({ id, text }) => {
        const word = deps.wordId.run({ input: { thread, task: id } });
        hearing.unread.add(word);
        await write(text, word);
      },
      say: (text) => write(text),
      end,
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
  }),
  depends: { wordId },
  run: async ({ wordId }, { input: { program, thread, lines, known } }) => {
    const tasks = lines.flatMap(({ body }) => (body.kind === "task" ? [body.task] : []));
    const fresh = tasks.filter(
      (task) => !known.includes(wordId.run({ input: { thread, task: task.id } })),
    );
    for (const task of fresh) await program.tell(task);

    const { resumes_deferred_tool: goesOn } = await program.messages.initializationResult();
    if (goesOn || fresh.length) return;
    await program.say(
      "You were stopped in the middle of this task. Look at what is done, and go on.",
    );
  },
});

/** Talks with the program until its last word. */
const converse = operation({
  label: "claude.converse",
  input: z.object({ program: z.custom<Program>(), hearing: z.custom<Hearing>() }),
  depends: { hear },
  run: async function* ({ hear }, { input: { program, hearing } }): Talk {
    for await (const message of program.messages) {
      for (const said of hear.run({ input: { message, hearing } })) {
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
    home: home.required,
    folder: folderSlot.required,
    readSession,
    endOld,
    optionsOf,
    start,
    brief,
    converse,
  },
  run: async function* (deps, { input, random }): AsyncGenerator<Said, void, Heard> {
    const { thread, lines, until } = input;
    const { session = random.uuid() } = thread;
    const cwd = await deps.folder.run({ input: { thread: thread.id } });
    const running = join(deps.home, "running");
    await mkdir(running, { recursive: true });
    const pidFile = join(running, session);
    await deps.endOld.run({ input: { pidFile, session } });
    const known = await deps.readSession.run({ input: { session } });

    // The thread knows the session before the program does anything.
    yield { kind: "session", session };

    const hearing: Hearing = {
      cwd,
      calls: new Map(),
      unread: new Set(),
      resets: 0,
      opened: false,
    };
    const options = deps.optionsOf.run({
      input: { cwd, lines, hearing, session, old: known !== undefined },
    });
    const program = deps.start.run({
      input: { thread: thread.id, options, hearing, pidFile, until },
    });
    try {
      const briefing = deps.brief.settle({
        input: { program, thread: thread.id, lines, known: known ?? "" },
      });
      yield* deps.converse.run({ input: { program, hearing } });
      await briefing;
    } finally {
      await program.end();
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
    home: home.required,
    env: env.required,
    model,
    /** The folder of a thread. */
    folder: folderSlot.required,
  },
  exports: { work },
});
