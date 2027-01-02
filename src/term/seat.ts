import { capsule, data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import {
  api,
  board,
  type Following,
  type PresetView,
  type Said,
  type Start,
  type ThreadView,
} from "@/page/contract";
import { blocks, hand, pages } from "@/page/hand";
import { endedBy } from "@/page/rack";
import { told } from "@/page/told";
import { flat } from "@/parts";
import type { Plan } from "@/presets/shapes";
import { lineText } from "@/surfaces/line-text";
import { type Tap, tapShape } from "@/thread/said";
import type { Body } from "@/thread/shapes";

// Where you are in the terminal app, and what you can do there. What you wrote and what you saw is in
// `hand`, as on the page. The views read this and call it. They keep nothing.

/** The thread that you look at. "" is a new one, and null is the list. */
const at = data<string | null>({ label: "seat.at", initial: null });

/** The line of the list with the mark. */
const pick = data<string | null>({ label: "seat.pick", initial: null });

/** The list of what you can do is open. */
const menu = data<boolean>({ label: "seat.menu", initial: false });

/** You answer in your own words, and not with a choice. */
const own = data<boolean>({ label: "seat.own", initial: false });

/** The project that you want to move to another preset, and the plan for it. */
const moving = data<{ readonly project: string; readonly plan?: Plan } | null>({
  label: "seat.moving",
  initial: null,
});

/** How a new thread starts. */
const start = data<Start | null>({ label: "seat.start", initial: null });

/** Why the last thing did not happen. */
const why = data<string>({ label: "seat.why", initial: "" });

/** One more for each time that other words belong in the box. */
const round = data<number>({ label: "seat.round", initial: 0 });

/** What the words in the box are for. */
export type Target = {
  /** The name of the words in `hand`. */
  readonly for: string;
  readonly kind: "send" | "answer" | "edit";
  readonly label: string;
  /** The question, or the task. */
  readonly id: string;
};

/** You take a project, then a preset, and then you say yes to the plan. */
type Step = {
  readonly project: string;
  readonly preset?: string;
  readonly from?: string;
};

type Act =
  | { readonly kind: "tap"; readonly tap: Tap }
  | { readonly kind: "open"; readonly thread: string }
  | { readonly kind: "edit"; readonly task: string; readonly text: string }
  | { readonly kind: "how"; readonly how: "next" | "now" }
  | { readonly kind: "start"; readonly start: Start }
  | { readonly kind: "follow"; readonly project: string; readonly preset: string }
  | { readonly kind: "migrate"; readonly step: Step }
  | { readonly kind: "earlier" };

type Asked = NonNullable<ThreadView["question"]>;

/** One thing that you can do, and what it means. */
export type Choice = { readonly name: string; readonly note: string; readonly act: Act };

const NO_ANSWER = "No answer from the server. Try again: it counts once.";

/** Goes to a thread, to a new one, or to the list. You saw the one that you leave. */
const open = operation({
  label: "seat.open",
  input: z.object({ thread: z.nullable(z.string()) }),
  depends: {
    at: at.controller,
    menu: menu.controller,
    own: own.controller,
    why: why.controller,
    look: hand.look,
    edit: hand.edit,
    arrive: told.arrive,
  },
  run: async ({ at, menu, own, why, look, edit, arrive }, { input: { thread } }) => {
    const left = at.get();
    if (left) look.run({ input: { thread: left } });
    if (thread) look.run({ input: { thread } });

    at.set(thread);
    menu.set(false);
    own.set(false);
    why.set("");
    edit.run({ input: { task: null } });

    // With no link, the server hears it at the next key.
    await arrive.settle({ input: { thread: thread || undefined } });
  },
});

const WARNED = " Press Enter again to send it anyway.";

/** The words that the server did not take, because there is a key in them. */
const warned = data<string>({ label: "seat.warned", initial: "" });

/** What the server said, for the line over the box. */
const hear = operation({
  label: "seat.hear",
  input: z.object({ text: z.string(), got: z.custom<Said>() }),
  depends: { why: why.controller, warned: warned.controller },
  run: ({ why, warned }, { input: { text, got } }) => {
    const isKey = got.kind === "no" && got.isKey === true;
    warned.set(isKey ? text : "");
    why.set(got.kind === "no" ? got.why + (isKey ? WARNED : "") : "");
  },
});

/** Says something to the thread. True: the server did it. */
const say = operation({
  label: "seat.say",
  input: z.object({ thread: z.string(), tap: tapShape }),
  depends: { tell: api["thread.tell"], why: why.controller, hear, warned },
  run: async ({ tell, why, hear, warned }, { input }) => {
    const { tap } = input;
    const said = tap.kind === "answer" ? tap.value : "";
    const text = tap.kind === "edit" ? tap.text : said;
    const anyway = text !== "" && text === warned;

    const got = await tell.settle({ input: { ...input, anyway } });
    if (got.status !== "success") why.set(NO_ANSWER);
    else hear.run({ input: { text, got: got.value } });
    return got.status === "success" && got.value.kind === "done";
  },
});

/** What you picked for a new thread. */
const freshOf = operation({
  label: "seat.freshOf",
  depends: { start, starts: board.starts },
  run: ({ start, starts }) => {
    const { project, agent } = start ?? { project: starts.get()[0]?.project, agent: undefined };
    return project === undefined ? undefined : { project, agent };
  },
});

/** The same in words. `ready`: its project has a preset. */
export const fresh = resource({
  label: "seat.fresh",
  config: {},
  depends: () => ({ start, starts: board.starts, following: board.following }),
  factory: ({ start, starts, following }) => {
    const { project, agent } = start ?? { project: starts.get()[0]?.project, agent: "" };
    const preset = following.get().find((one) => one.project === project)?.preset;
    const words = [project, agent, preset ?? "no preset yet"].filter(Boolean).join(" · ");
    return { words, ready: preset !== undefined };
  },
});

/** Sends a task. A new thread opens when the server has it. */
const send = operation({
  label: "seat.sendTask",
  input: z.object({ for: z.string() }),
  depends: {
    send: hand.send,
    drafts: hand.drafts,
    warned,
    hear,
    freshOf,
    why: why.controller,
    round: round.controller,
    open,
  },
  run: async (deps, { input }) => {
    const { send, freshOf, why, round, open, drafts, warned, hear } = deps;
    const start = input.for === "" ? freshOf.run() : undefined;
    const { text } = drafts.get().find((one) => one.for === input.for) ?? { text: "" };

    const sent = { for: input.for, start, anyway: text !== "" && text === warned };
    const got = await send.settle({ input: sent });
    if (got.status !== "success") return why.set(NO_ANSWER);
    hear.run({ input: { text, got: got.value } });
    if (got.value.kind === "no") return;

    round.update((n) => n + 1);
    if (input.for === "" && got.value.thread) {
      await open.run({ input: { thread: got.value.thread } });
    }
  },
});

/** Gives an answer, or other words for a task that waits. */
const reply = operation({
  label: "seat.reply",
  input: z.object({ thread: z.string(), to: z.custom<Target>() }),
  depends: {
    drafts: hand.drafts,
    say,
    clear: hand.clear,
    edit: hand.edit,
    own: own.controller,
    round: round.controller,
  },
  run: async ({ drafts, say, clear, edit, own, round }, { input: { thread, to } }) => {
    const text = drafts
      .get()
      .find((one) => one.for === to.for)
      ?.text.trim();
    if (!text) return;

    const tap: Tap =
      to.kind === "edit"
        ? { kind: "edit", task: to.id, text }
        : { kind: "answer", question: to.id, value: text };
    if (!(await say.run({ input: { thread, tap } }))) return;

    clear.run({ input: { for: to.for } });
    edit.run({ input: { task: null } });
    own.set(false);
    round.update((n) => n + 1);
  },
});

/** You are ready with the words in the box. */
const submit = operation({
  label: "seat.submit",
  input: z.object({ thread: z.string(), to: z.custom<Target>() }),
  depends: { send, reply },
  run: ({ send, reply }, { input }) =>
    input.to.kind === "send" ? send.run({ input: { for: input.thread } }) : reply.run({ input }),
});

/** A project follows this preset from now on. */
const follow = operation({
  label: "seat.follow",
  input: z.object({ project: z.string(), preset: z.string() }),
  depends: { select: api["preset.select"], why: why.controller },
  run: async ({ select, why }, { input }) => {
    const got = await select.settle({ input });
    if (got.status !== "success") why.set(NO_ANSWER);
    else why.set(got.value.kind === "no" ? got.value.why : "");
  },
});

/** One step of the move of a project. The menu stays open for the next one. */
const migrate = operation({
  label: "seat.migrate",
  input: z.custom<Step>(),
  depends: {
    moving: moving.controller,
    menu: menu.controller,
    why: why.controller,
    plan: api["preset.plan"],
    call: api["preset.migrate"],
  },
  run: async ({ moving, menu, why, plan, call }, { input: { project, preset, from } }) => {
    why.set("");
    if (preset === undefined) {
      moving.set({ project });
      return menu.set(true);
    }

    const got =
      from === undefined
        ? await plan.settle({ input: { project, preset } })
        : await call.settle({ input: { project, preset, from } });
    if (got.status !== "success") return why.set(NO_ANSWER);
    if (got.value.kind === "no") return why.set(got.value.why);
    if (got.value.kind === "done") return moving.set(null);
    moving.set({ project, plan: got.value.plan });
    menu.set(true);
  },
});

const act = operation({
  label: "seat.act",
  input: z.object({ thread: z.string(), act: z.custom<Act>() }),
  depends: {
    menu: menu.controller,
    start: start.controller,
    round: round.controller,
    say,
    follow,
    migrate,
    open,
    change: hand.change,
    edit: hand.edit,
    earlier: hand.earlier,
  },
  run: async (deps, { input: { thread, act } }) => {
    deps.menu.set(false);
    switch (act.kind) {
      case "tap":
        await deps.say.run({ input: { thread, tap: act.tap } });
        return;
      case "open":
        await deps.open.run({ input: { thread: act.thread } });
        return;
      case "edit":
        deps.change.run({ input: { for: `edit ${act.task}`, text: act.text } });
        deps.edit.run({ input: { task: act.task } });
        deps.round.update((n) => n + 1);
        return;
      case "how":
        deps.change.run({ input: { for: thread, how: act.how } });
        return;
      case "start":
        deps.start.set(act.start);
        return;
      case "follow":
        await deps.follow.run({ input: { project: act.project, preset: act.preset } });
        return;
      case "migrate":
        await deps.migrate.run({ input: act.step });
        return;
      case "earlier":
        deps.earlier.run({ input: { thread } });
    }
  },
});

/** One step back: from the menu, from your own words, from a change, then to the list. */
const back = operation({
  label: "seat.back",
  depends: {
    menu: menu.controller,
    own: own.controller,
    editing: hand.editing,
    edit: hand.edit,
    round: round.controller,
    open,
  },
  run: async ({ menu, own, editing, edit, round, open }) => {
    if (menu.get()) return menu.set(false);
    if (own.get()) return own.set(false);
    if (editing.get() === null) return open.run({ input: { thread: null } });

    edit.run({ input: { task: null } });
    round.update((n) => n + 1);
  },
});

const toggle = operation({
  label: "seat.toggle",
  depends: { menu: menu.controller, moving: moving.controller },
  run: ({ menu, moving }) => {
    moving.set(null);
    menu.update((open) => !open);
  },
});

const mark = operation({
  label: "seat.mark",
  input: z.object({ thread: z.nullable(z.string()) }),
  depends: { pick: pick.controller },
  run: ({ pick }, { input: { thread } }) => pick.set(thread),
});

const speak = operation({
  label: "seat.speak",
  depends: { own: own.controller, round: round.controller },
  run: ({ own, round }) => {
    own.set(true);
    round.update((n) => n + 1);
  },
});

/** The next step of a move: which preset, or your yes to the plan. */
const stepsOf = operation({
  label: "seat.stepsOf",
  input: z.object({
    moving: z.object({ project: z.string(), plan: z.optional(z.custom<Plan>()) }),
    presets: z.custom<readonly PresetView[]>(),
    following: z.custom<readonly Following[]>(),
  }),
  run: (_, { input: { moving, presets, following } }): Choice[] => {
    const { project, plan } = moving;
    if (!plan) {
      const now = following.find((one) => one.project === project)?.preset;
      return presets
        .map(({ name, version }) => `${name}@${version}`)
        .filter((preset) => preset !== now)
        .map((preset) => ({
          name: `${project} to ${preset}`,
          note: "See the plan",
          act: { kind: "migrate", step: { project, preset } },
        }));
    }

    const { from, to, ends, open, memory } = plan;
    const homeless = memory.filter((one) => one.to === undefined).map((one) => one.from);
    if (homeless.length) {
      return [
        {
          name: `Memories need a place: ${homeless.join(", ")}`,
          note: `Give them one on the page, or with: turnyard project ${project} --preset ${to} --plan`,
          act: { kind: "migrate", step: { project, preset: to } },
        },
      ];
    }
    if (open.length) {
      return open.map(({ id, title, state }) => ({
        name: `Open ${id}`,
        note: `It must be over first: ${state}, ${title}`,
        act: { kind: "open", thread: id },
      }));
    }
    return [
      {
        name: `Move ${project} from ${from} to ${to}`,
        note: `Threads that end: ${ends}. You can still read them`,
        act: { kind: "migrate", step: { project, preset: to, from } },
      },
    ];
  },
});

/** How a new thread can start. */
const startsOf = operation({
  label: "seat.startsOf",
  input: z.object({
    starts: z.custom<readonly Start[]>(),
    presets: z.custom<readonly PresetView[]>(),
    following: z.custom<readonly Following[]>(),
  }),
  run: (_, { input: { starts, presets, following } }): Choice[] => {
    const without = following.filter(({ preset }) => preset === undefined);
    // In the others, the work starts with a record.
    const open = new Set(following.filter((one) => one.starts).map(({ project }) => project));
    const begins = starts.filter(({ project }) => open.has(project));
    return [
      ...without.flatMap(({ project }) =>
        presets.map(({ name, roles }) => ({
          name: `${project} follows ${name}`,
          note: `Select it once. Its roles: ${roles.join(", ")}`,
          act: { kind: "follow", project, preset: name } as const,
        })),
      ),
      ...begins.map((start) => ({
        name: `${start.project} · ${start.agent}`,
        note: "The project, and this agent in place of the one of the preset",
        act: { kind: "start", start } as const,
      })),
      ...following.flatMap(({ project, preset }) =>
        preset === undefined
          ? []
          : [
              {
                name: `Move ${project} to another preset`,
                note: `It follows ${preset}. You see a plan first`,
                act: { kind: "migrate", step: { project } } as const,
              },
            ],
      ),
    ];
  },
});

/** Stop, go on, and if your next words go to the agent at once. */
const runsOf = operation({
  label: "seat.runsOf",
  input: z.object({ state: z.custom<ThreadView>(), how: z.enum(["next", "now"]) }),
  run: (_, { input: { state, how } }): Choice[] => {
    const all: Choice[] = [];
    const tap = (name: string, note: string, tap: Tap) =>
      all.push({ name, note, act: { kind: "tap", tap } });
    if (["runs", "waits"].includes(state.state)) tap("Stop", "Ends this task", { kind: "stop" });
    if (state.children) {
      const note = "This thread, and those that it started";
      tap(`Stop all ${state.children + 1}`, note, { kind: "stop", all: true });
    }
    if (state.state === "stopped") tap("Go on", "With the tasks that wait", { kind: "go" });
    if (state.state !== "runs") return all;

    const next = how === "now" ? "next" : "now";
    const name = next === "now" ? "Tell it immediately" : "Tell it after this task";
    return [...all, { name, note: "Where your next words go", act: { kind: "how", how: next } }];
  },
});

/** Who pays, and which machine works. */
const placesOf = operation({
  label: "seat.placesOf",
  input: z.object({ state: z.custom<ThreadView>(), starts: z.custom<readonly Start[]>() }),
  run: (_, { input: { state, starts } }): Choice[] => {
    const mine = starts.find(
      ({ project, agent }) => project === state.project && agent === state.agent,
    );
    const { accounts = [], machines = [] } = mine ?? {};
    const pays = state.account ?? accounts[0];
    return [
      ...accounts
        .filter((account) => account !== pays)
        .map((account) => ({
          name: `Let ${account} pay`,
          note: "It reads all again",
          act: { kind: "tap", tap: { kind: "use", account } } as const,
        })),
      ...machines
        .filter((host) => machines.length > 1 && host !== state.place)
        .map((host) => ({
          name: `Work on ${host}`,
          note: "Files that Git ignores stay behind",
          act: { kind: "tap", tap: { kind: "on", host } } as const,
        })),
    ];
  },
});

/** The tasks that wait. */
const waitingOf = operation({
  label: "seat.waitingOf",
  input: z.object({ state: z.custom<ThreadView>() }),
  run: (_, { input: { state } }): Choice[] =>
    state.waiting.flatMap(({ id: task, text }, i) => {
      const before = state.waiting[i - 1]?.id;
      const drop: Choice = {
        name: "Drop a task",
        note: text,
        act: { kind: "tap", tap: { kind: "drop", task } },
      };

      const all: Choice[] = [
        { name: "Change a task", note: text, act: { kind: "edit", task, text } },
        drop,
      ];
      if (before === undefined) return all;
      const tap: Tap = { kind: "move", task, before };
      return [...all, { name: "Move a task up", note: text, act: { kind: "tap", tap } }];
    }),
});

const thread = tag<string>({ label: "seat.thread" });

/** All that you can do in a thread. */
export const choices = resource({
  label: "seat.choices",
  config: { thread: thread.required },
  depends: ({ thread }) => ({
    state: board.threads.of({ id: thread }),
    draft: hand.drafts.of({ for: thread }),
    pages: pages({ thread }),
    starts: board.starts,
    presets: board.presets,
    following: board.following,
    moving,
    startsOf,
    stepsOf,
    runsOf,
    placesOf,
    waitingOf,
  }),
  factory: (deps, { config }): readonly Choice[] => {
    const starts = deps.starts.get();
    if (config.thread === "") {
      const following = deps.following.get();
      const presets = deps.presets.get();
      const { moving } = deps;
      if (moving) return deps.stepsOf.run({ input: { moving, presets, following } });
      return deps.startsOf.run({ input: { starts, presets, following } });
    }
    const fresh: Choice = {
      name: "New thread",
      note: "For other work",
      act: { kind: "open", thread: "" },
    };
    const state = deps.state.get();
    if (!state) return [fresh];

    const how = deps.draft.get()?.how ?? "next";
    const { parent } = state;
    const up: Choice[] =
      parent === undefined
        ? []
        : [
            {
              name: `Open ${parent}`,
              note: "It started this",
              act: { kind: "open", thread: parent },
            },
          ];
    const earlier: Choice[] = deps.pages.get().more
      ? [{ name: "Earlier lines", note: "", act: { kind: "earlier" } }]
      : [];
    return [
      ...deps.runsOf.run({ input: { state, how } }),
      ...deps.waitingOf.run({ input: { state } }),
      ...deps.placesOf.run({ input: { state, starts } }),
      ...up,
      ...earlier,
      fresh,
    ];
  },
});

/** A question takes your own words only when it comes from the agent. */
const answerOf = operation({
  label: "seat.answerOf",
  input: z.object({ thread: z.string(), question: z.custom<Asked>(), own: z.boolean() }),
  run: (_, { input: { thread, question, own } }) => {
    const { id, about, choices } = question;
    const open = about === "agent" && (own || !choices.length);
    if (!open) return undefined;
    return { for: `${thread} ${id}`, kind: "answer", label: "Your answer", id } as const;
  },
});

/** Your next words. A thread that ended takes none. */
const nextOf = operation({
  label: "seat.nextOf",
  input: z.object({ thread: z.string(), isNow: z.boolean(), ended: z.optional(z.string()) }),
  run: (_, { input: { thread, isNow, ended } }) => {
    if (ended !== undefined) return undefined;
    const label = isNow ? "Tell it immediately" : "The next task";
    return { for: thread, kind: "send", id: "", label } as const;
  },
});

/** What the box is for now. None: only a choice counts, or the thread ended. */
export const target = resource({
  label: "seat.target",
  config: { thread: thread.required },
  depends: ({ thread }) => ({
    state: board.threads.of({ id: thread }),
    draft: hand.drafts.of({ for: thread }),
    editing: hand.editing,
    own,
    answerOf,
    nextOf,
    ended: endedBy({ thread }),
  }),
  factory: (
    { state, draft, editing, own, answerOf, nextOf, ended },
    { config: { thread } },
  ): Target | undefined => {
    if (thread === "") {
      return { for: thread, kind: "send", id: "", label: "What do you want done?" };
    }

    const task = editing.get();
    if (task !== null) {
      return { for: `edit ${task}`, kind: "edit", label: "The words of this task", id: task };
    }

    const { question, state: does } = state.get() ?? {};
    if (question) return answerOf.run({ input: { thread, question, own } });
    const isNow = does === "runs" && draft.get()?.how === "now";
    return nextOf.run({ input: { thread, isNow, ended: ended.get() } });
  },
});

/** The first lines of a thread: its name, and what it does. */
export const head = resource({
  label: "seat.head",
  config: { thread: thread.required },
  depends: ({ thread }) => ({
    state: board.threads.of({ id: thread }),
    ended: endedBy({ thread }),
  }),
  factory: ({ state, ended }, { config: { thread } }) => {
    const now = state.get();
    if (!now) return { title: thread || "New thread", note: "" };

    const { title, agent, account, place, parent, waiting } = now;
    const waits = waiting.length ? `${waiting.length} wait: ${waiting[0]?.text}` : undefined;
    const to = ended.get();
    const over = to && `ended when ${now.project} moved to ${to}`;
    const parts = [now.state, over, agent, account, place, parent && `for ${parent}`, waits];
    return { title, note: parts.filter(Boolean).join(" · ") };
  },
});

/** What you see of a line, and how it looks. */
export type Row = {
  readonly n: number;
  readonly look: "words" | "mine" | "note" | "bad";
  readonly text: string;
  /** What comes after the words, such as how a task ended. */
  readonly end?: string;
};

const rowOf = operation({
  label: "seat.rowOf",
  input: z.object({ thread: z.string(), n: z.number(), body: z.custom<Body>() }),
  depends: { lineText, flat },
  run: ({ lineText, flat }, { input: { thread, n, body } }): Row => {
    const note = { n, look: "note", text: lineText.run({ input: { thread, body } }) } as const;
    switch (body.kind) {
      case "task":
        return body.task.results ? note : { n, look: "mine", text: body.task.text };
      case "answer":
        return { n, look: "mine", text: body.value };
      case "question":
        return { n, look: "words", text: body.question.ask };
      case "text":
        return { n, look: "words", text: flat.run({ input: { text: body.text } }) };
      case "close":
        return { n, look: "words", text: flat.run({ input: { text: body.text } }), end: body.end };
      case "fault":
      case "unsaved":
      case "changed":
        return { ...note, look: "bad" };
      case "lacks":
        return { ...note, look: "bad" };
      case "checked":
        return body.passed === (body.when === "after") ? note : { ...note, look: "bad" };
      case "run":
        return body.instead ? { ...note, look: "bad" } : note;
      case "session":
      case "did":
      case "work":
      case "used":
      case "summary":
      case "full":
      case "handoff":
      case "saved":
      case "joined":
      case "takes":
      case "moved":
      case "shared":
      case "back":
      case "wanted":
      case "outcome":
        return note;
    }
  },
});

const page = tag<number>({ label: "seat.page" });

/** One page of a thread. Steps in a row are one line. */
export const rows = resource({
  label: "seat.rows",
  config: { thread: thread.required, page: page.required },
  depends: ({ thread, page }) => ({ all: blocks({ thread, page }), rowOf }),
  factory: ({ all, rowOf }, { config: { thread } }): readonly Row[] =>
    all.get().map((block) => {
      const { n } = block;
      if (block.kind === "line") {
        return rowOf.run({ input: { thread, n, body: block.line.body } });
      }

      const { length } = block.steps;
      const last = block.steps.at(-1);
      const count = length === 1 ? "1 step" : `${length} steps`;
      return { n, look: "note", text: `${count} · ${last?.name} ${last?.input}` };
    }),
});

export const seat = capsule({
  label: "seat",
  exports: {
    at,
    pick,
    menu,
    own,
    start,
    why,
    round,
    open,
    say,
    submit,
    act,
    back,
    toggle,
    mark,
    speak,
  },
});
