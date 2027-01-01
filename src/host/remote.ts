import { type ChildProcess, spawn } from "node:child_process";
import { chmod, mkdir, rename, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Acted } from "@/thread/change";
import type { Call, Effect } from "@/thread/shapes";

import type { Project } from "./projects";
import type { Caller, Told } from "./wishes";

// The Git remote of each folder. It talks Git with the container, and keeps what comes in the store
// of the project. A branch goes to the real repository only after the thread allowed it: then the
// server pushes it, once, with the sign-in that Git has on this machine.

/** The name of this call in a thread. */
const PUSH = "git push";

const home = tag<string>({ label: "remote.home" });

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "remote.project" });

const gitSlot = tag<Operation.Handle<Promise<string>, { args: string[] }>>({ label: "remote.git" });

/** The Git store with the saves of a project. It can read the code too. */
const storeSlot = tag<
  Operation.Handle<Promise<string>, { project: string; repo?: string | undefined }>
>({
  label: "remote.store",
});

const wishSlot = tag<Operation.Handle<Promise<Told>, { thread: string; call: Call }>>({
  label: "remote.wish",
});

/** Brings the commits to who makes the push, when that is not this machine. */
const carrySlot = tag<Operation.Handle<Promise<void>, { project: string; commit: string }>>({
  label: "remote.carry",
});

/** Brings the commits in that another server kept. */
const talkSlot = tag<Operation.Handle<Promise<void>, { project: string; way: "fetch" | "push" }>>({
  label: "remote.talk",
});

/** Git runs this for each branch, after it has the commits and before it takes the new place. */
const HOOK = `#!/bin/sh
printf '%s %s %s\\n' "$1" "$2" "$3" >&3
IFS= read -r said <&4 || exit 1
printf '%s\\n' "\${said#* }" >&2
case "$said" in yes*) exit 0 ;; esac
exit 1
`;

const hooks = resource({
  label: "remote.hooks",
  depends: { home: home.required },
  factory: async ({ home }, { random }) => {
    const dir = join(home, "hooks");
    await mkdir(dir, { recursive: true });

    const half = join(dir, `.${random.uuid()}`);
    await writeFile(half, HOOK);
    await chmod(half, 0o755);
    await rename(half, join(dir, "update"));

    return dir;
  },
});

/** The last fetch of each store: two at once stand in each other's way. */
const fetches = resource({
  label: "remote.fetches",
  factory: () => new Map<string, Promise<unknown>>(),
});

/** The branches of the store are those of the repository now. */
const refresh = operation({
  label: "remote.refresh",
  input: z.object({ store: z.string(), repo: z.string() }),
  depends: { git: gitSlot.required, fetches },
  run: async ({ git, fetches }, { input: { store, repo } }) => {
    const all = ["+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"];
    const args = ["-C", store, "fetch", "--quiet", "--prune", "--no-tags", repo, ...all];

    const before = fetches.get(store) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(() => git.run({ input: { args } }));
    fetches.set(store, mine);

    await mine;
  },
});

/** What you read before you say yes. */
const noteOf = operation({
  label: "remote.noteOf",
  input: z.object({ store: z.string(), commit: z.string() }),
  depends: { git: gitSlot.required },
  run: async ({ git }, { input: { store, commit } }) => {
    const args = ["-C", store, "log", "--format=%s", "-n100", commit, "--not", "--branches"];
    const names = (await git.run({ input: { args } })).split("\n").filter(Boolean);
    const count = names.length === 1 ? "1 commit" : `${names.length} commits`;
    const more = names.length > 5 ? "; ..." : "";
    return names.length ? `${count}: ${names.slice(0, 5).join("; ")}${more}` : "No new commit";
  },
});

const dataShape = z.object({ project: z.string(), branch: z.string(), commit: z.string() });

/** Keeps the commits of a push. The container can end while you think. */
const keepCommit = operation({
  label: "remote.keepCommit",
  input: z.object({ store: z.string(), project: z.string(), commit: z.string() }),
  depends: { git: gitSlot.required, carry: carrySlot.optional },
  run: async ({ git, carry }, { input: { store, project, commit } }) => {
    const args = ["-C", store, "update-ref", `refs/pushes/${commit}`, commit];
    await git.run({ input: { args } });
    if (carry.present) await carry.value.run({ input: { project, commit } });
  },
});

