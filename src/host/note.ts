import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Body, Line, Thread } from "@/thread/shapes";
import { childrenOf } from "@/thread/view";

import { entriesIn, linesAfter, moveIn, newestOf, pastOf, WHO } from "./past";

// What a fresh session gets from the one before it. No model writes it: it comes from the lines of the
// thread and from its saves, so the same thread gives the same note.

/** The files that differ now from the code that its project started with. */
export const changedSlot = tag<Operation.Handle<Promise<readonly string[]>, { thread: Thread }>>({
  label: "host.changed",
});

type Part = { readonly title: string; readonly entries: readonly string[] };

type Did = Extract<Body, { kind: "did" }>;

const TITLES = {
  asked: "What was asked and answered before, the oldest first",
  open: "The work that other threads do for you now",
  next: "The next step, as you wrote it down",
  changed: "The files that changed",
  check: "The last check",
  words: "Your last words",
  calls: "Your calls, each one once, the failed ones first",
  opened: "The files that you opened most",
  last: "The last entries of the thread, the oldest first",
};

/** An end that is not good starts with this word. */
const isBad = operation({
  label: "note.isBad",
  input: z.custom<Did>(),
  run: (_, { input: { end } }) => end.startsWith("failed."),
});

/** So much of a call and of its end. */
const SHOWN = 200;

const FILES = new Set(["Read", "Edit", "Write"]);

/** Each call once, with how often it ran and how it ended last. */
const callsOf = operation({
  label: "note.callsOf",
  input: z.object({ did: z.custom<readonly Did[]>() }),
  depends: { isBad },
  run: ({ isBad }, { input: { did } }) => {
    const all = Map.groupBy(
      did.filter(({ name }) => !FILES.has(name)),
      ({ name, input }) => `${name}: ${input.slice(0, SHOWN)}`,
    );
    const runs = [...all].flatMap(([call, each]) => {
      const last = each.at(-1);
      if (!last) return [];
      const bad = isBad.run({ input: last });
      const end = bad ? last.end.slice(0, SHOWN) : "ok";
      return [{ at: did.lastIndexOf(last), bad, text: `${call} (${each.length}×, last: ${end})` }];
    });
    return runs
      .toSorted((a, b) => Number(b.bad) - Number(a.bad) || b.at - a.at)
      .map(({ text }) => text);
  },
});

