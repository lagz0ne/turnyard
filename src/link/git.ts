import { type ChildProcess, spawn } from "node:child_process";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Project } from "@/host/projects";

// Git for the machines that joined. They get the code of a project from here, so they need no
// sign-in for the repository. Their saves and the commits of a push come here in the same way, and go
// on to each other machine. Git itself sends only what the other side does not have.

const home = tag<string>({ label: "link.git.home" });

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "link.git.project" });

type StoreOf = { project: string; repo?: string | undefined };

/** The store with the saves of a project. */
const storeSlot = tag<Operation.Handle<Promise<string>, StoreOf>>({ label: "link.git.store" });

/** The store with the code of a repository, as it is now. */
const newestSlot = tag<
  Operation.Handle<Promise<{ code: string }>, { project: string; repo: string }>
>({ label: "link.git.newest" });

/** Brings the store of a project and the saves of the other servers together. */
const talkSlot = tag<Operation.Handle<Promise<void>, { project: string; way: "fetch" | "push" }>>({
  label: "link.git.talk",
});

/** A machine only adds. The name of each thing ends with its own commit, so nothing that is there
 * can change, and nothing goes away. */
const HOOK = `#!/bin/sh
case "$1" in
  refs/saves/*/"$3" | refs/pushes/"$3") exit 0 ;;
esac
echo "Only a save or a push comes in here." >&2
exit 1
`;

const hooks = resource({
  label: "link.git.hooks",
  depends: { home: home.required },
  factory: async ({ home }, { random }) => {
    const dir = join(home, "link-hooks");
    await mkdir(dir, { recursive: true });

    const half = join(dir, `.${random.uuid()}`);
    await writeFile(half, HOOK);
    await chmod(half, 0o755);
    await rename(half, join(dir, "update"));
    return dir;
  },
});

const services = { "git-upload-pack": "upload-pack", "git-receive-pack": "receive-pack" } as const;

const bytesShape = z.instanceof(Uint8Array<ArrayBufferLike>);

const partShape = z.enum(["code", "saves"]);

const wantShape = z.object({
  service: z.enum(["git-upload-pack", "git-receive-pack"]),
  first: z.boolean(),
});

/** What this call of Git wants. None: it is no call of Git. */
const wantOf = operation({
  label: "link.git.wantOf",
  input: z.object({ request: z.instanceof(Request), rest: z.array(z.string()) }),
  run: (_, { input: { request, rest } }) => {
    const path = rest.join("/");
    const first = path === "info/refs";
    const service = first ? new URL(request.url).searchParams.get("service") : path;
    if (request.method !== (first ? "GET" : "POST")) return undefined;
    return wantShape.safeParse({ service, first }).data;
  },
});

/** The folder that a call reads or writes. None: there is no such thing here. */
const folderOf = operation({
  label: "link.git.folderOf",
  input: z.object({ project: z.string(), part: partShape, service: wantShape.shape.service }),
  depends: {
    project: projectSlot.required,
    store: storeSlot.required,
    newest: newestSlot.required,
    talk: talkSlot.optional,
  },
  run: async ({ newest, store, talk, ...deps }, { input: { project, part, service } }) => {
    const { repo } = deps.project.run({ input: { name: project } });
    if (part === "saves") {
      const reads = service === "git-upload-pack";
      if (reads && talk.present) await talk.value.run({ input: { project, way: "fetch" } });
      return store.run({ input: { project, repo } });
    }
    if (repo === undefined || service === "git-receive-pack") return undefined;
    return (await newest.run({ input: { project, repo } })).code;
  },
});

