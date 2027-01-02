import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { basename, dirname } from "node:path";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { CHECK } from "@/thread/numbers";
import type { Payer, Thread, Tokens } from "@/thread/shapes";

import { coders } from "./accounts";
import type { Place } from "./folders";
import type { Grant, Pass } from "./gate";
import type { Picked } from "./payers";
import type { Project } from "./projects";
import type { End, Once, Ready, Start } from "./runner";
import type { Caller } from "./wishes";

// The container of a run. It sees the folder of its thread and the door of the gate, and nothing
// else of this machine: no network, no key, no other thread. "Ended" means that it is gone, with
// all that ran in it.

const readySlot = tag<Ready>({ label: "boxes.ready" });

const startSlot = tag<Start>({ label: "boxes.launch" });

const endSlot = tag<End>({ label: "boxes.end" });

/** The folder with the door of the gate. */
const door = tag<string>({ label: "boxes.door" });

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "boxes.project" });

const placeSlot = tag<
  Operation.Handle<
    Promise<Place>,
    { thread: Thread; repo?: string | undefined; image: string; until?: AbortSignal | undefined }
  >
>({ label: "boxes.place" });

/** The folder with the files that a person gave to this thread. */
const givenSlot = tag<Operation.Handle<Promise<string>, { thread: string }>>({
  label: "boxes.given",
});

/** The account of a run. */
const pickSlot = tag<
  Operation.Handle<Promise<Picked>, { project: string; agent: string; choice?: string | undefined }>
>({ label: "boxes.pick" });

const gateSlot = tag<
  Operation.Handle<Promise<Pass>, { grant: Grant & { readonly run: NonNullable<Grant["run"]> } }>
>({
  label: "boxes.gate",
});

/** A way out for a program that makes no model calls. */
const waySlot = tag<
  Operation.Handle<
    Promise<Pick<Pass, "pass" | "end">>,
    { hosts: readonly string[]; who?: Caller | undefined }
  >
>({ label: "boxes.way" });

/** The stand-ins of a thread, and what programs need to use them. */
const secretsSlot = tag<Operation.Handle<Promise<Record<string, string>>, { who: Caller }>>({
  label: "boxes.secrets",
});

const onceSlot = tag<Once>({ label: "boxes.once" });

/** Fetches what the repository has now. */
const renewSlot = tag<Operation.Handle<Promise<void>, { project: string; repo: string }>>({
  label: "boxes.renew",
});

const PORT = 4000;

/** In the container, this port is the door. Tools know addresses, not files. */
export const ENTRY = `socat TCP-LISTEN:${PORT},bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/gate/gate.sock 2>/dev/null &
[ -z "$SSL_CERT_FILE" ] || cat /etc/ssl/certs/ca-certificates.crt /gate/ca.pem > "$SSL_CERT_FILE" 2>/dev/null
exec "$0" "$@"`;

export type Program = {
  /** The program on this machine. The container sees its folder. */
  readonly command: string;
  /** The container sees only the file. Its folder is not ours. */
  readonly alone?: boolean;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
};

