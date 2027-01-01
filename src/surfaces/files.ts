import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";

import type { Handler } from "@tinkered/bun";
import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { LARGEST } from "@/host/copies";
import type { Need } from "@/surfaces/programs";
import type { Copy, Thread } from "@/thread/shapes";

// The files that an agent names in its words: a picture in the page, or a file to open. They come from
// a save of its thread, so they stay as they were when it wrote about them. And the files that a
// person adds to a task come in here.

type Op<T, I> = Operation.Handle<T, I>;

const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({
  label: "files.state",
});

/** Who shows this cookie. None: nobody signed in there. */
const knownSlot = tag<Op<Promise<object | undefined>, { cookie: string | null }>>({
  label: "files.known",
});

const projectSlot = tag<Op<{ readonly repo?: string | undefined }, { name: string }>>({
  label: "files.project",
});

const storeSlot = tag<Op<Promise<string>, { project: string; repo?: string | undefined }>>({
  label: "files.store",
});

/** Brings the saves of the other servers in. */
const talkSlot = tag<Op<Promise<void>, { project: string; way: "fetch" | "push" }>>({
  label: "files.talk",
});

/** A program shows this header, and has the key. */
const trustedSlot = tag<Op<Promise<{ kind: "yes" | "no" }>, { header: string | null; need: Need }>>(
  { label: "files.trusted" },
);

/** Keeps a file that somebody adds to a task. */
const addSlot = tag<
  Op<Promise<Copy>, { project: string; name: string; body: Uint8Array<ArrayBuffer> }>
>({ label: "files.add" });

/** Only these show in the page. An SVG can have code in it, so it is text here. */
const PICTURES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};

const wantShape = z.object({
  /** None: the newest save. */
  commit: z.nullable(z.string().check(z.regex(/^[0-9a-f]{40,64}$/))),
  path: z.string().check(z.minLength(1)),
});

const fileShape = z.object({ store: z.string(), commit: z.string(), path: z.string() });

/** One file of a save. */
const readOne = operation({
  label: "files.readOne",
  input: fileShape,
  run: async (_, { input: { store, commit, path }, signal }) => {
    const args = ["-C", store, "cat-file", "blob", `${commit}:${path}`];
    const options = { signal, encoding: "buffer", maxBuffer: LARGEST } as const;
    return new Uint8Array((await promisify(execFile)("git", args, options)).stdout);
  },
});

/** One file as it was in a save. None: it is not in there, or too large. */
const find = operation({
  label: "files.find",
  input: z.object({ thread: z.custom<Thread>(), want: wantShape }),
  depends: {
    project: projectSlot.required,
    store: storeSlot.required,
    talk: talkSlot.required,
    readOne,
  },
  run: async ({ project, store, talk, readOne }, { input: { thread, want } }) => {
    const commit = want.commit ?? thread.saved;
    if (commit === undefined) return undefined;

    const { repo } = project.run({ input: { name: thread.project } });
    const input = {
      store: await store.run({ input: { project: thread.project, repo } }),
      commit,
      path: want.path,
    };
    const here = await readOne.settle({ input });
    if (here.status === "success") return here.value;

    // Another server can have this save.
    await talk.settle({ input: { project: thread.project, way: "fetch" } });
    const again = await readOne.settle({ input });
    return again.status === "success" ? again.value : undefined;
  },
});

/** How a browser gets it: a picture and a text show, and each other file is saved. */
const answerOf = operation({
  label: "files.answerOf",
  input: z.object({ path: z.string(), body: z.instanceof(Uint8Array<ArrayBuffer>) }),
  run: (_, { input: { path, body } }) => {
    const name = basename(path);
    const end = name.split(".").at(-1)?.toLowerCase() ?? "";
    const isText = !body.subarray(0, 8000).includes(0);

    const type = PICTURES[end] ?? (isText ? "text/plain; charset=utf-8" : undefined);
    const how = type ? "inline" : "attachment";
    return new Response(body, {
      headers: {
        "content-type": type ?? "application/octet-stream",
        "content-disposition": `${how}; filename*=UTF-8''${encodeURIComponent(name)}`,
        // Nothing in it may run with your sign-in.
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=3600",
      },
    });
  },
});

