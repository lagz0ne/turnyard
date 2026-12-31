import { type ChildProcess, execFile, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";

import type { SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

// The program of Claude Code. "Stopped" means here that it is gone, with the commands it started.

/** It gets this time to end its own commands. Less than the time that the lease leaves. */
const GRACE = 5000;

const isOn = operation({
  label: "claude.isOn",
  input: z.object({ pid: z.number(), session: z.string() }),
  run: async (_, { input: { pid, session } }) => {
    // The number can belong to another program by now. Ours has the session in its command.
    const { stdout } = await promisify(execFile)("ps", [
      "-ww",
      "-o",
      "args=",
      "-p",
      `${pid}`,
    ]).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === 1) return { stdout: "" };
      throw error;
    });
    return stdout.includes(session);
  },
});

const signalTo = operation({
  label: "claude.signalTo",
  input: z.object({ pid: z.number(), signal: z.enum(["SIGTERM", "SIGKILL"]) }),
  run: (_, { input: { pid, signal } }) => {
    try {
      // The kill is for all that the program started in its group.
      process.kill(signal === "SIGKILL" ? -pid : pid, signal);
    } catch {
      // It is gone already.
    }
  },
});

/** Ends the program that an earlier server left behind when it died. */
export const endOld = operation({
  label: "claude.endOld",
  input: z.object({ pidFile: z.string(), session: z.string() }),
  depends: { isOn, signalTo },
  run: async ({ isOn, signalTo }, { input: { pidFile, session }, clock }) => {
    const pid = Number(await readFile(pidFile, "utf8").catch(() => "0"));
    if (!pid) return;

    const kills = clock.currentTimeMillis() + GRACE;
    let signal: "SIGTERM" | "SIGKILL" | undefined = "SIGTERM";
    while (await isOn.run({ input: { pid, session } })) {
      if (signal) signalTo.run({ input: { pid, signal } });
      signal = clock.currentTimeMillis() > kills ? "SIGKILL" : undefined;
      await clock.sleep(50);
    }
    await rm(pidFile, { force: true });
  },
});

export const startProgram = operation({
  label: "claude.startProgram",
  input: z.object({ options: z.custom<SpawnOptions>(), pidFile: z.string() }),
  run: (_, { input: { options, pidFile } }) => {
    const { command, args, cwd, env } = options;
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    if (child.pid !== undefined) writeFileSync(pidFile, `${child.pid}`);
    return child;
  },
});

/** Stops the program, and waits until it is gone. */
export const endProgram = operation({
  label: "claude.endProgram",
  input: z.object({ child: z.custom<ChildProcess>(), pidFile: z.string() }),
  depends: { signalTo },
  run: async ({ signalTo }, { input: { child, pidFile } }) => {
    const { pid } = child;
    if (pid !== undefined && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      signalTo.run({ input: { pid, signal: "SIGTERM" } });
      const kill = setTimeout(() => signalTo.run({ input: { pid, signal: "SIGKILL" } }), GRACE);
      await gone;
      clearTimeout(kill);
    }
    await rm(pidFile, { force: true });
  },
});
