import {
  capsule,
  operation,
  resource,
  tag,
  transport,
  type Operation,
  type Resource,
} from "@tinkered/core";
import { z } from "zod/mini";

import type { Live, Row } from "@/stores/slots";
import type { Mailbox } from "@/surfaces/mailbox";
import type { Changed } from "@/thread/change";
import { ALL, type Hint, hintShape } from "@/thread/hint";
import type { Said as Told } from "@/thread/said";
import type { Line, Thread } from "@/thread/shapes";

import {
  api,
  board,
  grows,
  issues,
  type LineView,
  PAGE,
  projects,
  type RowView,
  type Said,
  type ThreadView,
} from "./contract";

// The server's side of a page. It reads the stores when a page asks, and says what changed.

type Op<T, I> = Operation.Handle<T, I>;

type Sent = {
  thread: string;
  id: string;
  by: string;
  text?: string | undefined;
  how?: "next" | "now" | undefined;
  project?: string | undefined;
};

const sendSlot = tag<Op<Promise<Changed>, Sent>>({ label: "desk.send" });

const tellSlot = tag<Op<Promise<Changed>, { thread: string; said: Told }>>({ label: "desk.tell" });

const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({ label: "desk.state" });

const findSlot = tag<Op<Promise<readonly Row[]>, { project?: string | undefined }>>({
  label: "desk.find",
});

const readSlot = tag<
  Op<Promise<readonly Line[]>, { thread: string; after: number; most?: number | undefined }>
>({ label: "desk.read" });

const rowSlot = tag<Op<Row, { thread: Thread; now: number }>>({ label: "desk.row" });

const liveSlot = tag<Resource.Handle<Live>>({ label: "desk.live" });

/** A phone or computer that is signed in. */
type Viewer = { readonly id: string; readonly name: string };

/** The phone or computer with this cookie. None: nobody signed in there. */
const knownSlot = tag<Op<Promise<Viewer | undefined>, { cookie: string | null }>>({
  label: "desk.known",
});

const wantSlot = tag<Op<Promise<Said>, { phone: string; box: Mailbox }>>({ label: "desk.want" });

const names = tag<readonly string[]>({ label: "desk.projects" });
const withIssues = tag<boolean>({ label: "desk.issues" });

/** Who taps. */
const viewer = tag<Viewer>({ label: "desk.viewer" });

/** Each read and each call of a page goes through this. */
const signedIn = operation({
  label: "desk.signedIn",
  input: transport.hook.start,
  depends: { request: transport.request.required, known: knownSlot.required },
  run: async ({ request, known }, { input }) => {
    const who = await known.run({ input: { cookie: request.headers.get("cookie") } });
    return who === undefined ? input.refuse({ signIn: true }) : { tags: [viewer(who)] };
  },
});

const loadRows = operation({
  label: "desk.loadRows",
  input: z.object({ id: z.optional(z.string()) }),
  depends: { find: findSlot.required, state: stateSlot.required },
  run: async ({ find, state }, { input: { id } }): Promise<RowView[]> => {
    const all = await find.run({ input: {} });
    const mine = id === undefined ? all : all.filter((row) => row.id === id);
    return Promise.all(
      mine.map(async (row) => {
        if (row.state !== "needs you") return row;
        const thread = await state.run({ input: { thread: row.id } });
        return { ...row, ask: thread?.question?.ask };
      }),
    );
  },
});

const loadThreads = operation({
  label: "desk.loadThreads",
  input: z.object({ id: z.string() }),
  depends: { state: stateSlot.required, row: rowSlot.required },
  run: async ({ state, row }, { input: { id }, clock }): Promise<ThreadView[]> => {
    const thread = await state.run({ input: { thread: id } });
    if (!thread) return [];

    const now = clock.currentTimeMillis();
    const { rev, title, project, agent, waiting, question, last, turn } = thread;
    const { state: is } = row.run({ input: { thread, now } });
    const task = turn?.task.id;
    return [{ id, rev, title, project, agent, state: is, task, waiting, question, last }];
  },
});