const addShape = z.object({
  name: z.string().check(z.minLength(1)),
  project: z.string().check(z.minLength(1)),
});

/** The project of the thread, or the one that a new thread gets. */
const projectFor = operation({
  label: "files.projectFor",
  input: z.object({ searchParams: z.instanceof(URLSearchParams) }),
  depends: { state: stateSlot.required },
  run: async ({ state }, { input: { searchParams } }) => {
    const thread = await state.run({ input: { thread: searchParams.get("thread") ?? "" } });
    return thread?.project ?? (searchParams.get("project") || "home");
  },
});

/** A file comes in, for a task that is sent after it. */
const take = operation({
  label: "files.takeIn",
  input: z.object({ request: z.instanceof(Request) }),
  depends: { projectFor, add: addSlot.required },
  run: async ({ projectFor, add }, { input: { request } }) => {
    const { searchParams } = new URL(request.url);
    const project = await projectFor.run({ input: { searchParams } });
    const want = addShape.safeParse({ name: searchParams.get("name"), project });
    if (!want.success) return Response.json({ why: "This file has no name." }, { status: 400 });

    const large = Number(request.headers.get("content-length")) > LARGEST;
    const body = large ? undefined : new Uint8Array(await request.arrayBuffer());
    if (!body || body.byteLength > LARGEST) {
      return Response.json({ why: "A file has at most 32 MB." }, { status: 413 });
    }
    return Response.json(await add.run({ input: { ...want.data, body } }));
  },
});

/** Somebody who signed in on the page, or a program whose key allows it. */
const mayUse = operation({
  label: "files.mayUse",
  input: z.object({ request: z.instanceof(Request) }),
  depends: { known: knownSlot.required, trusted: trustedSlot.required },
  run: async ({ known, trusted }, { input: { request } }) => {
    const header = request.headers.get("authorization");
    if (header !== null) {
      const need = request.method === "POST" ? "send" : "read";
      return (await trusted.run({ input: { header, need } })).kind === "yes";
    }
    return Boolean(await known.run({ input: { cookie: request.headers.get("cookie") } }));
  },
});

const show = operation({
  label: "files.show",
  input: z.object({ request: z.instanceof(Request) }),
  depends: { state: stateSlot.required, find, answerOf },
  run: async ({ state, find, answerOf }, { input: { request } }) => {
    const { searchParams } = new URL(request.url);
    const want = wantShape.safeParse({
      commit: searchParams.get("save"),
      path: searchParams.get("path"),
    });

    const id = searchParams.get("thread") ?? "";
    const thread = want.success ? await state.run({ input: { thread: id } }) : undefined;
    const body =
      want.success && thread ? await find.run({ input: { thread, want: want.data } }) : undefined;
    if (!want.success || !body) {
      return new Response("This file is not in the save of this thread.\n", { status: 404 });
    }
    return answerOf.run({ input: { path: want.data.path, body } });
  },
});

const serve = operation({
  label: "files.serve",
  input: z.object({ request: z.instanceof(Request) }),
  depends: { mayUse, show, take },
  run: async ({ mayUse, show, take }, { input: { request } }) => {
    if (!(await mayUse.run({ input: { request } }))) {
      return Response.json({ why: "Sign in first." }, { status: 401 });
    }
    return request.method === "POST"
      ? take.run({ input: { request } })
      : show.run({ input: { request } });
  },
});

export const files = capsule({
  label: "files",
  config: {
    known: knownSlot.required,
    trusted: trustedSlot.required,
    add: addSlot.required,
    state: stateSlot.required,
    project: projectSlot.required,
    store: storeSlot.required,
    talk: talkSlot.required,
  },
  hooks: {
    async start({ next }): Promise<Handler> {
      await next();
      return {
        maxBody: LARGEST,
        fetch: (request, scope) =>
          new URL(request.url).pathname === "/files"
            ? scope.run(serve, { input: { request } })
            : undefined,
      };
    },
  },
});
