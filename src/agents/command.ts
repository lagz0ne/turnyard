import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Heard, Job, Said, Talk } from "@/host/agent";
import type { Line, Thread } from "@/thread/shapes";

// A plain command is the agent: the words of the task run in the folder of the thread, in a container
// with no account. The task is done when the command ends with 0.

/** A command that runs now. */
type Running = {
  readonly child: ChildProcessWithoutNullStreams;
  /** Stops it, and waits until all that it started is gone. */
  readonly end: () => Promise<void>;
};

const runSlot = tag<
  Operation.Handle<Promise<Running>, { thread: Thread; command: string; until: AbortSignal }>
>({ label: "command.run" });

/** So much of its words stays in the thread: the end of them. */
const MOST = 20_000;

/** The name of a command in the lines of its thread. */
const NAME = "sh";

/** What this turn did before: an earlier run can have some of its commands behind it. */
const doneBefore = operation({
  label: "command.doneBefore",
  input: z.object({ lines: z.custom<readonly Line[]>() }),
  run: (_, { input: { lines } }) => {
    const bodies = lines.map((line) => line.body);
    return {
      commands: bodies.filter((body) => body.kind === "task").map(({ task }) => task.text),
      both: bodies.flatMap((body) => (body.kind === "joined" ? body.both : [])),
      count: bodies.filter((body) => body.kind === "did" && body.end === "done").length,
    };
  },
});

/** The words of a command, as a block of code. Its own fences do not end the block. */
const blockOf = operation({
  label: "command.blockOf",
  input: z.object({ text: z.string() }),
  run: (_, { input: { text } }) => {
    const inside = [...text.matchAll(/`{3,}/g)].map(([marks]) => marks.length);
    const fence = "`".repeat(Math.max(2, ...inside) + 1);
    return `${fence}\n${text}\n${fence}`;
  },
});

type Ended = { readonly code: number | string; readonly text: string };

/** Runs one command. Its words grow in the thread until there are too many of them. */
const play = operation({
  label: "command.play",
  input: z.object({
    thread: z.custom<Thread>(),
    command: z.string(),
    until: z.instanceof(AbortSignal),
  }),
  depends: { run: runSlot.required },
  run: async function* ({ run }, { input }): AsyncGenerator<Said, Ended, Heard> {
    const { child, end } = await run.run({ input });
    const over = Promise.withResolvers<number | string>();
    child.once("error", ({ message }) => over.resolve(message));
    child.once("close", (code, signal) => over.resolve(code ?? signal ?? "nothing"));

    let trouble = "";
    child.stderr.setEncoding("utf8").on("data", (more: string) => (trouble += more));
    child.stdin.end();

    try {
      let text = "";
      let count = 0;
      for await (const more of child.stdout.setEncoding("utf8")) {
        const words = stripVTControlCharacters(String(more));
        count += words.length;
        text = (text + words).slice(-MOST);
        if (count <= MOST) yield { kind: "grow", text: words };
      }

      const code = await over.promise;
      const cut = count > MOST ? `(${count - MOST} characters before this are not here.)\n` : "";
      return { code, text: `${cut}${text.trimEnd()}${trouble.slice(-1000)}` };
    } finally {
      await end();
    }
  },
});

/** The whole turn: each command, one after the other. */
const playAll = operation({
  label: "command.playAll",
  input: z.custom<Job>(),
  depends: { play, doneBefore, blockOf },
  run: async function* ({ play, doneBefore, blockOf }, { input: { thread, lines, until } }): Talk {
    const { commands, count, both } = doneBefore.run({ input: { lines } });
    // Nobody knows the words of a command that ended just before its host died.
    let last = "Its words got lost.";
    const first = yield { kind: "run", agent: NAME, version: "1", model: "none" };
    if (both.length) {
      const why = `Both threads changed ${both.join(", ")}. A command cannot join them.`;
      yield { kind: "fault", why, asks: true };
      return;
    }
    commands.push(...first.words.map(({ text }) => text));

    for (let at = count; at < commands.length; at += 1) {
      const command = commands[at] ?? "";
      if (at > count) yield { kind: "text", text: last };
      yield { kind: "now", text: command };
      const { code, text } = yield* play.run({ input: { thread, command, until } });
      last = text ? blockOf.run({ input: { text } }) : "It wrote nothing.";
      const end = code === 0 ? "done" : "failed";
      const heard = yield { kind: "did", name: NAME, input: command, end };
      if (code !== 0) {
        yield { kind: "text", text: last };
        yield { kind: "fault", why: `It ended with ${code}: ${command}`, asks: true };
        return;
      }

      commands.push(...heard.words.map(({ text }) => text));
    }
    yield { kind: "end", text: last };
  },
});

const work = operation({
  label: "command.work",
  input: z.custom<Job>(),
  depends: { playAll },
  run: ({ playAll }, { input }) =>
    input.thread.agent === "command" ? playAll.run({ input }) : undefined,
});

export const command = capsule({
  label: "command",
  config: {
    /** Starts it in the folder of its thread. */
    run: runSlot.required,
  },
  exports: { work },
});
