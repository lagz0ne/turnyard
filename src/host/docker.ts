import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { promisify } from "node:util";

import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { GRACE, type Launch, MOST, SHORT, type Work } from "./runner";

// The command `docker`. Each container of this server has its label, so none stays behind.

/** The folder of this server. Its containers have it as their label. */
const home = tag<string>({ label: "docker.home" });

/** What the command gets of the environment. */
const env = tag<Readonly<Record<string, string | undefined>>>({ label: "docker.env" });

const command = operation({
  label: "docker.command",
  input: z.object({
    args: z.array(z.string()),
    fault: z.optional(z.string()),
    /** More for its environment: the words of a command are no place for a pass. */
    more: z.optional(z.record(z.string(), z.string())),
  }),
  depends: { env: env.required },
  run: async ({ env }, { input: { args, fault = "Docker does not work here.", more } }) => {
    const { stdout } = await promisify(execFile)("docker", args, {
      env: { ...env, ...more },
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: unknown) => {
      const said = z.object({ stderr: z.string() }).safeParse(error);
      throw new Error(`${fault} ${said.data?.stderr ?? ""}`.trim());
    });
    return stdout.trim();
  },
});

const removeOld = operation({
  label: "docker.removeOld",
  depends: { home: home.required, command },
  run: async ({ home, command }) => {
    const args = ["ps", "--all", "--quiet", "--filter", `label=turnyard=${home}`];
    const old = await command.run({ input: { args } });
    if (old) await command.run({ input: { args: ["rm", "--force", ...old.split("\n")] } });
  },
});

const swept = resource({
  label: "docker.swept",
  factory: (): { once?: Promise<void> | undefined } => ({}),
});

/** Containers that an earlier server left behind end before the first new one starts. */
const sweep = operation({
  label: "docker.sweep",
  depends: { swept, removeOld },
  run: async ({ swept, removeOld }) => {
    // All first runs wait for the same one. When Docker is not there, the next run tries again.
    swept.once ??= removeOld.run().catch((error: unknown) => {
      swept.once = undefined;
      throw error;
    });
    await swept.once;
  },
});

/** The version of Docker. */
const version = operation({
  label: "docker.version",
  depends: { command },
  run: ({ command }) =>
    command.run({ input: { args: ["version", "--format", "{{.Server.Version}}"] } }),
});

const over = new Error("Docker did not answer.");

/** The id of an image. */
const image = operation({
  label: "docker.image",
  input: z.object({ image: z.string() }),
  depends: { command },
  run: async ({ command }, { input: { image } }) => {
    // By its name. A list of all images takes many seconds on a machine that has a lot of them.
    const args = ["image", "inspect", "--format", "{{.Id}}", image];
    const got = await command.settle({ input: { args } });
    if (got.status === "success") return got.value.replace("sha256:", "").slice(0, 12);

    const { message } = got.status === "failed" && got.error instanceof Error ? got.error : over;
    if (!message.toLowerCase().includes("no such image")) throw new Error(message);
    throw new Error(`There is no image "${image}". For ours, run: turnyard setup`);
  },
});

/** Docker works, no old container runs, and the image is there. */
const ready = operation({
  label: "docker.ready",
  input: z.object({ image: z.string() }),
  depends: { sweep, image },
  run: async ({ sweep, image }, { input }) => {
    await sweep.run();
    await image.run({ input });
  },
});

const volumeOf = operation({
  label: "docker.volumeOf",
  input: z.object({ files: z.string() }),
  run: (_, { input: { files } }) =>
    `turnyard-${createHash("sha256").update(files).digest("hex").slice(0, 24)}`,
});

/** How a container gets /work. Docker makes one folder of two layers, so this server needs no rights
 * for it. Each thread has one volume, also when two containers use it at the same time. */
const workFlag = operation({
  label: "docker.workFlag",
  input: z.object({ work: z.custom<Work>(), looks: z.boolean() }),
  depends: { home: home.required, volumeOf },
  run: ({ home, volumeOf }, { input: { work, looks } }) => {
    if (typeof work === "string") return ["--volume", `${work}:/work${looks ? ":ro" : ""}`];

    const { base, files, work: own } = work;
    const all = [
      ["type=volume", `src=${volumeOf.run({ input: { files } })}`, "dst=/work"],
      ["volume-driver=local", `volume-label=turnyard=${home}`],
      ["volume-opt=type=overlay", "volume-opt=device=overlay"],
      [`"volume-opt=o=lowerdir=${base},upperdir=${files},workdir=${own}"`],
      looks ? ["readonly"] : [],
    ];
    return ["--mount", all.flat().join(",")];
  },
});

/** The name of the files of a thread goes. Docker knows it also when no container has it. */
const dropVolume = operation({
  label: "docker.dropVolume",
  input: z.object({ files: z.string() }),
  depends: { volumeOf, command },
  run: async ({ volumeOf, command }, { input }) => {
    const name = volumeOf.run({ input });
    await command.run({ input: { args: ["volume", "rm", "--force", name] } });
  },
});