const startGit = operation({
  label: "link.git.startGit",
  input: z.object({
    service: wantShape.shape.service,
    folder: z.string(),
    more: z.array(z.string()),
    protocol: z.nullable(z.string()),
    until: z.instanceof(AbortSignal),
  }),
  depends: { hooks },
  run: async ({ hooks }, { input }): Promise<ChildProcess> => {
    const { service, folder, more, protocol, until } = input;
    const settings = [
      `core.hooksPath=${hooks}`,
      "receive.denyDeletes=true",
      "receive.denyNonFastForwards=true",
      `receive.maxInputSize=${4 * 1024 ** 3}`,
      "receive.autogc=false",
      "gc.auto=0",
    ].flatMap((setting) => ["-c", setting]);
    const args = [...settings, services[service], "--stateless-rpc", ...more, folder];
    const env = /^version=[0-2]$/.test(protocol ?? "") ? [`GIT_PROTOCOL=${protocol}`] : [];
    return spawn("env", [...env, "git", ...args], {
      stdio: ["pipe", "pipe", "ignore"],
      signal: until,
    }).on("error", () => undefined);
  },
});

/** Gives Git all that came with the call. An answer before the end of it would cut it off, and Git says
 * only some words before it has all. */
const feed = operation({
  label: "link.git.feed",
  input: z.object({ request: z.instanceof(Request), into: z.instanceof(Writable) }),
  run: async (_, { input: { request, into } }) => {
    if (!request.body) return void into.end();

    const body = Readable.from(request.body);
    const zipped = request.headers.get("content-encoding") === "gzip";
    // Git can say no before it read all. Then it closes its side.
    await pipeline(zipped ? body.pipe(createGunzip()) : body, into).catch(() => undefined);
  },
});

/** What Git says, as the answer of this call. */
const answerWith = operation({
  label: "link.git.answerWith",
  input: z.object({
    want: wantShape,
    from: z.instanceof(Readable),
    /** The machine hears the end only after this. */
    last: z.custom<() => Promise<void>>(),
  }),
  run: (_, { input: { want, from, last } }) => {
    const { service, first } = want;

    const title = `# service=${service}\n`;
    const head = `${(title.length + 4).toString(16).padStart(4, "0")}${title}0000`;

    const words = from.iterator();
    let opening = first;
    const kind = first ? "advertisement" : "result";
    const answer = new ReadableStream<Uint8Array>({
      pull: async (out) => {
        if (opening) {
          opening = false;
          return out.enqueue(Buffer.from(head));
        }

        const { done, value } = await words.next();
        if (!done) return out.enqueue(bytesShape.parse(value));
        await last();
        out.close();
      },
      cancel: () => void from.destroy(),
    });
    return new Response(answer, {
      headers: {
        "content-type": `application/x-${service}-${kind}`,
        "cache-control": "no-cache",
      },
    });
  },
});

/** One call of the Git on a machine that joined. */
const serve = operation({
  label: "link.git.serve",
  input: z.object({
    request: z.instanceof(Request),
    project: z.string(),
    /** `code` or `saves`, and the call of Git. */
    rest: z.array(z.string()),
  }),
  depends: { wantOf, folderOf, startGit, feed, answerWith, talk: talkSlot.optional },
  run: async (
    { feed, answerWith, ...deps },
    { input: { request, project, rest } },
  ): Promise<Response | undefined> => {
    const [name, ...call] = rest;
    const part = partShape.safeParse(name);
    const want = deps.wantOf.run({ input: { request, rest: call } });
    if (!part.success || !want) return undefined;

    const { service, first } = want;
    const folder = await deps.folderOf.run({ input: { project, part: part.data, service } });
    if (folder === undefined) return undefined;

    const { stdin, stdout } = await deps.startGit.run({
      input: {
        service,
        folder,
        more: first ? ["--advertise-refs"] : [],
        protocol: request.headers.get("git-protocol"),
        until: request.signal,
      },
    });
    if (!stdin || !stdout) return undefined;
    await feed.run({ input: { request, into: stdin } });
    // A save counts when each server can read it.
    const last = async () => {
      const wrote = service === "git-receive-pack" && !first;
      if (wrote && deps.talk.present) {
        await deps.talk.value.run({ input: { project, way: "push" } });
      }
    };
    return answerWith.run({ input: { want, from: stdout, last } });
  },
});

export const linkGit = capsule({
  label: "link.git",
  config: {
    home: home.required,
    project: projectSlot.required,
    store: storeSlot.required,
    newest: newestSlot.required,
    /** None: there is no other server. */
    talk: talkSlot.optional,
  },
  exports: { serve },
});