/** One branch that the agent wants to push. None: its run is over. */
const wishFor = operation({
  label: "remote.wishFor",
  input: z.object({ line: z.string(), store: z.string(), thread: z.custom<Caller>() }),
  depends: { keepCommit, noteOf, wish: wishSlot.required },
  run: async ({ keepCommit, noteOf, wish }, { input: { line, store, thread } }) => {
    const [ref = "", , commit = ""] = line.split(" ");
    const [, branch] = /^refs\/heads\/(.+)$/.exec(ref) ?? [];
    if (branch === undefined) return "no Only a branch can go out from here.\n";

    await keepCommit.run({ input: { store, project: thread.project, commit } });
    const note = await noteOf.run({ input: { store, commit } });
    const data = JSON.stringify({ project: thread.project, branch, commit });
    const call = { name: PUSH, input: branch, note, data };
    const told = await wish.run({ input: { thread: thread.id, call } });
    if (!told) return undefined;

    const { end, text } = told;
    return `${end === "done" ? "yes" : "no"} ${(text || end).replaceAll(/\s+/g, " ")}\n`;
  },
});

/** Answers the hook, one branch after the other. With no answer, Git waits until its run ends. */
const answerHook = operation({
  label: "remote.answerHook",
  input: z.object({
    child: z.custom<ChildProcess>(),
    store: z.string(),
    thread: z.custom<Caller>(),
  }),
  depends: { wishFor },
  run: async ({ wishFor }, { input: { child, store, thread }, log }) => {
    const { 3: asks, 4: says } = child.stdio;
    if (!(asks instanceof Readable) || !(says instanceof Writable)) return;

    says.on("error", () => undefined);
    const lines = createInterface({ input: asks });
    // It does not see by itself that someone ended its stream.
    asks.once("close", () => lines.close());
    for await (const line of lines) {
      const got = await wishFor.settle({ input: { line, store, thread } });
      if (got.status !== "success") log.warn("remote: a push failed here", { thread: thread.id });
      const said = got.status === "success" ? got.value : "no It failed on the host.\n";
      if (said !== undefined) says.write(said);
    }
  },
});

const services = { "git-receive-pack": "receive-pack", "git-upload-pack": "upload-pack" };

type Service = keyof typeof services;

/** Starts Git for one call. It ends when the other side goes away. */
const startGit = operation({
  label: "remote.startGit",
  input: z.object({
    service: z.custom<Service>(),
    store: z.string(),
    more: z.array(z.string()),
    answer: z.custom<ServerResponse>(),
  }),
  depends: { hooks },
  run: async ({ hooks }, { input: { service, store, more, answer } }): Promise<ChildProcess> => {
    const settings = [
      `core.hooksPath=${hooks}`,
      "receive.denyDeletes=true",
      "receive.denyNonFastForwards=true",
      "receive.fsckObjects=true",
      `receive.maxInputSize=${4 * 1024 ** 3}`,
      "receive.autogc=false",
      "gc.auto=0",
      // A container sees branches. The saves of other threads come by `take`.
      "transfer.hideRefs=refs/saves",
      "transfer.hideRefs=refs/pushes",
      "transfer.hideRefs=refs/vault",
    ].flatMap((setting) => ["-c", setting]);
    const args = [...settings, services[service], "--stateless-rpc", ...more, store];
    const child = spawn("git", args, { stdio: ["pipe", "pipe", "ignore", "pipe", "pipe"] });
    answer.once("close", () => {
      child.kill();
      // The hook is a program of its own. It ends when nobody can answer it.
      for (const stream of child.stdio) stream?.destroy();
    });
    return child;
  },
});

const callIn = {
  ask: z.custom<IncomingMessage>(),
  answer: z.custom<ServerResponse>(),
  service: z.custom<Service>(),
  store: z.string(),
};

/** What is there: the branches, and how this side talks. */
const advertise = operation({
  label: "remote.advertise",
  input: z.object({ ...callIn, repo: z.string() }),
  depends: { refresh, startGit },
  run: async ({ refresh, startGit }, { input: { answer, service, store, repo } }) => {
    await refresh.run({ input: { store, repo } });
    const more = ["--advertise-refs"];
    const child = await startGit.run({ input: { service, store, more, answer } });

    const title = `# service=${service}\n`;
    answer.writeHead(200, {
      "content-type": `application/x-${service}-advertisement`,
      "cache-control": "no-cache",
    });
    answer.write(`${(title.length + 4).toString(16).padStart(4, "0")}${title}0000`);
    if (child.stdout) await pipeline(child.stdout, answer);
  },
});

/** The commits themselves, in or out. */
const exchange = operation({
  label: "remote.exchange",
  input: z.object({ ...callIn, thread: z.custom<Caller>() }),
  depends: { startGit, answerHook },
  run: async (deps, { input: { ask, answer, service, store, thread } }) => {
    const child = await deps.startGit.run({ input: { service, store, more: [], answer } });
    const { stdin, stdout } = child;
    if (!stdin || !stdout) return;

    answer.writeHead(200, {
      "content-type": `application/x-${service}-result`,
      "cache-control": "no-cache",
    });
    const body = ask.headers["content-encoding"] === "gzip" ? ask.pipe(createGunzip()) : ask;
    // Git can answer before it read all. Then it closes its side.
    const into = pipeline(body, stdin).catch(() => undefined);
    const hook = deps.answerHook.run({ input: { child, store, thread } });
    await Promise.all([into, hook, pipeline(stdout, answer)]);
  },
});