/** The files that it opened most, and that did not change. */
const openedOf = operation({
  label: "note.openedOf",
  input: z.object({
    did: z.custom<readonly Did[]>(),
    changed: z.custom<readonly string[]>(),
  }),
  run: (_, { input: { did, changed } }) => {
    const all = Map.groupBy(
      did.filter(({ name, input }) => FILES.has(name) && !changed.includes(input)),
      ({ input }) => input,
    );
    return [...all]
      .toSorted(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
      .map(([file, { length }]) => `${file} (${length}×)`);
  },
});

/** What the thread saw by itself, the most useful part first. */
const factsOf = operation({
  label: "note.factsOf",
  input: z.object({
    bodies: z.custom<readonly Body[]>(),
    changed: z.custom<readonly string[]>(),
  }),
  depends: { callsOf, openedOf },
  run: ({ callsOf, openedOf }, { input: { bodies, changed } }): Part[] => {
    const next = bodies.findLast((body) => body.kind === "handoff");
    const check = bodies.findLast((body) => body.kind === "checked");
    const words = bodies.findLast((body) => body.kind === "text" || body.kind === "close");
    const did = bodies.filter((body) => body.kind === "did").filter(({ by }) => by === undefined);

    const passed = check?.passed ? "passed" : "failed";
    return [
      { title: TITLES.next, entries: next ? [next.next] : [] },
      { title: TITLES.changed, entries: changed },
      {
        title: TITLES.check,
        entries: check ? [`${check.run}: it ${passed} ${check.when} the work. ${check.text}`] : [],
      },
      { title: TITLES.words, entries: words?.text ? [words.text] : [] },
      { title: TITLES.calls, entries: callsOf.run({ input: { did } }) },
      { title: TITLES.opened, entries: openedOf.run({ input: { did, changed } }) },
    ];
  },
});

/** One part as text, as far as it fits. Nobody can write a title in an entry: each one starts with a
 * dash, and its other lines move in. */
const partOf = operation({
  label: "note.partOf",
  input: z.object({ part: z.custom<Part>(), room: z.number() }),
  depends: { moveIn },
  run: ({ moveIn }, { input: { part, room } }) => {
    const { title, entries } = part;
    let left = room - title.length;
    const all = entries.map((entry) => `- ${moveIn.run({ input: entry })}`);
    const kept = all.filter((entry) => (left -= entry.length + 1) >= 0);
    const more = all.length - kept.length;

    if (!kept.length) return "";
    return `${title}:\n${kept.join("\n")}${more ? `\n(${more} more.)` : ""}`;
  },
});

/** All lines of a thread. A branch has the ones of its origin too. */
const linesOf = operation({
  label: "note.linesOf",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { linesAfter },
  run: async ({ linesAfter }, { input: { thread } }): Promise<Line[]> => {
    const { id, origin, turn } = thread;
    const before = origin
      ? await linesAfter.run({ input: { ...origin, after: 0, task: origin.task } })
      : [];
    const own = await linesAfter.run({ input: { thread: id, after: 0 } });
    // The agent gets the tasks of this turn after the note.
    const from = turn?.from ?? Infinity;
    return [...before, ...own.filter(({ n, body }) => n < from || body.kind !== "task")];
  },
});

const ASKED: readonly Body["kind"][] = ["task", "question", "answer"];

/** What was asked before, and who works for this thread now. */
const askedOf = operation({
  label: "note.askedOf",
  input: z.object({
    thread: z.custom<Thread>(),
    entries: z.array(z.string()),
    limit: z.number(),
  }),
  depends: { newestOf, childrenOf, partOf },
  run: (deps, { input: { thread, entries, limit } }) => {
    const { newestOf, childrenOf, partOf } = deps;
    const asked = newestOf.run({ input: { entries, most: limit } });

    const open = childrenOf
      .run({ input: { thread } })
      .map(({ id, role }) => (role ? `${id} (${role})` : id));
    const part = { title: TITLES.open, entries: open };
    return [asked && `${TITLES.asked}:\n\n${asked}`, partOf.run({ input: { part, room: limit } })];
  },
});

/** What the thread saw by itself. What is left of the room goes to its last entries, word for word. */
const sawOf = operation({
  label: "note.sawOf",
  input: z.object({
    thread: z.custom<Thread>(),
    bodies: z.custom<readonly Body[]>(),
    entries: z.array(z.string()),
    limit: z.number(),
  }),
  depends: { factsOf, partOf, newestOf, changed: changedSlot.required },
  run: async (deps, { input: { thread, bodies, entries, limit } }) => {
    const { factsOf, partOf, newestOf } = deps;
    const changed = await deps.changed.run({ input: { thread } });
    const facts: string[] = [];
    let room = limit;
    for (const part of factsOf.run({ input: { bodies, changed } })) {
      const text = partOf.run({ input: { part, room } });
      if (!text) continue;
      facts.push(text);
      room -= text.length;
    }

    const last = room > 0 ? newestOf.run({ input: { entries, most: room } }) : "";
    return [...facts, last && `${TITLES.last}:\n\n${last}`];
  },
});

/** The note for a fresh session. Each of its two halves has at most `limit` characters: what was asked,
 * and what the thread saw by itself. */
const noteOf = operation({
  label: "host.note",
  input: z.object({ thread: z.custom<Thread>(), limit: z.number() }),
  depends: { linesOf, entriesIn, askedOf, sawOf },
  run: async (deps, { input: { thread, limit } }) => {
    const { linesOf, entriesIn, askedOf, sawOf } = deps;
    const lines = await linesOf.run({ input: { thread } });
    const [asked = [], rest = []] = [true, false].map((isAsked) => {
      const some = lines.filter(({ body }) => ASKED.includes(body.kind) === isAsked);
      return entriesIn.run({ input: { lines: some, who: "You" } });
    });
    if (!asked.length && !rest.length) return "";

    const parts = [
      WHO,
      ...askedOf.run({ input: { thread, entries: asked, limit } }),
      ...(await sawOf.run({
        input: { thread, bodies: lines.map(({ body }) => body), entries: rest, limit },
      })),
      thread.role?.tools.includes("read") &&
        `The thread keeps all its entries. Find one with the tool "read": give it your own thread "${thread.id}" and a "query".`,
    ];
    return parts.filter(Boolean).join("\n\n");
  },
});

/** What a session that knows nothing reads about its thread. */
export const beforeOf = operation({
  label: "host.before",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { noteOf, pastOf },
  run: ({ noteOf, pastOf }, { input: { thread } }) => {
    const handoff = thread.role?.handoff;
    // A preset from before this field does not say how long a note is.
    return handoff
      ? noteOf.run({ input: { thread, limit: handoff.limit } })
      : pastOf.run({ input: { thread } });
  },
});
