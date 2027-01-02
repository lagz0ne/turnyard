import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Model } from "@/presets/shapes";

import type { Board, By, Entry, Item, Work, Write } from "./shapes";

// What can happen to the records of a project. It reads the board, the rules and what is said, and
// nothing else: so `model/records.ts` can try each order.

/** So many calls we know again. */
const CALLS = 100;
/** Counts of what agents created, for the newest messages of a person. */
const COUNTS = 200;
/** So many characters of the last words of an agent that wrote nothing on its record. */
const WORDS = 2000;

export const EMPTY: Board = { numbers: {}, items: [], created: {}, calls: [], fresh: [] };

type Entity = Model["entities"][string];

/** Who says it: a person or an agent. An agent has the message of a person that its work comes from, and the task that it does. */
export type Who = Exclude<By, { readonly kind: "turnyard" }> & {
  readonly asked?: number | undefined;
  readonly task?: string | undefined;
};

const who = z.custom<Who>();
const board = z.custom<Board>();
const model = z.custom<Model>();
const item = z.custom<Item>();

export type Done = { readonly kind: "done"; readonly board: Board; readonly key: string };
export type No = { readonly kind: "no"; readonly why: string };
export type Same = { readonly kind: "same"; readonly key?: string | undefined };

/** What a line keeps of its writer. */
const writerOf = operation({
  label: "records.writerOf",
  input: who,
  run: (_, { input: { asked: _asked, task: _task, ...writer } }) => writer,
});

/** The verbs of this writer. None: a person, who can do all. */
const verbsOf = operation({
  label: "records.verbsOf",
  input: z.object({ entity: z.custom<Entity>(), by: who }),
  run: (_, { input: { entity, by } }): readonly string[] | undefined =>
    by.kind === "agent" ? (entity.rights[by.role] ?? []) : undefined,
});

/** The transitions that this writer can use from a state. "": the ones that create. */
export const waysFrom = operation({
  label: "records.waysFrom",
  input: z.object({ entity: z.custom<Entity>(), by: who, state: z.string() }),
  depends: { verbsOf },
  run: ({ verbsOf }, { input: { entity, by, state } }): string[] => {
    const verbs = verbsOf.run({ input: { entity, by } });
    return Object.entries(entity.flow)
      .filter(([, { from }]) => (state ? from.includes(state) : !from.length))
      .filter(([name]) => verbs === undefined || verbs.includes(name))
      .map(([name]) => name);
  },
});

/** The roles that this text names, as in "@reviewer". */
const namedIn = operation({
  label: "records.namedIn",
  input: z.object({ text: z.string(), roles: z.array(z.string()) }),
  run: (_, { input: { text, roles } }) => {
    const names = new Set(
      [...text.matchAll(/(?<![\w@./-])@([a-z][a-z0-9-]*)/g)].map(([, name]) => name),
    );
    return roles.filter((role) => names.has(role));
  },
});

/** The roles that a new line starts, in the state that the record has now. */
const startedBy = operation({
  label: "records.startedBy",
  input: z.object({ entity: z.custom<Entity>(), entry: z.custom<Entry>(), state: z.string() }),
  depends: { namedIn },
  run: ({ namedIn }, { input: { entity, entry, state } }) => {
    const { by, text, transition } = entry;
    const wake = Object.entries(entity.wake[state] ?? {});
    const own = by.kind === "agent" ? by.role : undefined;

    // Who brings the record into a state can be the one that works there. A comment of its own is no news.
    const all = wake.filter(
      ([role, how]) => how === "all" && (transition !== undefined || role !== own),
    );
    const named = namedIn.run({
      input: { text, roles: wake.map(([role]) => role).filter((role) => role !== own) },
    });

    return [...new Set([...named, ...all.map(([role]) => role)])].map((role) => ({
      role,
      named: named.includes(role),
    }));
  },
});

