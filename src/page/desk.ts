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

import type { Alarm } from "@/alarms/shape";
import type { Head, Make, Shown as OneRecord, Write } from "@/entities/shapes";
import { piecesOf, taskOf } from "@/parts";
import type { Paused } from "@/pauses";
import type { Following, Kept, Shown } from "@/presets";
import type { Instructed, Instructions } from "@/presets/instructions";
import type { Migrated, Planned } from "@/presets/migration";
import type { MemoryShown, Moves } from "@/presets/shapes";
import type { Kept as KeptScreens } from "@/screens";
import type { Shown as Screens } from "@/screens/shapes";
import type { Kept as KeptSecret } from "@/secrets";
import { guardSlot, type Listed } from "@/secrets/shapes";
import type { Live, Row } from "@/stores/slots";
import type { Mailbox } from "@/surfaces/mailbox";
import type { Changed } from "@/thread/change";
import { ALL, grownShape, type Hint, hintShape } from "@/thread/hint";
import type { Machines } from "@/thread/looks";
import { type Said as Told, tapShape } from "@/thread/said";
import type { Line, Thread } from "@/thread/shapes";
import { childrenOf, goesTo } from "@/thread/view";

import {
  alarms,
  api,
  board,
  grows,
  chats,
  issues,
  type LineView,
  makes,
  PAGE,
  paused,
  pickId,
  following,
  presets,
  type ProjectView,
  records,
  type RowView,
  type Said,
  screens,
  type Start,
  starts,
  type ThreadView,
  type YardView,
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
  check?: string | undefined;
};

const sendSlot = tag<Op<Promise<Changed>, Sent>>({ label: "desk.send" });

const tellSlot = tag<Op<Promise<Changed>, { thread: string; said: Told }>>({ label: "desk.tell" });

const removeSlot = tag<Op<Promise<Changed>, { thread: string; by: string }>>({
  label: "desk.remove",
});

const stateSlot = tag<Op<Promise<Thread | undefined>, { thread: string }>>({ label: "desk.state" });

const findSlot = tag<Op<Promise<readonly Row[]>, { id?: string | undefined }>>({
  label: "desk.find",
});

const readSlot = tag<
  Op<Promise<readonly Line[]>, { thread: string; after: number; most?: number | undefined }>
>({ label: "desk.read" });

const rowSlot = tag<Op<Row, { thread: Thread; now: number }>>({ label: "desk.row" });

const liveSlot = tag<Resource.Handle<Live>>({ label: "desk.live" });

const machinesSlot = tag<Op<Promise<Machines>, void>>({ label: "desk.machines" });
/** Each machine looks at itself now. */
const pressSlot = tag<Op<Promise<Machines>, void>>({ label: "desk.press" });

const pausesSlot = tag<Op<Promise<readonly Paused[]>, void>>({ label: "desk.pauses" });

const turnSlot = tag<
  Op<Promise<void>, { kind: Paused["kind"]; name: string; by: string; on: boolean }>
>({ label: "desk.turn" });

const secretsSlot = tag<Op<Promise<readonly Listed[]>, void>>({ label: "desk.secrets" });

const saveSecretSlot = tag<Op<Promise<KeptSecret>, { words: unknown; by: string }>>({
  label: "desk.saveSecret",
});

type OneSecret = Op<Promise<boolean>, { name: string; by: string }>;

const removeSecretSlot = tag<OneSecret>({ label: "desk.removeSecret" });
const closeSecretSlot = tag<OneSecret>({ label: "desk.closeSecret" });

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

const presetsSlot = tag<Op<Promise<readonly Shown[]>, void>>({ label: "desk.presets" });

const showPresetSlot = tag<
  Op<Promise<{ preset: string; version: number; text: string } | undefined>, { name: string }>
>({ label: "desk.showPreset" });

const savePresetSlot = tag<Op<Promise<Kept>, { text: string; by: string }>>({
  label: "desk.savePreset",
});

const selectPresetSlot = tag<Op<Promise<Kept>, { project: string; preset: string; by: string }>>({
  label: "desk.selectPreset",
});

const followingSlot = tag<Op<Promise<readonly Following[]>, void>>({ label: "desk.following" });

const plannedSlot = tag<
  Op<Promise<Planned>, { project: string; preset: string; moves?: Moves | undefined }>
>({ label: "desk.planned" });

