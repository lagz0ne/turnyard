import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Thread } from "@/thread/shapes";

import { ENTRY, proxyEnv } from "./boxes";
import type { Base, Place } from "./folders";
import type { Pass } from "./gate";
import type { Project } from "./projects";
import type { Once } from "./runner";

// A base is the code of a repository with its packages, ready to work with. All threads on this
// machine read the same one, and each thread writes in its own layer. So a new thread starts at
// once, and ten of them do not need ten copies of the packages.

const home = tag<string>({ label: "bases.home" });

/** The folder with the door of the gate. */
const door = tag<string>({ label: "bases.door" });

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "bases.project" });

const onceSlot = tag<Once>({ label: "bases.once" });

const gitSlot = tag<Operation.Handle<Promise<string>, { args: string[] }>>({ label: "bases.git" });

const waySlot = tag<
  Operation.Handle<Promise<Omit<Pass, "kind" | "used" | "resets">>, { hosts: string[] }>
>({
  label: "bases.way",
});

const hasSlot = tag<Operation.Handle<Promise<boolean>, { thread: Thread }>>({ label: "bases.has" });

const newestSlot = tag<
  Operation.Handle<Promise<{ code: string; commit: string }>, { project: string; repo: string }>
>({ label: "bases.newest" });

const placeSlot = tag<
  Operation.Handle<
    Promise<Place>,
    { thread: Thread; repo?: string | undefined; image: string; base?: Base | undefined }
  >
>({ label: "bases.place" });

const bringSlot = tag<
  Operation.Handle<
    Promise<string | undefined>,
    {
      project: string;
      name: string;
      image: string;
      code: string;
      files: string;
      until?: AbortSignal | undefined;
    }
  >
>({ label: "bases.bring" });

const markSlot = tag<
  Operation.Handle<
    Promise<void>,
    {
      dir: string;
      project: string;
      name: string;
      image: string;
      commit: string;
      took: number;
      machines: string[];
    }
  >
>({ label: "bases.mark" });

/** The system and the processor: packages can be made for them. */
const kind = tag<string>({ label: "bases.kind" });

/** To install the packages of a project gets this time. */
const LONG = 15 * 60_000;

/** A base that no thread has, and that nobody asked for in this time, goes away. */
const OLD = 7 * 24 * 60 * 60_000;

/** What makes two bases different. `name`: a base with the same one on another host is as good. */
const dirOf = operation({
  label: "bases.dirOf",
  input: z.object({ project: z.custom<Project>(), code: z.string(), commit: z.string() }),
  depends: { home: home.required, git: gitSlot.required, kind: kind.required },
  run: async ({ home, git, kind }, { input: { project, code, commit } }) => {
    const { repo, image, hosts, base } = project;
    const files = await Promise.all(
      (base?.files ?? []).map((file) =>
        git.run({ input: { args: ["-C", code, "rev-parse", `${commit}:${file}`] } }).catch(() => {
          throw new Error(`The base needs "${file}", and the newest commit has no such file.`);
        }),
      ),
    );
    // Each host has another address for the repository.
    const [dir = "", name = ""] = [
      [repo, image, hosts, base, files],
      [kind, image, hosts, base, files],
    ].map((all) => createHash("sha256").update(JSON.stringify(all)).digest("hex").slice(0, 24));
    return { dir: join(home, "bases", dir), name };
  },
});

type Where = {
  readonly code: string;
  readonly commit: string;
  readonly dir: string;
  /** The name of the project, and the one of the base on all hosts. */
  readonly of: string;
  readonly name: string;
};

const makeIn = {
  project: z.custom<Project>(),
  where: z.custom<Where>(),
  until: z.optional(z.instanceof(AbortSignal)),
};

/** Makes a base from Git and the packages, in a folder that is not its place yet. */
const install = operation({
  label: "bases.install",
  input: z.object({ ...makeIn, half: z.string() }),
  depends: {
    door: door.required,
    git: gitSlot.required,
    way: waySlot.required,
    once: onceSlot.required,
    mark: markSlot.required,
    proxyEnv,
  },
  run: async (deps, { input: { project, where, until, half }, clock }) => {
    const { code, commit, of, name } = where;
    const { image, machines } = project;
    const since = clock.currentTimeMillis();
    const [files, state] = [join(half, "files"), join(half, "home")];
    await mkdir(state, { recursive: true });
    const { pass, end } = await deps.way.run({ input: { hosts: project.hosts } });

    try {
      await deps.git.run({ input: { args: ["clone", "--quiet", "--shared", code, files] } });
      await deps.once.run({
        input: {
          image,
          work: files,
          mounts: [`${state}:/home/agent`, `${deps.door}:/gate:ro`, `${code}:${code}:ro`],
          script: ENTRY,
          args: ["-c", project.base?.run ?? "true"],
          env: { HOME: "/home/agent", ...deps.proxyEnv.run({ input: { pass } }) },
          limit: LONG,
          fault: "The base of this project was not made.",
          until,
        },
      });
    } finally {
      end();
    }
    await rm(state, { recursive: true, force: true });
    const took = clock.currentTimeMillis() - since;
    await deps.mark.run({
      input: { dir: half, project: of, name, image, commit, took, machines },
    });
    return commit;
  },
});