const start = operation({
  label: "boxes.start",
  input: z.object({
    name: z.string(),
    image: z.string(),
    place: z.custom<Place>(),
    given: z.string(),
    program: z.custom<Program>(),
  }),
  depends: { door: door.required, launch: startSlot.required },
  run: (
    deps,
    { input: { name, image, place, given, program } },
  ): ChildProcessWithoutNullStreams => {
    const { command, args, alone = false } = program;
    const mounts = [
      `${place.state}:/home/agent`,
      `${deps.door}:/gate:ro`,
      `${given}:/given:ro`,
      alone ? `${command}:/opt/agent/${basename(command)}:ro` : `${dirname(command)}:/opt/agent:ro`,
      // Its Git reads the old objects from here, by the same path.
      ...place.reads.map((path) => `${path}:${path}:ro`),
    ];
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(program.env)) {
      if (value !== undefined && key !== "PATH") env[key] = value;
    }
    env.HOME = "/home/agent";

    const all = ["sh", "-c", ENTRY, `/opt/agent/${basename(command)}`, ...args];
    const launch = { name, image, mounts, work: place.work, env, command: all };
    return deps.launch.run({ input: { launch } });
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
  readonly payer: Payer;
  /** All tokens of this run until now. */
  readonly used: () => Tokens;
  /** When the thread can go on after a full account, as its provider said it. 0: at once, because
   * the next run has another account, or the provider said nothing. */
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
    /** Whose model calls it makes. */
    agent: z.enum(coders),
    until: z.optional(z.instanceof(AbortSignal)),
  }),
  depends: {
    ready: readySlot.required,
    project: projectSlot.required,
    place: placeSlot.required,
    given: givenSlot.required,
    gate: gateSlot.required,
    pick: pickSlot.required,
    secrets: secretsSlot.required,
    proxyEnv,
    gitEnv,
    start,
    end: endSlot.required,
  },
  run: async (deps, { input: { thread, agent, until }, random }): Promise<Box> => {
    const project = deps.project.run({ input: { name: thread.project } });
    const { repo, hosts, image } = project;
    const { spare, ...payer } = await deps.pick.run({
      input: { project: thread.project, agent: thread.agent, choice: thread.account },
    });
    await deps.ready.run({ input: { image } });
    const place = await deps.place.run({ input: { thread, repo, image, until } });
    const given = await deps.given.run({ input: { thread: thread.id } });
    const {
      pass,
      kind,
      used,
      resets,
      end: endPass,
    } = await deps.gate.run({
      input: { grant: { hosts, run: { account: payer.account, agent, thread } } },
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
      payer,
      used,
      resets: () => (spare ? 0 : resets()),
      env: {
        ...(await deps.secrets.run({ input: { who: thread } })),
        ...place.env,
        ...deps.gitEnv.run({ input: { code: place.code, url, pass } }),
        ...deps.proxyEnv.run({ input: { pass } }),
      },
      start: (program) =>
        (child = deps.start.run({ input: { name, image, place, given, program } })),
      end: () => {
        endPass();
        return (ending ??= child ? deps.end.run({ input: { name, child } }) : Promise.resolve());
      },
    };
  },
});

/** Before a command that reads the store, and not our gate: what the agent pushed is in the repository
 * only. The answer is what its words start with. */
const renewed = operation({
  label: "boxes.renewed",
  input: z.object({ project: z.string(), repo: z.optional(z.string()) }),
  depends: { renew: renewSlot.required },
  run: async ({ renew }, { input: { project, repo } }) => {
    if (repo === undefined) return "";

    const got = await renew.settle({ input: { project, repo } });
    if (got.status === "success") return "";
    return 'echo "(The repository did not answer, so origin can be too old.)"\n';
  },
});

/** A command that is the agent. It works where the other agents work, with the same addresses, and no
 * account. */
const bare = operation({
  label: "boxes.bare",
  input: z.object({
    thread: z.custom<Thread>(),
    command: z.string(),
    until: z.instanceof(AbortSignal),
  }),
  depends: {
    door: door.required,
    project: projectSlot.required,
    place: placeSlot.required,
    given: givenSlot.required,
    way: waySlot.required,
    secrets: secretsSlot.required,
    launch: startSlot.required,
    end: endSlot.required,
    ready: readySlot.required,
    renewed,
    proxyEnv,
  },
  run: async (deps, { input: { thread, command, until }, random }) => {
    const { repo, hosts, image } = deps.project.run({ input: { name: thread.project } });
    await deps.ready.run({ input: { image } });
    const place = await deps.place.run({ input: { thread, repo, image, until } });
    const note = await deps.renewed.run({ input: { project: thread.project, repo } });
    const given = await deps.given.run({ input: { thread: thread.id } });
    const own = await deps.secrets.run({ input: { who: thread } });
    const { pass, end: endPass } = await deps.way.run({ input: { hosts, who: thread } });

    const name = `turnyard-${random.uuid()}`;
    const child = deps.launch.run({
      input: {
        launch: {
          name,
          image,
          mounts: [
            `${place.state}:/home/agent`,
            `${deps.door}:/gate:ro`,
            `${given}:/given:ro`,
            ...place.reads.map((path) => `${path}:${path}:ro`),
          ],
          work: place.work,
          env: {
            ...own,
            ...place.env,
            ...deps.proxyEnv.run({ input: { pass } }),
            HOME: "/home/agent",
          },
          command: ["sh", "-c", ENTRY, "sh", "-c", `exec 2>&1\n${note}${command}`],
        },
      },
    });
    let ending: Promise<void> | undefined;
    const end = () => {
      endPass();
      until.removeEventListener("abort", stop);
      return (ending ??= deps.end.run({ input: { name, child } }));
    };
    const stop = () => void end();
    until.addEventListener("abort", stop, { once: true });
    if (until.aborted) stop();
    return { child, end };
  },
});

