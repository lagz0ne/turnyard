import { join } from "node:path";

// The program file, as you would use it.

const [file = ""] = process.argv.slice(2);
const program = join(process.cwd(), file);

type Env = Record<string, string | undefined>;

/** One command, and what it wrote. */
export const call = async (env: Env, ...args: string[]) => {
  const one = Bun.spawn([program, ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, note] = await Promise.all([
    new Response(one.stdout).text(),
    new Response(one.stderr).text(),
  ]);
  process.stdout.write(out + note);
  return { out, note, code: await one.exited };
};

/** A program that runs until you stop it, such as `serve`. It is ready after its first words. */
export const start = async (env: Env, ...args: string[]) => {
  // With PROFILE=<folder>, a server writes there where its time went.
  const { PROFILE } = process.env;
  const profiled = ["bun", "--cpu-prof", `--cpu-prof-dir=${PROFILE}`, "cmds/turnyard.ts"];
  const words = PROFILE && args[0] === "serve" ? profiled : [program];

  const one = Bun.spawn([...words, ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "inherit",
  });
  await one.stdout.getReader().read();
  return {
    /** It answers how long that took. */
    stop: async (how: "SIGTERM" | "SIGKILL" = "SIGTERM") => {
      const begins = performance.now();
      one.kill(how);
      await one.exited;
      return performance.now() - begins;
    },
  };
};