/** Brings a base beside its place, and moves it there when it is good. Another host can have it. */
const make = operation({
  label: "bases.make",
  input: z.object(makeIn),
  depends: { bring: bringSlot.required, install },
  run: async ({ bring, install }, { input, random }) => {
    const { project, where, until } = input;
    const { code, dir, of, name } = where;
    const half = `${dir}.${random.uuid()}`;
    const files = join(half, "files");
    try {
      const { image } = project;
      const taken = await bring.run({
        input: { project: of, name, image, code, files, until },
      });
      const commit = taken ?? (await install.run({ input: { ...input, half } }));
      await writeFile(join(half, "commit"), commit);
      await rename(half, dir);
    } catch (error) {
      await rm(half, { recursive: true, force: true });
      throw error;
    }
  },
});

/** The bases that a thread reads. They stay. */
const used = operation({
  label: "bases.used",
  depends: { home: home.required },
  run: async ({ home }) => {
    const layers = join(home, "layers");
    const names = await readdir(layers).catch(() => []);
    const marks = await Promise.all(
      names.map((name) => readFile(join(layers, name, "mark"), "utf8").catch(() => "{}")),
    );
    const shape = z.object({ files: z.optional(z.string()) });
    return marks.map((mark) => basename(dirname(shape.parse(JSON.parse(mark)).files ?? "")));
  },
});

/** Removes the old ones. */
const tidy = operation({
  label: "bases.tidy",
  depends: { home: home.required, used },
  run: async ({ home, used }, { clock }) => {
    const all = join(home, "bases");
    const kept = await used.run();
    for (const name of await readdir(all)) {
      const { mtimeMs } = await stat(join(all, name));
      if (kept.includes(name) || clock.currentTimeMillis() - mtimeMs < OLD) continue;
      await rm(join(all, name), { recursive: true, force: true });
    }
  },
});

const making = resource({
  label: "bases.making",
  factory: () => new Map<string, Promise<void>>(),
});

/** The base for a new thread of this project. The first time, this takes as long as the packages. */
const baseFor = operation({
  label: "bases.baseFor",
  input: z.object({
    name: z.string(),
    repo: z.string(),
    project: z.custom<Project>(),
    until: z.optional(z.instanceof(AbortSignal)),
  }),
  depends: { newest: newestSlot.required, dirOf, making, make, tidy },
  run: async (deps, { input: { name, repo, project, until }, clock }): Promise<Base> => {
    const { code, commit } = await deps.newest.run({ input: { project: name, repo } });
    const { dir, name: same } = await deps.dirOf.run({ input: { project, code, commit } });
    const madeOf = () => readFile(join(dir, "commit"), "utf8").catch(() => undefined);

    if ((await madeOf()) === undefined) {
      // Two new threads wait for the same one.
      const where = { code, commit, dir, of: name, name: same };
      const one =
        deps.making.get(dir) ??
        deps.make
          .run({ input: { project, where, until } })
          .finally(() => void deps.making.delete(dir));
      deps.making.set(dir, one);
      await one;
      await deps.tidy.run();
    }

    const now = new Date(clock.currentTimeMillis());
    await utimes(dir, now, now);
    return { files: join(dir, "files"), made: (await madeOf()) ?? "", commit };
  },
});

/** The folder of a thread. A new one starts from the base of its project, when that has one. */
const open = operation({
  label: "bases.open",
  input: z.object({
    thread: z.custom<Thread>(),
    repo: z.optional(z.string()),
    image: z.string(),
    until: z.optional(z.instanceof(AbortSignal)),
  }),
  depends: {
    project: projectSlot.required,
    has: hasSlot.required,
    place: placeSlot.required,
    baseFor,
  },
  run: async (deps, { input: { thread, repo, image, until } }) => {
    const name = thread.project;
    const project = deps.project.run({ input: { name } });
    const plain = repo === undefined || project.base === undefined;
    if (plain || (await deps.has.run({ input: { thread } }))) {
      return deps.place.run({ input: { thread, repo, image } });
    }

    const base = await deps.baseFor.run({ input: { name, repo, project, until } });
    return deps.place.run({ input: { thread, repo, image, base } });
  },
});

export const bases = capsule({
  label: "bases",
  config: {
    home: home.required,
    door: door.required,
    project: projectSlot.required,
    /** Gives a pass for the addresses of the project. */
    way: waySlot.required,
    once: onceSlot.required,
    /** From the folders: their Git, their newest commit, and the place of a thread. */
    git: gitSlot.required,
    newest: newestSlot.required,
    has: hasSlot.required,
    place: placeSlot.required,
    /** From the packs: takes the base of another host, and gives ours to them. */
    bring: bringSlot.required,
    mark: markSlot.required,
    kind: kind.required,
  },
  exports: { open },
});
