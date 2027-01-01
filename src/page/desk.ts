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
import { ALL, grownShape, type Hint, hintShape } from "@/thread/hint";
import type { Said as Told } from "@/thread/said";
import type { Line, Thread } from "@/thread/shapes";
import { childrenOf, goesTo } from "@/thread/view";
import { inWay } from "@/ways";

import {
  api,
  board,
  grows,
  issues,
  type LineView,
  PAGE,
  type RowView,
  type Said,
  type Start,
  starts,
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
  agent?: string | undefined;
  way?: string | undefined;
  check?: string | undefined;
};

const sendSlot = tag<Op<Promise<Changed>, Sent>>({ label: "desk.send" });

const tellSlot = tag<Op<Promise<Changed>, { thread: string; said: Told }>>({ label: "desk.tell" });

const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({ label: "desk.state" });

const findSlot = tag<Op<Promise<readonly Row[]>, { id?: string | undefined }>>({
  label: "desk.find",
});

const readSlot = tag<
  Op<Promise<readonly Line[]>, { thread: string; after: number; most?: number | undefined }>
>({ label: "desk.read" });

const rowSlot = tag<Op<Row, { thread: Thread; now: number }>>({ label: "desk.row" });

const liveSlot = tag<Resource.Handle<Live>>({ label: "desk.live" });

/** A phone or computer that is signed in. */
type Viewer = { readonly id: string; readonly name: string };

/** What somebody shows: the cookie of a browser, or the key, as a terminal has it. */
type Papers = { cookie: string | null; key: string | null; by: string | null };

/** Who shows these. None: nobody signed in there. */
const knownSlot = tag<Op<Promise<Viewer | undefined>, Papers>>({
  label: "desk.known",
});

const wantSlot = tag<Op<Promise<Said>, { phone: string; box: Mailbox }>>({ label: "desk.want" });

const projects = tag<
  Readonly<Record<string, { readonly accounts: string[]; readonly machines: string[] }>>
>({
  label: "desk.projects",
});

/** The agent of a thread, when nobody names one. */
const usual = tag<string>({ label: "desk.usual" });

/** What you can start in a project now: the agents, each with the accounts that pay for it. */
const startsSlot = tag<
  Op<Promise<readonly { agent: string; accounts: string[] }[]>, { project: string }>
>({ label: "desk.starts" });

const withIssues = tag<boolean>({ label: "desk.issues" });

/** Who taps. */
const viewer = tag<Viewer>({ label: "desk.viewer" });

/** In each project: the usual agent, and the others that a machine has now. */
const startsOf = operation({
  label: "desk.startsOf",
  depends: { projects: projects.required, usual: usual.required, here: startsSlot.required },
  run: async ({ projects, usual, here }): Promise<Start[]> => {
    const all = await Promise.all(
      Object.entries(projects).map(async ([project, { machines }]) => {
        const found = await here.run({ input: { project } });
        // The script is for tests, so it is in the list only when you chose it.
        const fit = found.filter(({ agent }) => agent === usual || agent !== "script");
        const first = fit.find(({ agent }) => agent === usual);
        const rest = fit.filter((one) => one !== first);

        // A server that just started did not hear its machines yet.
        const head = first ?? (rest.length ? undefined : { agent: usual, accounts: [] });
        return [...(head ? [head] : []), ...rest].map((one) => ({ project, machines, ...one }));
      }),
    );
    return all.flat();
  },
});

/** Somebody can sign in to an account at any time. So each phone that comes looks again. */
const lookAgain = operation({
  label: "desk.lookAgain",
  depends: { startsOf, starts: starts.controller },
  run: async ({ startsOf, starts }) => {
    starts.set(await startsOf.run());
  },
});

/** Each read and each call of a page goes through this. */
const signedIn = operation({
  label: "desk.signedIn",
  input: transport.hook.start,
  depends: { request: transport.request.required, known: knownSlot.required, lookAgain },
  run: async ({ request, known, lookAgain }, { input }) => {
    const { headers } = request;
    const key = headers.get("authorization");
    const papers = { cookie: headers.get("cookie"), key, by: headers.get("turnyard-by") };

    const who = await known.run({ input: papers });
    if (who === undefined) return input.refuse({ signIn: true });
    await lookAgain.run();
    return { tags: [viewer(who)] };
  },
});

/** One read of the list, as the pages show it. */
const readRows = operation({
  label: "desk.readRows",
  input: z.object({ id: z.optional(z.string()) }),
  depends: { find: findSlot.required, state: stateSlot.required },
  run: async ({ find, state }, { input: { id } }): Promise<RowView[]> => {
    const all = await find.run({ input: { id } });
    return Promise.all(
      all.map(async (row) => {
        if (row.state !== "needs you") return row;
        const thread = await state.run({ input: { thread: row.id } });
        return { ...row, ask: thread?.question?.ask };
      }),
    );
  },
});