/** The record with a new line, and who must start because of it. */
const withEntry = operation({
  label: "records.withEntry",
  input: z.object({ item, entity: z.custom<Entity>(), entry: z.custom<Entry>(), by: who }),
  depends: { startedBy },
  run: ({ startedBy }, { input: { item, entity, entry, by } }): Item => {
    const { n: last, at, to: state = item.state } = entry;
    const isFinal = entity.final.includes(state);
    const next = { ...item, state, isFinal, last, changed: at };
    if (isFinal) return { ...next, due: {} };

    const news = startedBy.run({ input: { entity, entry, state } }).map(({ role, named }) => {
      const { [role]: had = { line: last, at, named, givers: [] } } = item.due;
      const givers = by.task === undefined ? had.givers : [...had.givers, by.task];
      return [role, { ...had, named: had.named || named, givers }] as const;
    });
    const due = { ...item.due, ...Object.fromEntries(news) };
    return by.kind === "person" ? { ...next, due, turns: 0, left: undefined } : { ...next, due };
  },
});

/** This agent wrote on the record that it works on. */
const markWrote = operation({
  label: "records.markWrote",
  input: z.object({ item, by: who }),
  run: (_, { input: { item, by } }): Item => {
    if (by.kind !== "agent") return item;
    const work = item.works[by.role];
    if (!work || work.task !== by.task) return item;
    return { ...item, works: { ...item.works, [by.role]: { ...work, wrote: true } } };
  },
});

/** The line goes on the board, and its record changes with it. */
const put = operation({
  label: "records.put",
  input: z.object({
    board,
    item,
    entity: z.custom<Entity>(),
    entry: z.custom<Entry>(),
    by: who,
    call: z.string(),
  }),
  depends: { withEntry, markWrote },
  run: ({ withEntry, markWrote }, { input }): Done => {
    const { board, item, entity, entry, by, call } = input;
    const { key } = item;
    const own = markWrote.run({ input: { item, by } });
    const next = withEntry.run({ input: { item: own, entity, entry, by } });

    const isNew = !board.items.some((one) => one.key === key);
    const items = isNew
      ? [...board.items, next]
      : board.items.map((one) => (one.key === key ? next : one));

    return {
      kind: "done",
      key,
      board: {
        ...board,
        items,
        calls: [...board.calls, { id: call, key }].slice(-CALLS),
        fresh: [...board.fresh, { key, entry }],
      },
    };
  },
});

const said = { board, model, by: who, now: z.number() };

/** The transition that creates this record, or why there is none. */
const creatorOf = operation({
  label: "records.creatorOf",
  input: z.object({
    entity: z.custom<Entity>(),
    name: z.string(),
    by: who,
    transition: z.optional(z.string()),
  }),
  depends: { waysFrom },
  run: ({ waysFrom }, { input: { entity, name, by, transition } }): { way: string } | No => {
    const ways = waysFrom.run({ input: { entity, by, state: "" } });
    if (!ways.length) {
      const role = by.kind === "agent" ? by.role : "";
      return { kind: "no", why: `The preset does not let "${role}" create a ${name}.` };
    }
    const way = transition ?? (ways.length === 1 ? ways[0] : undefined);
    return way !== undefined && ways.includes(way)
      ? { way }
      : { kind: "no", why: `Name the transition that creates it: ${ways.join(", ")}.` };
  },
});

/** The counts after this record. None: agents created as many as they may. A person has no limit. */
const countedOf = operation({
  label: "records.countedOf",
  input: z.object({ board, by: who, way: z.string(), most: z.number() }),
  run: (_, { input: { board, by, way, most } }): Board["created"] | undefined => {
    if (by.kind !== "agent") return board.created;
    const name = `${way} ${by.asked ?? 0}`;
    const had = board.created[name] ?? 0;
    if (had >= most) return undefined;

    const others = Object.entries(board.created).filter(([one]) => one !== name);
    return Object.fromEntries([...others.slice(1 - COUNTS), [name, had + 1]]);
  },
});

/** A new record, before its first line. */
const itemFrom = operation({
  label: "records.itemFrom",
  input: z.object({
    model,
    by: who,
    now: z.number(),
    name: z.string(),
    n: z.int(),
    title: z.string(),
    to: z.string(),
  }),
  depends: { writerOf },
  run: ({ writerOf }, { input: { model, by, now, name, n, title, to } }): Item => {
    const { asked = now } = by;
    return {
      key: `${name}/${n}`,
      entity: name,
      title,
      state: to,
      isFinal: false,
      epoch: model.epoch,
      by: writerOf.run({ input: by }),
      at: now,
      last: 0,
      changed: now,
      asked,
      turns: 0,
      works: {},
      due: {},
      seen: {},
    };
  },
});

