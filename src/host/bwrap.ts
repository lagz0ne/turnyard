import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { once as ended } from "node:events";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { type Launch, GRACE, MOST, SHORT, type Work } from "./runner";
import { calls, CLONE3, machines } from "./syscalls";

// The command `bwrap`. It starts a program in the files of an image, with no service in between, so
// a start takes some milliseconds also when the disk is slow. Docker only makes the image. Its files
// are here once, and nobody writes there.

/** The program `bwrap`. None: it is not on this machine. */
const program = tag<string | null>({ label: "bwrap.program", default: null });

/** The folder with the files of the images. Servers can share it. */
const images = tag<string>({ label: "bwrap.images" });

/** Each run has its own /tmp in here. */
const temp = tag<string>({ label: "bwrap.temp" });

const env = tag<Readonly<Record<string, string | undefined>>>({ label: "bwrap.env" });

const dockerSlot = tag<Operation.Handle<Promise<string>, { args: string[] }>>({
  label: "bwrap.docker",
});

/** Containers of an earlier server that ran with Docker end first: no two programs write in one
 * folder. */
const sweepSlot = tag<Operation.Handle<Promise<void>, void>>({ label: "bwrap.sweep" });

const idSlot = tag<Operation.Handle<Promise<string>, { image: string }>>({ label: "bwrap.id" });

/** The files of an image that nobody used in this time go away. */
const OLD = 7 * 24 * 60 * 60_000;

const there = operation({
  label: "bwrap.there",
  depends: { program },
  run: ({ program }) => {
    if (program) return program;
    throw new Error("There is no bubblewrap here. Install the package `bubblewrap`.");
  },
});

/** Its version, when it can make a place on this machine. */
const version = operation({
  label: "bwrap.version",
  depends: { there },
  run: async ({ there }) => {
    const bwrap = there.run();
    const { stdout } = await promisify(execFile)(bwrap, ["--version"]);
    const said = stdout.replace("bubblewrap", "").trim();
    const [first = 0, second = 0] = said.split(".").map(Number);
    if (first === 0 && second < 11) throw new Error(`It needs 0.11 or newer. This is ${said}.`);

    // Only the folders of programs. With the whole disk, a container of Docker that ends at the same moment breaks it.
    const binds = ["/usr", "/bin", "/lib", "/lib64", "/nix"].flatMap((path) => {
      return ["--ro-bind-try", path, path];
    });
    const args = ["--unshare-all", "--unshare-user", "--disable-userns", ...binds];
    await promisify(execFile)(bwrap, [...args, "true"]).catch((error: unknown) => {
      const { data } = z.object({ stderr: z.string() }).safeParse(error);
      throw new Error(`Linux does not let it work here. ${data?.stderr ?? ""}`.trim());
    });
    return said;
  },
});

type Files = { readonly root: string; readonly env: Readonly<Record<string, string>> };

const envShape = z.array(z.string());

