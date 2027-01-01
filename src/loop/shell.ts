import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

// The shell of the agent. It is one shell for the whole run, so `cd` and `export` stay. What a command
// writes goes to a file: so a program that it leaves behind does not hold the next command.

/** The folder of the thread. */
export const work = tag<string>({ label: "loop.work" });

/** A command can take so long. */
export const patience = tag<number>({ label: "loop.patience" });

/** So much of its words goes to the model: the start and the end of them. */
const HEAD = 8_000;
const TAIL = 16_000;

type Shell = {
  child: ChildProcess | undefined;
  /** Gives the exit code of the command that runs. */
  over: (code: string) => void;
  /** It ends with all that it started. A stopped run can do this too. */
  readonly kill: () => void;
  readonly dir: string;
  count: number;
};

const shell = resource({
  label: "loop.shell",
  factory: async (_, { defer }): Promise<Shell> => {
    const dir = await mkdtemp(join(tmpdir(), "loop-"));
    const shell: Shell = {
      child: undefined,
      over: () => undefined,
      kill: () => {
        const pid = shell.child?.pid;
        shell.child = undefined;
        try {
          if (pid !== undefined) process.kill(-pid, "SIGKILL");
        } catch {
          // It is gone already.
        }
      },
      dir,
      count: 0,
    };
    defer(async () => {
      shell.kill();
      await rm(dir, { recursive: true, force: true });
    });
    return shell;
  },
});

/** Starts it, when it does not run. */
const begin = operation({
  label: "loop.begin",
  input: z.object({ shell: z.custom<Shell>() }),
  depends: { work: work.required },
  run: ({ work }, { input: { shell } }) => {
    if (shell.child) return shell.child;

    const child = spawn("bash", ["--noprofile", "--norc"], {
      cwd: work,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    createInterface({ input: child.stdout }).on("line", (code) => shell.over(code));
    child.stdin.on("error", () => undefined);
    child.on("close", () => {
      if (shell.child === child) shell.child = undefined;
      shell.over("ended");
    });
    shell.child = child;
    return child;
  },
});

/** What a command wrote, without the middle when it is long. */
const wordsIn = operation({
  label: "loop.wordsIn",
  input: z.object({ file: z.string() }),
  run: async (_, { input: { file } }) => {
    const wrote = await open(file, "r").catch(() => undefined);
    if (!wrote) return "";
    try {
      const { size } = await wrote.stat();
      if (size <= HEAD + TAIL) return (await wrote.readFile("utf8")).trimEnd();

      const head = await wrote.read(Buffer.alloc(HEAD), 0, HEAD, 0);
      const tail = await wrote.read(Buffer.alloc(TAIL), 0, TAIL, size - TAIL);
      const left = size - HEAD - TAIL;
      return `${head.buffer.toString()}\n(${left} bytes are left out here.)\n${tail.buffer.toString().trimEnd()}`;
    } finally {
      await wrote.close();
    }
  },
});

/** One command in the shell. */
export const bash = operation({
  label: "loop.bash",
  input: z.object({ command: z.string() }),
  depends: { shell, begin, wordsIn, patience: patience.required },
  run: async ({ shell, begin, wordsIn, patience }, { input: { command }, signal }) => {
    const child = begin.run({ input: { shell } });
    shell.count += 1;
    const file = join(shell.dir, String(shell.count));
    await writeFile(file, command);

    const ended = Promise.withResolvers<string>();
    shell.over = ended.resolve;
    const late = setTimeout(() => ended.resolve("late"), patience);
    const stop = () => ended.resolve("stopped");
    signal.addEventListener("abort", stop, { once: true });
    child.stdin?.write(`. ${file} < /dev/null > ${file}.out 2>&1; echo $?\n`);

    const code = await ended.promise;
    clearTimeout(late);
    signal.removeEventListener("abort", stop);
    if (code === "late" || code === "stopped") shell.kill();
    signal.throwIfAborted();

    const words = await wordsIn.run({ input: { file: `${file}.out` } });
    const ends: Record<string, string> = {
      late: `(It took more than ${Math.round(patience / 1000)} seconds, so it was stopped. The shell is a new one.)`,
      ended: "(It ended the shell. The next command gets a new one.)",
      0: "",
    };
    const end = ends[code] ?? `(It ended with ${code}.)`;
    return { text: [words, end].filter(Boolean).join("\n") || "(no words)", good: code === "0" };
  },
});

/** A new shell, because the model asks for one. */
export const again = operation({
  label: "loop.again",
  depends: { shell },
  run: async ({ shell }) => {
    shell.kill();
    return { text: "The shell is a new one.", good: true };
  },
});