const migrateSlot = tag<
  Op<
    Promise<Migrated>,
    { project: string; preset: string; from: string; by: string; moves?: Moves | undefined }
  >
>({ label: "desk.migrate" });

const memoriesSlot = tag<Op<Promise<readonly MemoryShown[]>, { project: string }>>({
  label: "desk.memories",
});

const dropMemorySlot = tag<Op<Promise<boolean>, { project: string; id: number; by: string }>>({
  label: "desk.dropMemory",
});

const instructionsSlot = tag<Op<Promise<Instructions | undefined>, { project: string }>>({
  label: "desk.instructions",
});

const instructSlot = tag<Op<Promise<Instructed>, { project: string; text: string; by: string }>>({
  label: "desk.instruct",
});

const screensSlot = tag<Op<Promise<Screens>, void>>({ label: "desk.screens" });

const screensFileSlot = tag<Op<Promise<{ version: number; by: string; text: string }>, void>>({
  label: "desk.screensFile",
});

const saveScreensSlot = tag<
  Op<Promise<KeptScreens>, { text: string; version: number; by: string }>
>({ label: "desk.saveScreens" });

type Back = Op<Promise<KeptScreens>, { version: number; by: string }>;

const undoScreensSlot = tag<Back>({ label: "desk.undoScreens" });
const resetScreensSlot = tag<Back>({ label: "desk.resetScreens" });

const alarmsSlot = tag<Op<Promise<readonly Alarm[]>, void>>({ label: "desk.alarms" });

const recordsSlot = tag<Op<Promise<readonly Head[]>, { project?: string | undefined }>>({
  label: "desk.records",
});

const makesSlot = tag<Op<Promise<readonly Make[]>, void>>({ label: "desk.makes" });

const showRecordSlot = tag<Op<Promise<OneRecord | undefined>, { project: string; key: string }>>({
  label: "desk.showRecord",
});

const changeRecordSlot = tag<
  Op<
    Promise<{ kind: "done"; key: string } | { kind: "no"; why: string }>,
    { project: string; by: string; write: Write }
  >
>({ label: "desk.changeRecord" });

const withIssues = tag<boolean>({ label: "desk.issues" });
const withChats = tag<boolean>({ label: "desk.chats" });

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

/** It runs from the moment that a page asks. So a server that closes in between still ends it well. */
const readSoon = operation({
  label: "desk.readSoon",
  input: z.object({ id: z.optional(z.string()), begin: z.custom<() => void>() }),
  depends: { readRows },
  run: async ({ readRows }, { input: { id, begin } }) => {
    await new Promise<void>((go) => setImmediate(go));
    begin();
    return readRows.run({ input: { id } });
  },
});

/** A change tells each page that shows the list, and all of them ask at the same moment. So one read
 * is for all. It starts after they asked, so none of them gets an old answer. It belongs to the
 * server: a page that goes away ends it for nobody. */