const loadLines = operation({
  label: "desk.loadLines",
  input: z.object({ thread: z.string(), page: z.number(), n: z.optional(z.number()) }),
  depends: { read: readSlot.required },
  run: async ({ read }, { input: { thread, page, n } }): Promise<LineView[]> => {
    const at = n === undefined ? { after: page * PAGE, most: PAGE } : { after: n - 1, most: 1 };
    const lines = await read.run({ input: { thread, ...at } });
    return lines.map((line) => ({ ...line, thread, page }));
  },
});

const said = operation({
  label: "desk.said",
  input: z.custom<Changed>(),
  run: (_, { input }): Said =>
    input.kind === "no" ? { kind: "no", why: input.why } : { kind: "done" },
});

const send = operation({
  label: "desk.sendTask",
  input: api["thread.send"].input,
  depends: { send: sendSlot.required, viewer: viewer.required, said },
  run: async ({ send, viewer, said }, { input }) =>
    said.run({ input: await send.run({ input: { ...input, by: viewer.name } }) }),
});

const tell = operation({
  label: "desk.tellThread",
  input: api["thread.tell"].input,
  depends: { tell: tellSlot.required, viewer: viewer.required, said },
  run: async ({ tell, viewer, said }, { input: { thread, tap } }) => {
    const word = tap.kind === "answer" ? { ...tap, by: viewer.name } : tap;
    return said.run({ input: await tell.run({ input: { thread, said: word } }) });
  },
});

/** The phone that asks wants messages. */
const want = operation({
  label: "desk.wantMessages",
  input: api["phone.want"].input,
  depends: { want: wantSlot.required, viewer: viewer.required },
  run: ({ want, viewer }, { input }) => want.run({ input: { phone: viewer.id, box: input } }),
});

/** Says to the pages which parts are old. They read these parts again. */
const heard = operation({
  label: "desk.heard",
  input: hintShape,
  depends: { old: board.invalidate, grows: grows.controller },
  run: async ({ old, grows }, { input }: { input: Hint }) => {
    const { thread, kind } = input;
    switch (kind) {
      case "row":
        await old.run({ input: { rows: { id: thread } } });
        return;
      case "grow": {
        const { text = "" } = grows.of({ thread }).get() ?? {};
        grows.set({ thread, text: text + input.text });
        return;
      }
      case "step": {
        const { after, last } = input;
        // The words that grew are in these lines.
        if (last > after) grows.delete({ thread });
        const news = Array.from({ length: last - after }, (_, i) => after + 1 + i);
        await Promise.all([
          old.run({ input: { threads: { id: thread } } }),
          ...news.map((n) =>
            old.run({ input: { lines: { thread, page: Math.floor((n - 1) / PAGE), n } } }),
          ),
        ]);
      }
    }
  },
});

/** Hears about each thread, while the server runs. */
const ear = resource({
  label: "desk.ear",
  depends: { live: liveSlot.required, heard },
  factory: ({ live, heard }, { defer }) => {
    defer(
      live.hear(ALL, (word) => {
        void heard.settle({ input: hintShape.parse(JSON.parse(word)) });
      }),
    );
    return true;
  },
});

export const desk = capsule({
  label: "desk",
  config: {
    send: sendSlot.required,
    tell: tellSlot.required,
    state: stateSlot.required,
    find: findSlot.required,
    read: readSlot.required,
    row: rowSlot.required,
    live: liveSlot.required,
    known: knownSlot.required,
    want: wantSlot.required,
    projects: names.required,
    issues: withIssues.required,
  },
  exports: { signedIn, loadRows, loadThreads, loadLines, send, tell, want },
  hooks: {
    async start({ next, load, config }) {
      const words = { role: "worker", explain: "Says what changed to the pages" } as const;
      load(projects, words).set(config.projects);
      load(issues, words).set(config.issues);
      await load(ear, words);
      return next();
    },
  },
});
