import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { basename, dirname } from "node:path";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Thread, Tokens } from "@/thread/shapes";

import { type Coder, coders } from "./accounts";
import type { Work } from "./docker";
import type { Place } from "./folders";
import type { Grant, Pass } from "./gate";
import type { Project } from "./projects";

// The container of a run. It sees the folder of its thread and the door of the gate, and nothing
// else of this machine: no network, no key, no other thread. "Ended" means that it is gone, with
// all that ran in it.

/** What the command `docker` gets of the environment. */
const env = tag<Readonly<Record<string, string | undefined>>>({ label: "boxes.env" });

const commandSlot = tag<Operation.Handle<Promise<string>, { args: string[] }>>({
  label: "boxes.command",
});

const readySlot = tag<Operation.Handle<Promise<void>, { image: string }>>({ label: "boxes.ready" });

const flagsSlot = tag<
  Operation.Handle<string[], { name: string; mounts: string[]; work?: Work | undefined }>
>({
  label: "boxes.flags",
});

/** The folder with the door of the gate. */
const door = tag<string>({ label: "boxes.door" });

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "boxes.project" });

const placeSlot = tag<
  Operation.Handle<
    Promise<Place>,
    { thread: Thread; repo?: string | undefined; image: string; until?: AbortSignal | undefined }
  >
>({ label: "boxes.place" });

/** The account of a run: the first one in this list that works in this agent. */
const fitSlot = tag<Operation.Handle<Promise<string>, { names: string[]; agent: Coder }>>({
  label: "boxes.fit",
});

const gateSlot = tag<Operation.Handle<Promise<Pass>, { grant: Required<Grant> }>>({
  label: "boxes.gate",
});

/** An agent gets this time to end by itself. Less than the time that the lease leaves. */
const GRACE = 5000;

const PORT = 4000;

/** In the container, this port is the door. Tools know addresses, not files. */
export const ENTRY = `socat TCP-LISTEN:${PORT},bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/gate/gate.sock 2>/dev/null &
exec "$0" "$@"`;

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
  depends: { env: env.required, door: door.required, flags: flagsSlot.required },
  run: (deps, { input: { name, image, place, program } }): ChildProcessWithoutNullStreams => {
    const { command, args } = program;
    const mounts = [
      `${place.state}:/home/agent`,
      `${deps.door}:/gate:ro`,
      `${dirname(command)}:/opt/agent:ro`,
      // Its Git reads the old objects from here, by the same path.
      ...place.reads.map((path) => `${path}:${path}:ro`),
    ];

    const inside = Object.entries(program.env).filter(
      ([key, value]) => value !== undefined && !["HOME", "PATH"].includes(key),
    );
    const flags = [
      ...deps.flags.run({ input: { name, mounts, work: place.work } }),
      "--interactive",
      "--env=HOME=/home/agent",
      // Only the names: each user of this machine can read the words of a command.
      ...inside.flatMap(([key]) => ["--env", key]),
    ];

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
  depends: { command: commandSlot.required },
  run: async ({ command }, { input: { name, child } }) => {
    const remove = () => command.run({ input: { args: ["rm", "--force", name] } });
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

/** Each program in a container finds the gate with these. */
export const proxyEnv = operation({
  label: "boxes.proxyEnv",
  input: z.object({ pass: z.string() }),
  run: (_, { input: { pass } }) => {
    const proxy = `http://run:${pass}@127.0.0.1:${PORT}`;
    return {
      LANG: "C.UTF-8",
      HTTPS_PROXY: proxy,
      HTTP_PROXY: proxy,
      https_proxy: proxy,
      http_proxy: proxy,
      NO_PROXY: "127.0.0.1",
      no_proxy: "127.0.0.1",
    };
  },
});

/** Git in the container talks with our gate, and shows its pass. */
const gitEnv = operation({
  label: "boxes.gitEnv",
  input: z.object({ code: z.optional(z.string()), url: z.string(), pass: z.string() }),
  run: (_, { input: { code, url, pass } }): Record<string, string> => {
    if (code === undefined) return {};

    const settings = [
      [`url.${url}/git.insteadOf`, code],
      [`http.${url}/.extraHeader`, `Authorization: Bearer ${pass}`],
      ["push.autoSetupRemote", "true"],
    ];
    const all = settings.flatMap(([key = "", value = ""], i) => [
      [`GIT_CONFIG_KEY_${i}`, key],
      [`GIT_CONFIG_VALUE_${i}`, value],
    ]);
    return { GIT_CONFIG_COUNT: String(settings.length), ...Object.fromEntries(all) };
  },
});

export type Box = {
  /** The home folder of the agent, on this machine. It stays between runs. */
  readonly state: string;
  /** The home folder of the agent that this thread branched from. */
  readonly origin?: string | undefined;
  /** The folder of the thread, as the agent sees it. */
  readonly work: string;
  readonly hosts: readonly string[];
  /** Its folder has a Git remote: our gate. */
  readonly remote: boolean;
  /** The address of the gate, and the pass for it. */
  readonly url: string;
  readonly pass: string;
  readonly kind: Pass["kind"];
  /** All tokens of this run until now. */
  readonly used: () => Tokens;
  /** When the account has room again, as its provider said it. 0: it said nothing. */
  readonly resets: () => number;
  /** What each program in the container needs. */
  readonly env: Readonly<Record<string, string>>;
  readonly start: (program: Program) => ChildProcessWithoutNullStreams;
  /** Ends the program, and waits until the container is gone. */
  readonly end: () => Promise<void>;
};

/** A container for one run of a thread. */
const open = operation({
  label: "boxes.open",
  input: z.object({
    thread: z.custom<Thread>(),
    agent: z.enum(coders),
    until: z.optional(z.instanceof(AbortSignal)),
  }),
  depends: {
    ready: readySlot.required,
    project: projectSlot.required,
    place: placeSlot.required,
    gate: gateSlot.required,
    fit: fitSlot.required,
    proxyEnv,
    gitEnv,
    start,
    end,
  },
  run: async (deps, { input: { thread, agent, until }, random }): Promise<Box> => {
    const project = deps.project.run({ input: { name: thread.project } });
    const { repo, hosts, image } = project;
    const account = await deps.fit.run({ input: { names: project.accounts, agent } });
    await deps.ready.run({ input: { image } });
    const place = await deps.place.run({ input: { thread, repo, image, until } });
    const {
      pass,
      kind,
      used,
      resets,
      end: endPass,
    } = await deps.gate.run({
      input: { grant: { hosts, run: { account, agent, thread } } },
    });

    const name = `turnyard-${random.uuid()}`;
    const url = `http://127.0.0.1:${PORT}`;
    let child: ChildProcessWithoutNullStreams | undefined;
    let ending: Promise<void> | undefined;
    return {
      state: place.state,
      origin: place.origin,
      work: "/work",
      hosts,
      remote: place.code !== undefined,
      url,
      pass,
      kind,
      used,
      resets,
      env: {
        ...place.env,
        ...deps.gitEnv.run({ input: { code: place.code, url, pass } }),
        ...deps.proxyEnv.run({ input: { pass } }),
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
    env: env.required,
    /** The command `docker`, and what each container gets. */
    command: commandSlot.required,
    ready: readySlot.required,
    flags: flagsSlot.required,
    door: door.required,
    project: projectSlot.required,
    /** The folder of a thread. */
    place: placeSlot.required,
    /** Gives a pass. */
    gate: gateSlot.required,
    /** Picks the account. */
    fit: fitSlot.required,
  },
  exports: { open },
});