/** A change tells each page that shows the list, and all of them ask at the same moment. So one read
 * is for all. It starts after they asked, so none of them gets an old answer. It belongs to the
 * server: a page that goes away ends it for nobody. */
const reader = resource({
  label: "desk.reader",
  depends: { readRows },
  factory: ({ readRows }) => {
    const soon = new Map<string | undefined, Promise<RowView[]>>();
    return (id: string | undefined) => {
      const same = soon.get(id);
      if (same) return same;

      const mine = new Promise<void>((go) => setImmediate(go)).then(() => {
        soon.delete(id);
        return readRows.run({ input: { id } });
      });
      soon.set(id, mine);
      return mine;
    };
  },
});

const loadRows = operation({
  label: "desk.loadRows",
  input: z.object({ id: z.optional(z.string()) }),
  depends: { reader },
  run: ({ reader }, { input: { id } }): Promise<RowView[]> => reader(id),
});

const loadThreads = operation({
  label: "desk.loadThreads",
  input: z.object({ id: z.string() }),
  depends: { state: stateSlot.required, row: rowSlot.required, childrenOf, goesTo },
  run: async (
    { state, row, childrenOf, goesTo },
    { input: { id }, clock },
  ): Promise<ThreadView[]> => {
    const thread = await state.run({ input: { thread: id } });
    if (!thread) return [];

    const now = clock.currentTimeMillis();
    const { rev, title, project, agent, account, waiting, question, last, turn } = thread;
    const more = {
      state: row.run({ input: { thread, now } }).state,
      task: turn?.task.id,
      place: goesTo.run({ input: { thread } }),
      parent: thread.parent?.thread,
      children: childrenOf.run({ input: { thread } }).length,
    };
    return [{ id, rev, title, project, agent, account, waiting, question, last, ...more }];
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
  depends: { send: sendSlot.required, viewer: viewer.required, said, inWay },
  run: async ({ send, viewer, said, inWay }, { input: { way, ...task } }) => {
    const text = inWay.run({ input: { text: task.text, way } });
    return said.run({ input: await send.run({ input: { ...task, text, way, by: viewer.name } }) });
  },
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

/** The text of one thread grew, or its agent does something else. */
const grew = operation({
  label: "desk.grew",
  input: grownShape,
  depends: { grows: grows.controller },
  run: ({ grows }, { input: { thread, text, now = "" } }) => {
    const { text: had = "" } = grows.of({ thread }).get() ?? {};
    grows.set({ thread, text: had + text, now });
  },
});

/** Says to the pages which parts are old. They read these parts again. */
const heard = operation({
  label: "desk.heard",
  input: hintShape,
  depends: { old: board.invalidate, grows: grows.controller, grew },
  run: async ({ old, grows, grew }, { input }: { input: Hint }) => {
    switch (input.kind) {
      case "row":
        await old.run({ input: { rows: { id: input.thread } } });
        return;
      case "grows":
        for (const one of input.all) grew.run({ input: one });
        return;
      case "step": {
        const { thread, after, last } = input;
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

/** Some words got lost: each page reads again what it shows. */
const allOld = operation({
  label: "desk.allOld",
  depends: { old: board.invalidate, lookAgain },
  run: async ({ old, lookAgain }) => {
    await Promise.all([old.run({ input: { rows: {}, threads: {}, lines: {} } }), lookAgain.run()]);
  },
});

/** Hears about each thread, while the server runs. */
const ear = resource({
  label: "desk.ear",
  depends: { live: liveSlot.required, heard, allOld },
  factory: ({ live, heard, allOld }, { defer }) => {
    defer(
      live.hear(ALL, (word) => {
        if (!word) return void allOld.settle();
        // A newer server can say what this one does not know yet.
        const hint = hintShape.safeParse(JSON.parse(word));
        if (hint.success) void heard.settle({ input: hint.data });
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
    projects: projects.required,
    usual: usual.required,
    /** What the machines of a project can run. */
    starts: startsSlot.required,
    issues: withIssues.required,
  },
  exports: { signedIn, loadRows, loadThreads, loadLines, send, tell, want },
  hooks: {
    async start({ next, load, run, config }) {
      const words = { role: "worker", explain: "Says what changed to the pages" } as const;
      await run(lookAgain, {}, words);
      load(issues, words).set(config.issues);
      await load(ear, words);
      return next();
    },
  },
});