/** The entity with this name, or what there is. */
const entityOf = operation({
  label: "records.entityOf",
  input: z.object({ model, name: z.string() }),
  run: (_, { input: { model, name } }): { entity: Entity } | No => {
    const entity = Object.hasOwn(model.entities, name) ? model.entities[name] : undefined;
    const all = Object.keys(model.entities).join(", ") || "none";
    return entity
      ? { entity }
      : { kind: "no", why: `There is no entity "${name}" in ${model.preset}. There is: ${all}.` };
  },
});

const create = operation({
  label: "records.create",
  input: z.object({ ...said, write: z.custom<Extract<Write, { kind: "create" }>>() }),
  depends: { entityOf, creatorOf, countedOf, itemFrom, writerOf, put },
  run: (deps, { input }): Done | No => {
    const { entityOf, creatorOf, countedOf, itemFrom, writerOf, put } = deps;
    const { board, model, by, now, write } = input;
    const { entity: name, title, text, transition, id: call } = write;
    const which = entityOf.run({ input: { model, name } });
    if ("why" in which) return which;

    const { entity } = which;
    const got = creatorOf.run({ input: { entity, name, by, transition } });
    if ("why" in got) return got;
    const { way } = got;
    const most = entity.maxTotal[way] ?? 0;
    const created = countedOf.run({ input: { board, by, way: `${name}.${way}`, most } });
    if (!created) {
      const why = `maxTotal is ${most}, and agents created ${most} since the person wrote. End your turn, and say what is still to do.`;
      return { kind: "no", why };
    }

    const n = (board.numbers[name] ?? 0) + 1;
    const to = entity.flow[way]?.to ?? "";
    const writer = writerOf.run({ input: by });
    const item = itemFrom.run({ input: { model, by, now, name, n, title, to } });
    return put.run({
      input: {
        board: { ...board, numbers: { ...board.numbers, [name]: n }, created },
        item,
        entity,
        entry: { n: 1, at: now, by: writer, transition: way, to, text },
        by,
        call,
      },
    });
  },
});

type Found = { readonly kind: "found"; readonly item: Item; readonly entity: Entity };

/** A record that this writer can see and change. */
export const findFor = operation({
  label: "records.findFor",
  input: z.object({ board, model, by: who, key: z.string() }),
  depends: { verbsOf },
  run: ({ verbsOf }, { input: { board, model, by, key } }): Found | No => {
    const item = board.items.find((one) => one.key === key);
    const entity = item && model.entities[item.entity];
    const verbs = entity && verbsOf.run({ input: { entity, by } });
    if (!item || verbs?.includes("read") === false) {
      return { kind: "no", why: `There is no record "${key}" for you.` };
    }

    if (!entity || item.epoch !== model.epoch) {
      return { kind: "no", why: `"${key}" stays as it is: the project moved to ${model.preset}.` };
    }
    return { kind: "found", item, entity };
  },
});

/** A newer message of a person: the record comes from that one now. Two servers can have other clocks, so
 * it is always the newest. */
const askedOf = operation({
  label: "records.askedOf",
  input: z.object({ item, by: who, now: z.number() }),
  run: (_, { input: { item, by, now } }): Item =>
    by.kind === "person" ? { ...item, asked: Math.max(now, item.asked + 1) } : item,
});

