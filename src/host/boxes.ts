import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { userInfo } from "node:os";
import { basename, dirname } from "node:path";
import { promisify } from "node:util";

import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Place } from "./folders";
import type { Grant, Pass } from "./gate";
import type { Project } from "./projects";

// The container of a run. It sees the folder of its thread and the door of the gate, and nothing
// else of this machine: no network, no key, no other thread. "Ended" means that it is gone, with
// all that ran in it.

/** The folder of this server. Its containers have it as their label. */
const home = tag<string>({ label: "boxes.home" });

/** What the command `docker` gets of the environment. */
const env = tag<Readonly<Record<string, string | undefined>>>({ label: "boxes.env" });

/** The folder with the door of the gate. */
const door = tag<string>({ label: "boxes.door" });

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "boxes.project" });

const placeSlot = tag<
  Operation.Handle<Promise<Place>, { thread: string; repo?: string | undefined }>
>({ label: "boxes.place" });

const gateSlot = tag<Operation.Handle<Promise<Pass>, { grant: Grant }>>({
  label: "boxes.gate",
});

/** An agent gets this time to end by itself. Less than the time that the lease leaves. */
const GRACE = 5000;

const PORT = 4000;

/** In the container, this port is the door. Tools know addresses, not files. */
const ENTRY = `socat TCP-LISTEN:${PORT},bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/gate/gate.sock 2>/dev/null &
exec "$0" "$@"`;

const docker = operation({
  label: "boxes.docker",
  input: z.object({ args: z.array(z.string()) }),
  depends: { env: env.required },
  run: async ({ env }, { input: { args } }) => {
    const { stdout } = await promisify(execFile)("docker", args, { env }).catch(
      (error: unknown) => {
        const said = z.object({ stderr: z.string() }).safeParse(error);
        throw new Error(`Docker does not work here. ${said.data?.stderr ?? ""}`.trim());
      },
    );
    return stdout.trim();
  },
});

const removeOld = operation({
  label: "boxes.removeOld",
  depends: { home: home.required, docker },
  run: async ({ home, docker }) => {
    const args = ["ps", "--all", "--quiet", "--filter", `label=turnyard=${home}`];
    const old = await docker.run({ input: { args } });
    if (old) await docker.run({ input: { args: ["rm", "--force", ...old.split("\n")] } });
  },
});

const swept = resource({
  label: "boxes.swept",
  factory: (): { once?: Promise<void> | undefined } => ({}),
});