const workIn = {
  work: z.optional(z.custom<Work>()),
  /** It cannot write in /work. */
  looks: z.optional(z.boolean()),
};

/** What each container gets: no network, no rights, and our label. */
const flags = operation({
  label: "docker.flags",
  input: z.object({ name: z.string(), mounts: z.array(z.string()), ...workIn }),
  depends: { home: home.required, workFlag },
  run: ({ home, workFlag }, { input: { name, mounts, work, looks = false } }) => {
    const { uid, gid } = userInfo();
    return [
      ["--rm", "--init", "--pull=never", "--network=none"],
      ["--cap-drop=ALL", "--security-opt=no-new-privileges", `--pids-limit=${MOST}`],
      ["--name", name, "--label", `turnyard=${home}`, "--user", `${uid}:${gid}`],
      ["--workdir=/work"],
      work === undefined ? [] : workFlag.run({ input: { work, looks } }),
      mounts.flatMap((mount) => ["--volume", mount]),
    ].flat();
  },
});

/** Starts a program in a container of its own. */
const start = operation({
  label: "docker.start",
  input: z.object({ launch: z.custom<Launch>() }),
  depends: { env: env.required, flags },
  run: (deps, { input: { launch } }): ChildProcessWithoutNullStreams => {
    const { name, image, mounts, work, command } = launch;
    const box = deps.flags.run({ input: { name, mounts: [...mounts], work } });
    // Only the names: each user of this machine can read the words of a command. What the command
    // `docker` has too, such as HOME, has another value for it.
    const names = Object.entries(launch.env).flatMap(([key, value]) =>
      key in deps.env ? [`--env=${key}=${value}`] : ["--env", key],
    );
    return spawn("docker", ["run", ...box, "--interactive", ...names, image, ...command], {
      env: { ...launch.env, ...deps.env },
      stdio: ["pipe", "pipe", "pipe"],
      // Ctrl+C is for the server. It ends its containers itself.
      detached: true,
    });
  },
});

const end = operation({
  label: "docker.end",
  input: z.object({ name: z.string(), child: z.custom<ChildProcessWithoutNullStreams>() }),
  depends: { command, env: env.required },
  run: async ({ command, env }, { input: { name, child } }) => {
    const args = ["rm", "--force", name];
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      // Docker gives the signal to the program in the container.
      child.kill("SIGTERM");
      const late = setTimeout(() => {
        // The server can be closed by now, and then no operation runs any more.
        spawn("docker", args, { env, stdio: "ignore" }).on("error", () => undefined);
        child.kill("SIGKILL");
      }, GRACE);
      await gone;
      clearTimeout(late);
    }
    await command.run({ input: { args } });
  },
});

/** What a script wrote, when it is over. */
const hear = operation({
  label: "docker.hear",
  input: z.object({
    args: z.array(z.string()),
    fault: z.string(),
    more: z.record(z.string(), z.string()),
    until: z.optional(z.instanceof(AbortSignal)),
  }),
  depends: { command },
  run: async ({ command }, { input: { until, ...input } }) => {
    const got = await command.settle({ input });
    if (got.status === "success") return got.value;
    // We ended it, so this is no fault of it.
    until?.throwIfAborted();
    throw got.status === "failed" ? got.error : got.reason;
  },
});

/** Runs a short script in a container of its own, and answers what it writes. */
const once = operation({
  label: "docker.once",
  input: z.object({
    image: z.string(),
    mounts: z.array(z.string()),
    script: z.string(),
    args: z.array(z.string()),
    ...workIn,
    /** It gets this time, in place of two minutes. */
    limit: z.optional(z.number()),
    env: z.optional(z.record(z.string(), z.string())),
    fault: z.optional(z.string()),
    /** It ends at once when this is over. */
    until: z.optional(z.instanceof(AbortSignal)),
  }),
  depends: { ready, flags, command, hear },
  run: async ({ ready, flags, command, hear }, { input, clock, random }) => {
    const { image, mounts, script, args, work, looks, limit = SHORT, env = {}, until } = input;
    const { fault = "A step with the files failed." } = input;
    await ready.run({ input: { image } });
    const name = `turnyard-${random.uuid()}`;
    const over = new AbortController();
    const stop = () => command.run({ input: { args: ["rm", "--force", name] } });
    const late = clock.sleep(limit, over.signal).then(stop, () => undefined);
    const gone = () => void stop().catch(() => undefined);
    until?.addEventListener("abort", gone, { once: true });

    try {
      until?.throwIfAborted();
      const box = flags.run({ input: { name, mounts, work, looks } });
      // Only the names, as the values are in the environment.
      const names = Object.keys(env).flatMap((key) => ["--env", key]);
      const all = ["run", ...box, ...names, image, "sh", "-c", script, "sh", ...args];
      return await hear.run({ input: { args: all, fault, more: env, until } });
    } finally {
      until?.removeEventListener("abort", gone);
      over.abort();
      await late;
    }
  },
});

export const docker = capsule({
  label: "docker",
  config: { home: home.required, env: env.required },
  exports: { command, dropVolume, version, image, sweep, ready, start, end, once },
});