const transition = operation({
  label: "records.transition",
  input: z.object({ ...said, write: z.custom<Extract<Write, { kind: "transition" }>>() }),
  depends: { findFor, waysFrom, askedOf, writerOf, put },
  run: ({ findFor, waysFrom, askedOf, writerOf, put }, { input }): Done | No => {
    const { board, model, by, now, write } = input;
    const { record: key, transition: way, saw, text, id: call } = write;
    const found = findFor.run({ input: { board, model, by, key } });
    if (found.kind === "no") return found;

    const { item, entity } = found;
    const { state } = item;
    const ways = waysFrom.run({ input: { entity, by, state } });
    const can = ways.length
      ? `You can use: ${ways.join(", ")}.`
      : "You can use no transition here.";
    if (saw !== state) {
      return { kind: "no", why: `"${key}" went from "${saw}" to "${state}". ${can}` };
    }
    if (!ways.includes(way)) {
      return {
        kind: "no",
        why: `"${key}" is in "${state}", and "${way}" is not for you there. ${can}`,
      };
    }

    const writer = writerOf.run({ input: by });
    const to = entity.flow[way]?.to ?? state;
    const entry = { n: item.last + 1, at: now, by: writer, transition: way, from: state, to, text };
    const next = askedOf.run({ input: { item, by, now } });
    return put.run({ input: { board, item: next, entity, entry, by, call } });
  },
});

const comment = operation({
  label: "records.comment",
  input: z.object({ ...said, write: z.custom<Extract<Write, { kind: "comment" }>>() }),
  depends: { findFor, verbsOf, askedOf, writerOf, put },
  run: ({ findFor, verbsOf, askedOf, writerOf, put }, { input }): Done | No => {
    const { board, model, by, now, write } = input;
    const { record: key, text, id: call } = write;
    const found = findFor.run({ input: { board, model, by, key } });
    if (found.kind === "no") return found;

    const { item, entity } = found;
    if (verbsOf.run({ input: { entity, by } })?.includes("comment") === false) {
      return { kind: "no", why: `The preset does not let you comment on a ${item.entity}.` };
    }
    const writer = writerOf.run({ input: by });
    const entry = { n: item.last + 1, at: now, by: writer, text };
    const next = askedOf.run({ input: { item, by, now } });
    return put.run({ input: { board, item: next, entity, entry, by, call } });
  },
});

/** The records where a role works now. */
const busyWith = operation({
  label: "records.busyWith",
  input: z.object({ board, role: z.string() }),
  run: (_, { input: { board, role } }) => board.items.filter(({ works }) => works[role]).length,
});

/** The tasks that agents do now. */
const tasksOf = operation({
  label: "records.tasksOf",
  input: board,
  run: (_, { input: { items } }) =>
    new Set(items.flatMap(({ works }) => Object.values(works).map(({ task }) => task))),
});

/** The next role that can start: the one that waits longest. */
const nextStart = operation({
  label: "records.nextStart",
  input: z.object({ board, model }),
  depends: { busyWith, tasksOf },
  run: ({ busyWith, tasksOf }, { input: { board, model } }) => {
    const now = tasksOf.run({ input: board });
    return board.items
      .filter(({ epoch, turns }) => epoch === model.epoch && turns < model.maxTurns)
      .flatMap((item) => Object.entries(item.due).map(([role, due]) => ({ item, role, due })))
      .filter(({ item, role }) => !item.works[role])
      .filter(({ due }) => !due.givers.some((task) => now.has(task)))
      .filter(({ role }) => {
        const most = model.maxParallel[role];
        return most === undefined || busyWith.run({ input: { board, role } }) < most;
      })
      .toSorted((a, b) => a.due.at - b.due.at)[0];
  },
});

/** Starts each role that must start and can. */
export const settle = operation({
  label: "records.settle",
  input: z.object({ board, model }),
  depends: { nextStart },
  run: ({ nextStart }, { input: { board: had, model } }): Board => {
    let board = had;
    for (;;) {
      const start = nextStart.run({ input: { board, model } });
      if (!start) return board;

      const { item, role, due } = start;
      const { [role]: _gone, ...left } = item.due;
      const work: Work = {
        task: `${item.key} ${item.last} ${role}`,
        after: item.seen[role] ?? 0,
        line: item.last,
        named: due.named,
      };
      const next: Item = {
        ...item,
        due: left,
        turns: item.turns + 1,
        works: { ...item.works, [role]: work },
        seen: { ...item.seen, [role]: item.last },
        left: undefined,
      };
      board = { ...board, items: board.items.map((one) => (one === item ? next : one)) };
    }
  },
});