/** Runs a command, and writes the end of its words and its exit code. */
const PROVE = `timeout --kill-after=5 "$2" sh -c "$1" > /tmp/words 2>&1 < /dev/null
code=$?
tail -c 4000 /tmp/words
printf '\\n%s' "$code"`;

/** The exit code of \`timeout\` when the time is over. */
const LATE = 124;

/** Runs the check of a task where its agent worked: the same folder, home and addresses, and no account. */
const check = operation({
  label: "boxes.check",
  input: z.object({
    thread: z.custom<Thread>(),
    run: z.string(),
    until: z.instanceof(AbortSignal),
  }),
  depends: {
    door: door.required,
    project: projectSlot.required,
    place: placeSlot.required,
    way: waySlot.required,
    secrets: secretsSlot.required,
    once: onceSlot.required,
    ready: readySlot.required,
    renewed,
    proxyEnv,
  },
  run: async (deps, { input: { thread, run, until } }) => {
    const { repo, hosts, image } = deps.project.run({ input: { name: thread.project } });
    await deps.ready.run({ input: { image } });
    const place = await deps.place.run({ input: { thread, repo, image, until } });
    const note = await deps.renewed.run({ input: { project: thread.project, repo } });
    const own = await deps.secrets.run({ input: { who: thread } });
    const { pass, end } = await deps.way.run({ input: { hosts, who: thread } });

    try {
      const out = await deps.once.run({
        input: {
          image,
          work: place.work,
          mounts: [
            `${place.state}:/home/agent`,
            `${deps.door}:/gate:ro`,
            ...place.reads.map((path) => `${path}:${path}:ro`),
          ],
          script: ENTRY,
          args: ["-c", PROVE, "check", `${note}${run}`, String(CHECK / 1000)],
          env: {
            ...own,
            ...place.env,
            ...deps.proxyEnv.run({ input: { pass } }),
            HOME: "/home/agent",
          },
          // It ends by itself before that.
          limit: CHECK + 30_000,
          fault: "The container of the check broke.",
          until,
        },
      });
      const at = out.lastIndexOf("\n");
      const code = Number(out.slice(at + 1));
      const late = code === LATE ? `\n(It took more than ${CHECK / 60_000} minutes.)` : "";
      return { passed: code === 0, text: `${out.slice(0, Math.max(at, 0)).trim()}${late}`.trim() };
    } finally {
      end();
    }
  },
});

export const boxes = capsule({
  label: "boxes",
  config: {
    /** The runner: it makes the closed place of a run. */
    ready: readySlot.required,
    start: startSlot.required,
    end: endSlot.required,
    door: door.required,
    project: projectSlot.required,
    /** The folder of a thread. */
    place: placeSlot.required,
    given: givenSlot.required,
    /** Gives a pass. */
    gate: gateSlot.required,
    /** Picks the account. */
    pick: pickSlot.required,
    /** A pass with no account, and a place for one command. */
    way: waySlot.required,
    secrets: secretsSlot.required,
    once: onceSlot.required,
    renew: renewSlot.required,
  },
  exports: { open, bare, check },
});