const reader = resource({
  label: "desk.reader",
  depends: { readSoon },
  factory: ({ readSoon }) => {
    const soon = new Map<string | undefined, Promise<RowView[]>>();
    return (id: string | undefined) => {
      const same = soon.get(id);
      if (same) return same;

      const mine = readSoon.run({ input: { id, begin: () => soon.delete(id) } });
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
      epoch: thread.role?.epoch ?? 0,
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

/** No, when there is a key in these words, and the person did not say "anyway". */
const keyIn = operation({
  label: "desk.keyIn",
  input: z.object({ text: z.string(), anyway: z.optional(z.boolean()) }),
  depends: { guard: guardSlot.required },
  run: async ({ guard }, { input: { text, anyway } }) => {
    if (anyway) return undefined;
    const why = await guard.run({ input: { text } });
    return why === undefined ? undefined : ({ kind: "no", why, isKey: true } as const);
  },
});

const send = operation({
  label: "desk.sendTask",
  input: api["thread.send"].input,
  depends: { send: sendSlot.required, viewer: viewer.required, said, keyIn },
  run: async ({ send, viewer, said, keyIn }, { input: { anyway, ...task } }): Promise<Said> => {
    const no = await keyIn.run({ input: { text: `${task.text}\n${task.check ?? ""}`, anyway } });
    if (no) return no;
    return said.run({ input: await send.run({ input: { ...task, by: viewer.name } }) });
  },
});

/** The words of a tap. Most have none. */
const wordsOf = operation({
  label: "desk.wordsOf",
  input: tapShape,
  run: (_, { input: tap }) => {
    if (tap.kind === "answer") return tap.value;
    return tap.kind === "edit" ? tap.text : "";
  },
});

const tell = operation({
  label: "desk.tellThread",
  input: api["thread.tell"].input,
  depends: { tell: tellSlot.required, viewer: viewer.required, said, keyIn, wordsOf },
  run: async (
    { tell, viewer, said, keyIn, wordsOf },
    { input: { thread, tap, anyway } },
  ): Promise<Said> => {
    const no = await keyIn.run({ input: { text: wordsOf.run({ input: tap }), anyway } });
    if (no) return no;

    const word = tap.kind === "answer" ? { ...tap, by: viewer.name } : tap;
    return said.run({ input: await tell.run({ input: { thread, said: word } }) });
  },
});

const remove = operation({
  label: "desk.removeThread",
  input: api["thread.remove"].input,
  depends: { remove: removeSlot.required, viewer: viewer.required, said },
  run: async ({ remove, viewer, said }, { input: { thread } }) =>
    said.run({ input: await remove.run({ input: { thread, by: viewer.name } }) }),
});

/** The part that somebody used. None: there is no such part in this line. */
const partIn = operation({
  label: "desk.partIn",
  input: z.object({ thread: z.string(), line: z.number(), at: z.number() }),
  depends: { read: readSlot.required, piecesOf },
  run: async ({ read, piecesOf }, { input: { thread, line, at } }) => {
    const [found] = await read.run({ input: { thread, after: line - 1, most: 1 } });
    if (found?.body.kind !== "text" && found?.body.kind !== "close") return undefined;

    return piecesOf
      .run({ input: { text: found.body.text } })
      .flatMap((piece) => (piece.kind === "choice" || piece.kind === "form" ? [piece] : []))
      .find((part) => part.at === at);
  },
});

/** What you said with a part is the next task. */
const pick = operation({
  label: "desk.pick",
  input: api["thread.pick"].input,
  depends: { send: sendSlot.required, viewer: viewer.required, said, partIn, taskOf, keyIn },
  run: async (
    { send, viewer, said, partIn, taskOf, keyIn },
    { input: { thread, line, at, values, anyway } },
  ): Promise<Said> => {
    const part = await partIn.run({ input: { thread, line, at } });
    if (!part) return { kind: "no", why: "This is not there any more." };

    const made = taskOf.run({ input: { part, values } });
    if (made.kind === "wrong") return { kind: "no", why: "Fill in each field." };

    const no = await keyIn.run({ input: { text: made.text, anyway } });
    if (no) return no;

    const id = pickId.parse({ line, at });
    const got = await send.run({ input: { thread, id, text: made.text, by: viewer.name } });
    if (got.kind === "same") return { kind: "no", why: "You used this already." };
    return said.run({ input: got });
  },
});

/** The phone that asks wants messages. */
const want = operation({
  label: "desk.wantMessages",
  input: api["phone.want"].input,
  depends: { want: wantSlot.required, viewer: viewer.required },
  run: ({ want, viewer }, { input }) => want.run({ input: { phone: viewer.id, box: input } }),
});

const seeSecrets = operation({
  label: "desk.seeSecrets",
  input: api["secret.list"].input,
  depends: { all: secretsSlot.required, projects: projects.required },
  run: async ({ all, projects }) => ({
    secrets: [...(await all.run())],
    projects: Object.keys(projects),
  }),
});

const saveSecret = operation({
  label: "desk.saveOneSecret",
  input: api["secret.save"].input,
  depends: { save: saveSecretSlot.required, viewer: viewer.required },
  run: async ({ save, viewer }, { input: words }): Promise<Said> => {
    const got = await save.run({ input: { words, by: viewer.name } });
    return got.kind === "no" ? { kind: "no", why: got.why.join("\n") } : { kind: "done" };
  },
});

const NO_SECRET: Said = { kind: "no", why: "This secret is not there any more." };

const removeSecret = operation({
  label: "desk.removeOneSecret",
  input: api["secret.remove"].input,
  depends: { remove: removeSecretSlot.required, viewer: viewer.required },
  run: async ({ remove, viewer }, { input: { name } }): Promise<Said> =>
    (await remove.run({ input: { name, by: viewer.name } })) ? { kind: "done" } : NO_SECRET,
});

const closeSecret = operation({
  label: "desk.closeOneSecret",
  input: api["secret.close"].input,
  depends: { close: closeSecretSlot.required, viewer: viewer.required },
  run: async ({ close, viewer }, { input: { name } }): Promise<Said> =>
    (await close.run({ input: { name, by: viewer.name } })) ? { kind: "done" } : NO_SECRET,
});

/** The text of one thread grew, or its agent does something else. */
const grew = operation({
  label: "desk.grew",
  input: grownShape,
  depends: { grows: grows.controller },
  run: ({ grows }, { input: { thread, text, whole, now = "" } }) => {
    const { text: had = "" } = grows.of({ thread }).get() ?? {};
    grows.set({ thread, text: whole ?? had + text, now });
  },
});

/** What you paused, for the top of each page. */
const seePauses = operation({
  label: "desk.seePauses",
  depends: { all: pausesSlot.required, paused: paused.controller },
  run: async ({ all, paused }) => {
    paused.set((await all.run()).map(({ name }) => name));
  },
});

/** A page shows so many records that are done. */
const DONE = 50;

/** The records, for each page. */
const seeRecords = operation({
  label: "desk.seeRecords",
  depends: { all: recordsSlot.required, records: records.controller },
  run: async ({ all, records }) => {
    const heads = await all.run({ input: {} });
    const done = heads.filter(({ isFinal }) => isFinal).slice(0, DONE);
    records.set(heads.filter((head) => !head.isFinal || done.includes(head)));
  },
});

const showRecord = operation({
  label: "desk.showOneRecord",
  input: api["record.show"].input,
  depends: { show: showRecordSlot.required },
  run: async ({ show }, { input }) => (await show.run({ input })) ?? null,
});

const writeRecord = operation({
  label: "desk.writeRecord",
  input: api["record.write"].input,
  depends: { change: changeRecordSlot.required, viewer: viewer.required, keyIn },
  run: async ({ change, viewer, keyIn }, { input: { project, write, anyway } }) => {
    const text = write.kind === "create" ? `${write.title}\n${write.text}` : write.text;
    const no = await keyIn.run({ input: { text, anyway } });
    return no ?? change.run({ input: { project, by: viewer.name, write } });
  },
});

/** How agents can work, what each project follows, and what you can create there, for each page. */
const seePresets = operation({
  label: "desk.seePresets",
  depends: {
    all: presetsSlot.required,
    projects: followingSlot.required,
    create: makesSlot.required,
    presets: presets.controller,
    following: following.controller,
    makes: makes.controller,
  },
  run: async ({ all, projects, create, presets, following, makes }) => {
    presets.set(await all.run());
    makes.set(await create.run());
    following.set(
      (await projects.run()).map(({ project, pin, start }) => ({
        project,
        starts: start !== undefined,
        preset: pin && `${pin.preset}@${pin.version}`,
        epoch: pin?.epoch ?? 0,
      })),
    );
  },
});

const showPreset = operation({
  label: "desk.showOnePreset",
  input: api["preset.show"].input,
  depends: { show: showPresetSlot.required },
  run: async ({ show }, { input }) => (await show.run({ input })) ?? null,
});

const savePreset = operation({
  label: "desk.saveOnePreset",
  input: api["preset.save"].input,
  depends: { save: savePresetSlot.required, viewer: viewer.required },
  run: async ({ save, viewer }, { input: { text } }): Promise<Said> => {
    const got = await save.run({ input: { text, by: viewer.name } });
    return got.kind === "no" ? { kind: "no", why: got.why.join("\n") } : { kind: "done" };
  },
});

const selectPreset = operation({
  label: "desk.selectOnePreset",
  input: api["preset.select"].input,
  depends: { select: selectPresetSlot.required, viewer: viewer.required },
  run: async ({ select, viewer }, { input: { project, preset } }): Promise<Said> => {
    const got = await select.run({ input: { project, preset, by: viewer.name } });
    return got.kind === "no" ? { kind: "no", why: got.why.join("\n") } : { kind: "done" };
  },
});

const planMigration = operation({
  label: "desk.planMigration",
  input: api["preset.plan"].input,
  depends: { planned: plannedSlot.required },
  run: async ({ planned }, { input }) => {
    const got = await planned.run({ input });
    return got.kind === "no" ? { kind: "no" as const, why: got.why.join("\n") } : got;
  },
});

const migrateProject = operation({
  label: "desk.migrateProject",
  input: api["preset.migrate"].input,
  depends: { migrate: migrateSlot.required, viewer: viewer.required },
  run: async ({ migrate, viewer }, { input }): Promise<Said> => {
    const got = await migrate.run({ input: { ...input, by: viewer.name } });
    return got.kind === "no" ? { kind: "no", why: got.why.join("\n") } : { kind: "done" };
  },
});

const showProject = operation({
  label: "desk.showProject",
  input: api["project.show"].input,
  depends: { memories: memoriesSlot.required, instructions: instructionsSlot.required },
  run: async ({ memories, instructions }, { input }): Promise<ProjectView> => {
    const had = (await instructions.run({ input })) ?? { version: 0, text: "" };
    return { ...input, ...had, memories: await memories.run({ input }) };
  },
});

const instructAgents = operation({
  label: "desk.instructAgents",
  input: api["project.instruct"].input,
  depends: { instruct: instructSlot.required, viewer: viewer.required },
  run: async ({ instruct, viewer }, { input }): Promise<Said> => {
    const got = await instruct.run({ input: { ...input, by: viewer.name } });
    return got.kind === "no" ? { kind: "no", why: got.why } : { kind: "done" };
  },
});

const forgetMemory = operation({
  label: "desk.forgetMemory",
  input: api["project.forget"].input,
  depends: { drop: dropMemorySlot.required, viewer: viewer.required },
  run: async ({ drop, viewer }, { input }): Promise<Said> => {
    const isGone = await drop.run({ input: { ...input, by: viewer.name } });
    return isGone ? { kind: "done" } : { kind: "no", why: `There is no memory ${input.id}.` };
  },
});

/** What each screen shows now, for each page. */
const seeScreens = operation({
  label: "desk.seeScreens",
  depends: { all: screensSlot.required, screens: screens.controller },
  run: async ({ all, screens }) => {
    screens.set(await all.run());
  },
});

const screensFile = operation({
  label: "desk.screensText",
  input: api["screens.file"].input,
  depends: { file: screensFileSlot.required },
  run: ({ file }) => file.run(),
});

const saveScreens = operation({
  label: "desk.saveAllScreens",
  input: api["screens.save"].input,
  depends: { save: saveScreensSlot.required, viewer: viewer.required },
  run: async ({ save, viewer }, { input }): Promise<Said> => {
    const got = await save.run({ input: { ...input, by: viewer.name } });
    return got.kind === "no" ? { kind: "no", why: got.why.join("\n") } : { kind: "done" };
  },
});

const turnScreensBack = operation({
  label: "desk.turnScreensBack",
  input: api["screens.back"].input,
  depends: {
    undo: undoScreensSlot.required,
    reset: resetScreensSlot.required,
    viewer: viewer.required,
  },
  run: async ({ undo, reset, viewer }, { input: { to, version } }): Promise<Said> => {
    const way = to === "last" ? undo : reset;
    const got = await way.run({ input: { version, by: viewer.name } });
    return got.kind === "no" ? { kind: "no", why: got.why.join("\n") } : { kind: "done" };
  },
});

/** The machines and the accounts, with what you paused. */
const seeYard = operation({
  label: "desk.seeYard",
  input: api["yard.see"].input,
  depends: {
    machines: machinesSlot.required,
    press: pressSlot.required,
    pauses: pausesSlot.required,
    projects: projects.required,
    viewer: viewer.required,
  },
  run: async ({ machines, press, pauses, projects }, { input: { look } }): Promise<YardView> => {
    const { hosts } = look ? await press.run() : await machines.run();
    const all = await pauses.run();
    const isPaused = (kind: Paused["kind"], name: string) =>
      all.some((one) => one.kind === kind && one.name === name);
    const accounts = new Set(Object.values(projects).flatMap(({ accounts }) => accounts));
    return {
      paused: isPaused("all", ""),
      hosts: hosts.map(({ name, off, old, paused, most, has, looked, facts = [] }) => ({
        name,
        off,
        old,
        paused,
        most,
        has,
        looked,
        facts: [...facts],
      })),
      accounts: [...accounts].map((name) => ({ name, paused: isPaused("account", name) })),
    };
  },
});

const turnPause = operation({
  label: "desk.turnPause",
  input: api["yard.turn"].input,
  depends: { turn: turnSlot.required, viewer: viewer.required, seeYard },
  run: async ({ turn, viewer, seeYard }, { input }) => {
    await turn.run({ input: { ...input, by: viewer.name } });
    return seeYard.run({ input: { look: false } });
  },
});

/** What is wrong with Turnyard now. */
const seeAlarms = operation({
  label: "desk.seeAlarms",
  depends: { all: alarmsSlot.required, alarms: alarms.controller },
  run: async ({ all, alarms }) => {
    alarms.set(await all.run());
  },
});

/** What each page shows as a whole, and not by its parts. */
const sights = {
  alarms: seeAlarms,
  pauses: seePauses,
  presets: seePresets,
  screens: seeScreens,
  records: seeRecords,
};

const seeOne = operation({
  label: "desk.seeOne",
  input: z.enum(["alarms", "pauses", "presets", "screens", "records"]),
  depends: sights,
  run: (see, { input }): Promise<void> => see[input].run(),
});

const seeAll = operation({
  label: "desk.seeAll",
  depends: sights,
  run: async (see) => {
    await Promise.all(Object.values(see).map((one) => one.run()));
  },
});

/** Says to the pages which parts are old. They read these parts again. */
const heard = operation({
  label: "desk.heard",
  input: hintShape,
  depends: {
    old: board.invalidate,
    grows: grows.controller,
    grew,
    seeOne,
  },
  run: async ({ old, grows, grew, seeOne }, { input }: { input: Hint }) => {
    switch (input.kind) {
      case "pauses":
      case "presets":
      case "screens":
      case "alarms":
      case "records":
        await seeOne.run({ input: input.kind });
        return;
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
  depends: { old: board.invalidate, lookAgain, seeAll },
  run: async ({ old, lookAgain, seeAll }) => {
    const parts = { rows: {}, threads: {}, lines: {} };
    await Promise.all([old.run({ input: parts }), lookAgain.run(), seeAll.run()]);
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
    remove: removeSlot.required,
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
    presets: presetsSlot.required,
    showPreset: showPresetSlot.required,
    savePreset: savePresetSlot.required,
    selectPreset: selectPresetSlot.required,
    following: followingSlot.required,
    planned: plannedSlot.required,
    migrate: migrateSlot.required,
    memories: memoriesSlot.required,
    dropMemory: dropMemorySlot.required,
    instructions: instructionsSlot.required,
    instruct: instructSlot.required,
    screens: screensSlot.required,
    screensFile: screensFileSlot.required,
    saveScreens: saveScreensSlot.required,
    undoScreens: undoScreensSlot.required,
    resetScreens: resetScreensSlot.required,
    guard: guardSlot.required,
    secrets: secretsSlot.required,
    saveSecret: saveSecretSlot.required,
    removeSecret: removeSecretSlot.required,
    closeSecret: closeSecretSlot.required,
    /** The records of the projects: a list, what you can create, one of them, and a change. */
    records: recordsSlot.required,
    makes: makesSlot.required,
    showRecord: showRecordSlot.required,
    changeRecord: changeRecordSlot.required,
    issues: withIssues.required,
    chats: withChats.required,
    alarms: alarmsSlot.required,
    machines: machinesSlot.required,
    press: pressSlot.required,
    pauses: pausesSlot.required,
    turn: turnSlot.required,
  },
  exports: {
    remove,
    signedIn,
    loadRows,
    loadThreads,
    loadLines,
    send,
    tell,
    pick,
    want,
    seeYard,
    turnPause,
    showPreset,
    savePreset,
    selectPreset,
    planMigration,
    migrateProject,
    showProject,
    instructAgents,
    forgetMemory,
    showRecord,
    writeRecord,
    screensFile,
    saveScreens,
    turnScreensBack,
    seeSecrets,
    saveSecret,
    removeSecret,
    closeSecret,
  },
  hooks: {
    async start({ next, load, run, config }) {
      const words = { role: "worker", explain: "Says what changed to the pages" } as const;
      await run(lookAgain, {}, words);
      await run(seeAll, {}, words);

      load(issues, words).set(config.issues);
      load(chats, words).set(config.chats);
      await load(ear, words);
      return next();
    },
  },
});