/** A person or an agent changes a record, or makes one. */
export const write = operation({
  label: "records.write",
  input: z.object({ ...said, write: z.custom<Write>() }),
  depends: { create, transition, comment, settle },
  run: (deps, { input }): Done | No | Same => {
    const { board, model, write } = input;
    const twice = board.calls.find(({ id }) => id === write.id);
    if (twice) return { kind: "same", key: twice.key };

    const op = () => {
      switch (write.kind) {
        case "create":
          return deps.create.run({ input: { ...input, write } });
        case "transition":
          return deps.transition.run({ input: { ...input, write } });
        case "comment":
          return deps.comment.run({ input: { ...input, write } });
      }
    };
    const got = op();
    if (got.kind === "no") return got;
    return { ...got, board: deps.settle.run({ input: { board: got.board, model } }) };
  },
});

/** The task of an agent is in this thread now. */
export const sent = operation({
  label: "records.sent",
  input: z.object({
    board,
    key: z.string(),
    role: z.string(),
    task: z.string(),
    thread: z.string(),
  }),
  run: (_, { input: { board, key, role, task, thread } }): Board => {
    const put = (one: Item): Item => {
      const work = one.works[role];
      if (one.key !== key || work?.task !== task || work.thread !== undefined) return one;
      return { ...one, works: { ...one.works, [role]: { ...work, thread } } };
    };
    const items = board.items.map(put);
    return items.every((one, i) => one === board.items[i]) ? board : { ...board, items };
  },
});

const ends: Readonly<Record<string, string>> = {
  stopped: "was stopped",
  skipped: "was given up",
  dropped: "was dropped",
  timeout: "took too long",
  failed: "failed",
};

/** What the record says about a turn that left no line there. None: its agent wrote one. */
const endWords = operation({
  label: "records.endWords",
  input: z.object({ role: z.string(), work: z.custom<Work>(), how: z.string(), text: z.string() }),
  run: (_, { input: { role, work, how, text } }) => {
    if (how === "done" && work.wrote) return undefined;
    const last = text.length > WORDS ? `${text.slice(0, WORDS)}\n(The rest is cut.)` : text;
    const first =
      how === "done"
        ? `${role} ended its turn and wrote nothing here.`
        : `The work of ${role} ${ends[how] ?? "ended"}.`;
    return last.trim() ? `${first} Its last words:\n\n${last}` : first;
  },
});

/** The task of an agent is over. */
export const over = operation({
  label: "records.over",
  input: z.object({
    board,
    model,
    now: z.number(),
    key: z.string(),
    role: z.string(),
    task: z.string(),
    end: z.object({ how: z.string(), text: z.string() }),
  }),
  depends: { endWords, settle },
  run: ({ endWords, settle }, { input }): Board => {
    const { board, model, now, key, role, task, end } = input;
    const item = board.items.find((one) => one.key === key);
    const work = item?.works[role];
    if (!item || work?.task !== task) return board;

    const { [role]: _gone, ...works } = item.works;
    const text = endWords.run({ input: { role, work, ...end } });
    const n = item.last + 1;
    const line = text === undefined ? {} : { last: n, changed: now };
    const left = end.how === "done" ? ("done" as const) : ("failed" as const);
    const next: Item = { ...item, ...line, works, left };
    const fresh =
      text === undefined
        ? board.fresh
        : [...board.fresh, { key, entry: { n, at: now, by: { kind: "turnyard" as const }, text } }];
    const items = board.items.map((one) => (one === item ? next : one));
    return settle.run({ input: { board: { ...board, items, fresh }, model } });
  },
});

/** Why a person must look at a record. None: somebody works on it, it is done, or nothing happened yet. */
export const needOf = operation({
  label: "records.needOf",
  input: z.object({ item, model }),
  run: (_, { input: { item, model } }): string | undefined => {
    const { isFinal, epoch, works, due, turns, left } = item;
    if (isFinal || epoch !== model.epoch || Object.keys(works).length) return undefined;
    if (Object.keys(due).length) {
      return turns < model.maxTurns
        ? undefined
        : `Agents had ${turns} turns here since you wrote, and maxTurns is ${model.maxTurns}. Write a line, and they go on.`;
    }
    if (left === undefined) return undefined;
    return left === "done"
      ? "An agent ended its turn, and nobody goes on with it."
      : "The work of an agent did not end well.";
  },
});