/** Takes the files out of an image. */
const unpack = operation({
  label: "bwrap.unpack",
  input: z.object({ image: z.string(), dir: z.string() }),
  depends: { docker: dockerSlot.required, env: env.required },
  run: async ({ docker, env }, { input: { image, dir }, random }) => {
    const half = `${dir}.${random.uuid()}`;
    const root = join(half, "root");
    await mkdir(root, { recursive: true });
    const said = await docker.run({
      input: { args: ["image", "inspect", "--format", "{{json .Config.Env}}", image] },
    });

    // It never starts. Docker gives the files of a container, not of an image.
    const box = await docker.run({ input: { args: ["create", "--network=none", image, "true"] } });
    try {
      const options = { env: { ...env } };
      const from = spawn("docker", ["export", box], {
        ...options,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const flags = ["--extract", "--no-same-owner", "--exclude=dev/*", "--directory", root];
      const to = spawn("tar", flags, { ...options, stdio: ["pipe", "ignore", "ignore"] });
      // `tar` can be done before the last end of the pipe is. So only the two programs say how it went.
      const pipe = pipeline(from.stdout, to.stdin).catch(() => undefined);
      const ends = await Promise.all([ended(from, "exit"), ended(to, "exit")]);
      await pipe;
      const well = ends.every(([code]) => code === 0);
      if (!well) throw new Error(`The files of the image "${image}" did not come out.`);

      await writeFile(join(half, "env"), JSON.stringify(envShape.parse(JSON.parse(said))));
      await rename(half, dir).catch((error: unknown) => {
        // Another server that shares this folder was faster.
        if (!existsSync(join(dir, "env"))) throw error;
      });
    } finally {
      await rm(half, { recursive: true, force: true });
      await docker.run({ input: { args: ["rm", "--force", box] } });
    }
  },
});

/** Removes the old ones. */
const tidy = operation({
  label: "bwrap.tidy",
  depends: { images: images.required },
  run: async ({ images }, { clock }) => {
    for (const name of await readdir(images)) {
      const dir = join(images, name);
      const at = await stat(dir).catch(() => undefined);
      if (at === undefined || clock.currentTimeMillis() - at.mtimeMs < OLD) continue;
      await rm(dir, { recursive: true, force: true });
    }
  },
});

/** What this server knows. */
type Known = {
  readonly files: Map<string, Files>;
  readonly making: Map<string, Promise<void>>;
  /** The first program in each place, as this machine numbers it. */
  readonly pids: Map<string, number>;
  swept?: Promise<void>;
  /** Ends a place at once: Linux ends all that runs in it with its first program. It works also when the
   * server is closed by now, and no operation runs any more. */
  readonly kill: (name: string, child: ChildProcessWithoutNullStreams) => void;
};

const known = resource({
  label: "bwrap.known",
  factory: (): Known => {
    const pids = new Map<string, number>();
    return {
      files: new Map(),
      making: new Map(),
      pids,
      kill: (name, child) => {
        try {
          process.kill(pids.get(name) ?? Number.NaN, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      },
    };
  },
});

/** The files of an image are here. A new image with an old name comes out again. */
const files = operation({
  label: "bwrap.files",
  input: z.object({ image: z.string() }),
  depends: { id: idSlot.required, images: images.required, known, unpack, tidy },
  run: async (deps, { input: { image }, clock }) => {
    const { making, files } = deps.known;
    const dir = join(deps.images, await deps.id.run({ input: { image } }));
    const read = () => readFile(join(dir, "env"), "utf8").catch(() => undefined);
    if ((await read()) === undefined) {
      const one =
        making.get(dir) ??
        deps.unpack
          .run({ input: { image, dir } })
          .then(() => deps.tidy.run())
          .finally(() => void making.delete(dir));
      making.set(dir, one);
      await one;
    }

    const now = new Date(clock.currentTimeMillis());
    await utimes(dir, now, now);
    const pairs = envShape
      .parse(JSON.parse((await read()) ?? "[]"))
      .map((pair): [string, string] => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      });
    files.set(image, { root: join(dir, "root"), env: Object.fromEntries(pairs) });
  },
});

/** Nothing of an earlier server runs, and the files of the image are here. */
const ready = operation({
  label: "bwrap.ready",
  input: z.object({ image: z.string() }),
  depends: { there, sweep: sweepSlot.required, temp: temp.required, known, files },
  run: async ({ there, sweep, temp, known, files }, { input }) => {
    there.run();
    await sweep.run();
    // All programs of an earlier server ended with it. Only its files can be here.
    known.swept ??= rm(temp, { recursive: true, force: true });
    await known.swept;
    await files.run({ input });
  },
});

/** How a run gets /work. Its own layer needs no rights on this machine. */
const workFlag = operation({
  label: "bwrap.workFlag",
  input: z.object({ work: z.optional(z.custom<Work>()), looks: z.boolean() }),
  run: (_, { input: { work, looks } }): string[] => {
    if (work === undefined) return ["--dir", "/work"];
    if (typeof work === "string") return [looks ? "--ro-bind" : "--bind", work, "/work"];

    const { base, files, work: own } = work;
    if (!looks) return ["--overlay-src", base, "--overlay", files, own, "/work"];
    return ["--overlay-src", base, "--overlay-src", files, "--ro-overlay", "/work"];
  },
});

const runIn = z.object({
  launch: z.custom<Omit<Launch, "work"> & { work?: Work | undefined }>(),
  /** It cannot write in /work. */
  looks: z.boolean(),
});

/** What each place gets: no network, no rights, and no file that is not in this list. */
const flags = operation({
  label: "bwrap.flags",
  input: z.object({ run: runIn, root: z.string(), tmp: z.string() }),
  depends: { workFlag },
  run: ({ workFlag }, { input: { run, root, tmp } }) => {
    const { uid, gid } = userInfo();
    const { mounts, work } = run.launch;
    return [
      ["--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL"],
      ["--uid", String(uid), "--gid", String(gid), "--hostname", "box"],
      // It ends with this server, also when nobody could say goodbye.
      ["--die-with-parent", "--new-session"],
      ["--overlay-src", root, "--tmp-overlay", "/", "--proc", "/proc", "--dev", "/dev"],
      // The settings of this machine. A server that runs as root could change them else.
      ["sys", "sysrq-trigger", "irq", "bus"].flatMap((name) => {
        const path = `/proc/${name}`;
        return ["--ro-bind-try", path, path];
      }),
      ["--bind", tmp, "/tmp", "--bind", tmp, "/var/tmp", "--tmpfs", "/run"],
      mounts.flatMap((mount) => {
        const [from = "", to = "", only] = mount.split(":");
        return [only ? "--ro-bind" : "--bind", from, to];
      }),
      workFlag.run({ input: { work, looks: run.looks } }),
      ["--remount-ro", "/", "--chdir", "/work"],
    ].flat();
  },
});

/** One program can not take all numbers of this machine. Two shells have two names for it. */
const LIMIT = `ulimit -u ${MOST} 2>/dev/null || ulimit -p ${MOST}
exec "$0" "$@"`;

/** The filter that Linux asks for each system call: a small program of its own kind (BPF). */
const filter = operation({
  label: "bwrap.filter",
  run: () => {
    const arm = process.arch === "arm64";
    const closed = Object.values(calls).map((numbers) => numbers[arm ? 1 : 0]);
    const answer = { yes: 0x7fff0000, no: 0x00050001, unknown: 0x00050026, kill: 0x80000000 };
    const [load, same, atLeast, ret] = [0x20, 0x15, 0x35, 0x06];
    const size = closed.length;

    // Each line: what to do, how many lines to jump when it is so and when not, and a number.
    const lines: (readonly [number, number, number, number])[] = [
      [load, 0, 0, 4],
      [same, 1, 0, machines[arm ? "arm64" : "x64"]],
      [ret, 0, 0, answer.kill],
      [load, 0, 0, 0],
      // The third kind of call of an x64 machine. Nobody uses it.
      [atLeast, size + 2, 0, 0x40000000],
      [same, size + 2, 0, CLONE3],
      ...closed.map((number, at) => [same, size - at, 0, number] as const),
      [ret, 0, 0, answer.yes],
      [ret, 0, 0, answer.no],
      [ret, 0, 0, answer.unknown],
    ];

    const bytes = new DataView(new ArrayBuffer(lines.length * 8));
    for (const [at, [code, yes, no, number]] of lines.entries()) {
      bytes.setUint16(at * 8, code, true);
      bytes.setUint8(at * 8 + 2, yes);
      bytes.setUint8(at * 8 + 3, no);
      bytes.setUint32(at * 8 + 4, number, true);
    }
    return new Uint8Array(bytes.buffer);
  },
});

const open = operation({
  label: "bwrap.open",
  input: runIn,
  depends: { there, known, temp: temp.required, flags, filter },
  run: (deps, { input }): ChildProcessWithoutNullStreams => {
    const { name, image, command, env } = input.launch;
    const files = deps.known.files.get(image);
    if (!files) throw new Error(`The image "${image}" is not ready.`);

    const tmp = join(deps.temp, name);
    mkdirSync(tmp, { recursive: true, mode: 0o700 });
    const all = deps.flags.run({ input: { run: input, root: files.root, tmp } });
    const given = ["--args", "3", "--seccomp", "4", "--json-status-fd", "5"];
    const child = spawn(deps.there.run(), [...given, "sh", "-c", LIMIT, ...command], {
      env: { HOME: "/tmp", ...files.env, ...env },
      stdio: ["pipe", "pipe", "pipe", "pipe", "pipe", "pipe"],
      // Ctrl+C is for the server. It ends its programs itself.
      detached: true,
    });

    const pipes: readonly unknown[] = child.stdio;
    // Not in the words of the command: the program would see the names of our folders.
    const words = [`${all.join("\0")}\0`, deps.filter.run()];
    for (const [at, text] of words.entries()) {
      const pipe = pipes[at + 3];
      if (!(pipe instanceof Writable)) continue;
      // When it did not start, its exit says why.
      pipe.on("error", () => undefined);
      pipe.end(text);
    }
    const status = pipes[5];
    let said = "";
    if (!(status instanceof Readable)) return child;
    status.on("data", (part: Buffer) => {
      said += part.toString();
      const pid = /"child-pid": (\d+)/.exec(said)?.[1];
      if (pid) deps.known.pids.set(name, Number(pid));
    });
    return child;
  },
});

const start = operation({
  label: "bwrap.start",
  input: z.object({ launch: z.custom<Launch>() }),
  depends: { open },
  run: ({ open }, { input: { launch } }) => open.run({ input: { launch, looks: false } }),
});

/** The signal is for the program, not for the place around it. */
const tell = operation({
  label: "bwrap.tell",
  input: z.object({ name: z.string(), child: z.custom<ChildProcessWithoutNullStreams>() }),
  depends: { known },
  run: ({ known }, { input: { name, child } }) => {
    try {
      const pid = known.pids.get(name);
      const inside = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8");
      process.kill(Number(inside.trim().split(" ")[0] || "none"), "SIGTERM");
    } catch {
      child.kill("SIGTERM");
    }
  },
});

const clean = operation({
  label: "bwrap.clean",
  input: z.object({ name: z.string() }),
  depends: { known, temp: temp.required },
  run: async ({ known, temp }, { input: { name } }) => {
    known.pids.delete(name);
    await rm(join(temp, name), { recursive: true, force: true });
  },
});

const end = operation({
  label: "bwrap.end",
  input: z.object({ name: z.string(), child: z.custom<ChildProcessWithoutNullStreams>() }),
  depends: { tell, known, clean },
  run: async ({ tell, known, clean }, { input }) => {
    const { name, child } = input;
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      tell.run({ input });
      const late = setTimeout(() => known.kill(name, child), GRACE);
      await gone;
      clearTimeout(late);
    }
    await clean.run({ input: { name } });
  },
});

/** What a script wrote, when it is over. */
const hear = operation({
  label: "bwrap.hear",
  input: z.object({
    child: z.custom<ChildProcessWithoutNullStreams>(),
    fault: z.string(),
    until: z.optional(z.instanceof(AbortSignal)),
  }),
  run: async (_, { input: { child, fault, until } }) => {
    const texts = { out: "", err: "" };
    child.stdin.end();
    child.stdout.setEncoding("utf8").on("data", (part: string) => void (texts.out += part));
    child.stderr.setEncoding("utf8").on("data", (part: string) => void (texts.err += part));

    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code === 0) return texts.out.trim();
    // We ended it, so this is no fault of it.
    until?.throwIfAborted();
    throw new Error(`${fault} ${texts.err.trim()}`.trim());
  },
});

/** Runs a short script in a place of its own, and answers what it writes. */
const once = operation({
  label: "bwrap.once",
  input: z.object({
    image: z.string(),
    mounts: z.array(z.string()),
    script: z.string(),
    args: z.array(z.string()),
    work: z.optional(z.custom<Work>()),
    /** It cannot write in /work. */
    looks: z.optional(z.boolean()),
    /** It gets this time, in place of two minutes. */
    limit: z.optional(z.number()),
    env: z.optional(z.record(z.string(), z.string())),
    fault: z.optional(z.string()),
    /** It ends at once when this is over. */
    until: z.optional(z.instanceof(AbortSignal)),
  }),
  depends: { ready, open, hear, known, clean },
  run: async (deps, { input, random }) => {
    const {
      image,
      mounts,
      script,
      args,
      work,
      looks = false,
      limit = SHORT,
      env = {},
      until,
    } = input;
    const { fault = "A step with the files failed." } = input;
    await deps.ready.run({ input: { image } });
    until?.throwIfAborted();

    const name = `turnyard-${random.uuid()}`;
    const command = ["sh", "-c", script, "sh", ...args];
    const launch = { name, image, mounts, work, env, command };
    const child = deps.open.run({ input: { launch, looks } });

    const stop = () => deps.known.kill(name, child);
    const late = setTimeout(stop, limit);
    until?.addEventListener("abort", stop, { once: true });

    try {
      return await deps.hear.run({ input: { child, fault, until } });
    } finally {
      clearTimeout(late);
      until?.removeEventListener("abort", stop);
      await deps.clean.run({ input: { name } });
    }
  },
});

export const bwrap = capsule({
  label: "bwrap",
  config: {
    program,
    images: images.required,
    temp: temp.required,
    env: env.required,
    /** The command `docker`, and the id of an image. */
    docker: dockerSlot.required,
    sweep: sweepSlot.required,
    id: idSlot.required,
  },
  exports: { version, files, ready, start, end, once },
});