/** Containers that an earlier server left behind end before the first new one starts. */
const sweep = operation({
  label: "boxes.sweep",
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

const checkImage = operation({
  label: "boxes.checkImage",
  input: z.object({ image: z.string() }),
  depends: { docker },
  run: async ({ docker }, { input: { image } }) => {
    const found = await docker.run({ input: { args: ["images", "--quiet", image] } });

    if (found) return;
    throw new Error(`There is no image "${image}". For ours: docker build -t turnyard image`);
  },
});

export type Program = {
  /** The program on this machine. The container sees its folder. */
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
};

const start = operation({
  label: "boxes.start",
  input: z.object({
    name: z.string(),
    image: z.string(),
    place: z.custom<Place>(),
    program: z.custom<Program>(),
  }),
  depends: { home: home.required, env: env.required, door: door.required },
  run: (deps, { input: { name, image, place, program } }): ChildProcessWithoutNullStreams => {
    const { command, args } = program;
    const { uid, gid } = userInfo();

    const mounts = [
      `${place.work}:/work`,
      `${place.state}:/home/agent`,
      `${deps.door}:/gate:ro`,
      `${dirname(command)}:/opt/agent:ro`,
      // Its clone reads the old objects from here, by the same path.
      ...(place.store ? [`${place.store}:${place.store}:ro`] : []),
    ];

    const inside = Object.entries(program.env).filter(
      ([key, value]) => value !== undefined && !["HOME", "PATH"].includes(key),
    );
    const flags = [
      ["--rm", "--interactive", "--init", "--pull=never", "--network=none"],
      ["--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=4096"],
      ["--name", name, "--label", `turnyard=${deps.home}`, "--user", `${uid}:${gid}`],
      ["--workdir=/work", "--env=HOME=/home/agent"],
      // Only the names: each user of this machine can read the words of a command.
      inside.flatMap(([key]) => ["--env", key]),
      mounts.flatMap((mount) => ["--volume", mount]),
    ].flat();

    return spawn(
      "docker",
      ["run", ...flags, image, "sh", "-c", ENTRY, `/opt/agent/${basename(command)}`, ...args],
      {
        env: { ...Object.fromEntries(inside), ...deps.env },
        stdio: ["pipe", "pipe", "pipe"],
        // Ctrl+C is for the server. It ends its containers itself.
        detached: true,
      },
    );
  },
});

const end = operation({
  label: "boxes.end",
  input: z.object({ name: z.string(), child: z.custom<ChildProcessWithoutNullStreams>() }),
  depends: { docker },
  run: async ({ docker }, { input: { name, child } }) => {
    const remove = () => docker.run({ input: { args: ["rm", "--force", name] } });
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      // Docker gives the signal to the program in the container.
      child.kill("SIGTERM");
      const late = setTimeout(() => {
        void remove().catch(() => undefined);
        child.kill("SIGKILL");
      }, GRACE);
      await gone;
      clearTimeout(late);
    }
    await remove();
  },
});

export type Box = {
  /** The home folder of the agent, on this machine. It stays between runs. */
  readonly state: string;
  /** The folder of the thread, as the agent sees it. */
  readonly work: string;
  readonly hosts: readonly string[];
  /** The address of the gate, and the pass for it. */
  readonly url: string;
  readonly pass: string;
  /** What each program in the container needs. */
  readonly env: Readonly<Record<string, string>>;
  readonly start: (program: Program) => ChildProcessWithoutNullStreams;
  /** Ends the program, and waits until the container is gone. */
  readonly end: () => Promise<void>;
};

/** A container for one run of a thread. */
const open = operation({
  label: "boxes.open",
  input: z.object({ thread: z.string(), project: z.string() }),
  depends: {
    sweep,
    project: projectSlot.required,
    place: placeSlot.required,
    gate: gateSlot.required,
    checkImage,
    start,
    end,
  },
  run: async (deps, { input, random }): Promise<Box> => {
    const { repo, account, hosts, image } = deps.project.run({ input: { name: input.project } });
    await deps.sweep.run();
    await deps.checkImage.run({ input: { image } });
    const place = await deps.place.run({ input: { thread: input.thread, repo } });
    const { pass, end: endPass } = await deps.gate.run({ input: { grant: { account, hosts } } });

    const name = `turnyard-${random.uuid()}`;
    const proxy = `http://run:${pass}@127.0.0.1:${PORT}`;
    let child: ChildProcessWithoutNullStreams | undefined;
    let ending: Promise<void> | undefined;
    return {
      state: place.state,
      work: "/work",
      hosts,
      url: `http://127.0.0.1:${PORT}`,
      pass,
      env: {
        ...place.env,
        LANG: "C.UTF-8",
        HTTPS_PROXY: proxy,
        HTTP_PROXY: proxy,
        https_proxy: proxy,
        http_proxy: proxy,
        NO_PROXY: "127.0.0.1",
        no_proxy: "127.0.0.1",
      },
      start: (program) => (child = deps.start.run({ input: { name, image, place, program } })),
      end: () => {
        endPass();
        return (ending ??= child ? deps.end.run({ input: { name, child } }) : Promise.resolve());
      },
    };
  },
});

export const boxes = capsule({
  label: "boxes",
  config: {
    home: home.required,
    env: env.required,
    door: door.required,
    project: projectSlot.required,
    /** The folder of a thread. */
    place: placeSlot.required,
    /** Gives a pass. */
    gate: gateSlot.required,
  },
  exports: { open },
});