/** The service that a call wants. None: it is no call of Git. */
const serviceOf = operation({
  label: "remote.serviceOf",
  input: z.object({ ask: z.custom<IncomingMessage>() }),
  run: (_, { input: { ask } }) => {
    const { pathname, searchParams } = new URL(ask.url ?? "", "http://gate");
    const first = pathname === "/git/info/refs" && ask.method === "GET";
    const name = first ? searchParams.get("service") : pathname.slice("/git/".length);
    if (name !== "git-receive-pack" && name !== "git-upload-pack") return undefined;
    return first || ask.method === "POST" ? { service: name, first } : undefined;
  },
});

/** One call of the Git in a container. */
const serve = operation({
  label: "remote.serve",
  input: z.object({
    ask: z.custom<IncomingMessage>(),
    answer: z.custom<ServerResponse>(),
    thread: z.custom<Caller>(),
  }),
  depends: {
    project: projectSlot.required,
    store: storeSlot.required,
    serviceOf,
    advertise,
    exchange,
  },
  run: async (deps, { input: { ask, answer, thread } }) => {
    const { repo } = deps.project.run({ input: { name: thread.project } });
    const wants = deps.serviceOf.run({ input: { ask } });
    if (!wants || repo === undefined) {
      answer.writeHead(404, { "content-type": "text/plain" }).end("There is no such repository.");
      return;
    }

    const store = await deps.store.run({ input: { project: thread.project, repo } });
    const { service, first } = wants;
    if (first) await deps.advertise.run({ input: { ask, answer, service, store, repo } });
    else await deps.exchange.run({ input: { ask, answer, service, store, thread } });
  },
});

/** Where a branch of the repository is now. */
const headOf = operation({
  label: "remote.headOf",
  input: z.object({ repo: z.string(), branch: z.string() }),
  depends: { git: gitSlot.required },
  run: async ({ git }, { input: { repo, branch } }) => {
    const out = await git.run({ input: { args: ["ls-remote", repo, `refs/heads/${branch}`] } });
    return out.split(/\s/)[0];
  },
});

const sayFault = operation({
  label: "remote.sayFault",
  input: z.object({ fault: z.unknown() }),
  run: (_, { input: { fault } }): Acted => ({
    end: "failed",
    text: fault instanceof Error ? fault.message : "Git failed.",
  }),
});

/** Pushes one branch to the real repository. A throw: nobody knows if it is there. */
const pushOut = operation({
  label: "remote.pushOut",
  input: z.object({ repo: z.string(), store: z.string(), branch: z.string(), commit: z.string() }),
  depends: { git: gitSlot.required, headOf, sayFault },
  run: async (deps, { input: { repo, store, branch, commit } }): Promise<Acted> => {
    const { git, headOf, sayFault } = deps;
    const text = `"${branch}" is at ${commit.slice(0, 8)} in the repository.`;
    const before = await headOf.settle({ input: { repo, branch } });
    // Nothing went out yet.
    if (before.status === "failed") return sayFault.run({ input: { fault: before.error } });

    const args = ["-C", store, "push", "--quiet", repo, `${commit}:refs/heads/${branch}`];
    const sent = await git.settle({ input: { args } });
    if (sent.status === "success") return { end: "done", text };

    // It can be there, also when the answer got lost.
    if ((await headOf.run({ input: { repo, branch } })) === commit) return { end: "done", text };
    return sayFault.run({ input: { fault: sent.status === "failed" ? sent.error : undefined } });
  },
});

/** Makes the call, when it is a push of ours. */
const act = operation({
  label: "remote.act",
  input: z.custom<Effect>(),
  depends: {
    project: projectSlot.required,
    store: storeSlot.required,
    talk: talkSlot.optional,
    pushOut,
  },
  run: async (deps, { input: { name, data = "" } }): Promise<Acted | undefined> => {
    if (name !== PUSH) return undefined;

    const { project, branch, commit } = dataShape.parse(JSON.parse(data));
    const { repo } = deps.project.run({ input: { name: project } });
    if (repo === undefined) return { end: "failed", text: "Its project has no repository." };

    const store = await deps.store.run({ input: { project, repo } });
    if (deps.talk.present) await deps.talk.value.run({ input: { project, way: "fetch" } });
    return deps.pushOut.run({ input: { repo, store, branch, commit } });
  },
});

export const remote = capsule({
  label: "remote",
  config: {
    home: home.required,
    project: projectSlot.required,
    /** Git, as you use it on this machine. */
    git: gitSlot.required,
    store: storeSlot.required,
    /** Asks the run of a thread, and waits for what comes of it. */
    wish: wishSlot.required,
    carry: carrySlot.optional,
    talk: talkSlot.optional,
  },
  exports: { serve, act },
});
