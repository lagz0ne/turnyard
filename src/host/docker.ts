import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { promisify } from "node:util";

import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

// The command `docker`. Each container of this server has its label, so none stays behind.

/** The folder of this server. Its containers have it as their label. */
const home = tag<string>({ label: "docker.home" });

/** What the command gets of the environment. */
const env = tag<Readonly<Record<string, string | undefined>>>({ label: "docker.env" });

/** A short program ends in this time, or it fails. */
const SHORT = 120_000;

const command = operation({
  label: "docker.command",
  input: z.object({ args: z.array(z.string()), fault: z.optional(z.string()) }),
  depends: { env: env.required },
  run: async ({ env }, { input: { args, fault = "Docker does not work here." } }) => {
    const { stdout } = await promisify(execFile)("docker", args, {
      env,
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

/** Docker works, no old container runs, and the image is there. */
const ready = operation({
  label: "docker.ready",
  input: z.object({ image: z.string() }),
  depends: { sweep, command },
  run: async ({ sweep, command }, { input: { image } }) => {
    await sweep.run();
    const found = await command.run({ input: { args: ["images", "--quiet", image] } });

    if (found) return;
    throw new Error(`There is no image "${image}". For ours: docker build -t turnyard image`);
  },
});

/** What each container gets: no network, no rights, and our label. */
const flags = operation({
  label: "docker.flags",
  input: z.object({ name: z.string(), mounts: z.array(z.string()) }),
  depends: { home: home.required },
  run: ({ home }, { input: { name, mounts } }) => {
    const { uid, gid } = userInfo();
    return [
      ["--rm", "--init", "--pull=never", "--network=none"],
      ["--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=4096"],
      ["--name", name, "--label", `turnyard=${home}`, "--user", `${uid}:${gid}`],
      ["--workdir=/work"],
      mounts.flatMap((mount) => ["--volume", mount]),
    ].flat();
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
  }),
  depends: { ready, flags, command },
  run: async ({ ready, flags, command }, { input, clock, random }) => {
    const { image, mounts, script, args } = input;
    await ready.run({ input: { image } });
    const name = `turnyard-${random.uuid()}`;
    const over = new AbortController();
    const late = clock.sleep(SHORT, over.signal).then(
      () => command.run({ input: { args: ["rm", "--force", name] } }),
      () => undefined,
    );

    try {
      const all = ["run", ...flags.run({ input: { name, mounts } }), image, "sh", "-c", script];
      return await command.run({
        input: { args: [...all, "sh", ...args], fault: "A step with the files failed." },
      });
    } finally {
      over.abort();
      await late;
    }
  },
});

export const docker = capsule({
  label: "docker",
  config: { home: home.required, env: env.required },
  exports: { command, ready, flags, once },
});
