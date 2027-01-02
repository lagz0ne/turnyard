import { AsyncLocalStorage } from "node:async_hooks";

import { capsule, operation, resource, tag } from "@tinkered/core";

import { lineShape, threadShape } from "@/thread/shapes";

import type { Limits, List, Live, Place, Queue, Row, Threads, Timers } from "./slots";

// Each slot in memory. It keeps nothing past the process, so it is for tests, and for `live`.

/** A word belongs to no work of this server: what hears it is no part of the run that says it. */
const outside = AsyncLocalStorage.snapshot();

type Kept = {
  /** As text, so that nobody can change what is kept. */
  readonly state: string;
  readonly rev: number;
  readonly lines: readonly string[];
  readonly tasks: ReadonlySet<string>;
  readonly busy: boolean;
  /** The last step that the others must hear about, and the last one that they heard. */
  readonly tell: number;
  readonly told: number;
};

const nothing: Kept = {
  state: "",
  rev: 0,
  lines: [],
  tasks: new Set(),
  busy: false,
  tell: 0,
  told: 0,
};

/** What is kept. A test gives one, so that it is there after the server died. */
export type Yard = {
  readonly threads: Map<string, Kept>;
  readonly queue: Map<string, { readonly since: number; readonly lane: string }>;
  readonly timers: Map<string, number>;
  readonly limits: Map<string, Map<string, number>>;
  readonly list: Map<string, Row>;
};

const given = tag<Yard>({ label: "memory.yard" });

const yard = resource({
  label: "memory.yardOf",
  depends: { given: given.optional },
  factory: ({ given }): Yard =>
    given.present
      ? given.value
      : {
          threads: new Map(),
          queue: new Map(),
          timers: new Map(),
          limits: new Map(),
          list: new Map(),
        },
});

const threads = resource({
  label: "memory.threads",
  depends: { yard },
  factory: ({ yard: { threads: all } }): Threads => ({
    load: async (id) => {
      const kept = all.get(id);
      return kept && threadShape.parse(JSON.parse(kept.state));
    },
    has: async ({ id, task }) => all.get(id)?.tasks.has(task) ?? false,
    commit: async ({ thread, lines, tell, busy, task, wipe }) => {
      const { id, rev } = thread;
      const had = all.get(id) ?? nothing;
      if (had.rev !== rev - 1) return false;
      const kept = wipe ? { ...had, lines: [], tasks: nothing.tasks } : had;

      all.set(id, {
        ...kept,
        state: JSON.stringify(thread),
        rev,
        lines: [...kept.lines, ...lines.map((line) => JSON.stringify(line))],
        tasks: task === undefined ? kept.tasks : new Set([...kept.tasks, task]),
        busy,
        tell: tell ? rev : kept.tell,
      });
      return true;
    },
    read: async ({ id, after, most }) =>
      (all.get(id)?.lines ?? [])
        .slice(after, after + most)
        .map((line) => lineShape.parse(JSON.parse(line))),
    outbox: async (most) =>
      [...all]
        .filter(([, { tell, told }]) => tell > told)
        .slice(0, most)
        .map(([id, { tell }]) => ({ id, rev: tell })),
    sent: async ({ id, rev }) => {
      const kept = all.get(id);
      if (kept && kept.told < rev) all.set(id, { ...kept, told: rev });
    },
    busy: async (which) =>
      [...all]
        .filter(([, kept]) => kept.busy)
        .filter(([, { state }]) => {
          const { lease } = threadShape.parse(JSON.parse(state));
          return which === "all" || lease.host === undefined;
        })
        .map(([id]) => id),
  }),
});

const queue = resource({
  label: "memory.queue",
  depends: { yard },
  factory: ({ yard: { queue: all } }): Queue => ({
    push: async ({ thread, ...place }) => {
      all.set(thread, place);
    },
    take: async (lanes) => {
      const [first] = [...all]
        .filter(([, { lane }]) => lanes.includes(lane))
        .toSorted(([, a], [, b]) => a.since - b.since);
      if (!first) return undefined;

      all.delete(first[0]);
      return first[0];
    },
  }),
});

const timers = resource({
  label: "memory.timers",
  depends: { yard },
  factory: ({ yard: { timers: all } }): Timers => ({
    set: async ({ thread, at }) => {
      if (at === undefined) all.delete(thread);
      else all.set(thread, at);
    },
    due: async (now) => {
      const due = [...all].filter(([, at]) => at <= now).map(([thread]) => thread);
      for (const thread of due) all.delete(thread);
      return due;
    },
    next: async () => (all.size ? Math.min(...all.values()) : undefined),
  }),
});

const live = resource({
  label: "memory.live",
  factory: (): Live => {
    const topics = new Map<string, Set<(word: string) => void>>();
    return {
      say: async (topic, word) => {
        for (const hear of topics.get(topic) ?? []) outside(hear, word);
      },
      hear: (topic, hear) => {
        const all = topics.get(topic) ?? new Set();
        topics.set(topic, all.add(hear));
        return () => {
          all.delete(hear);
          if (!all.size && topics.get(topic) === all) topics.delete(topic);
        };
      },
    };
  },
});

const limits = resource({
  label: "memory.limits",
  depends: { yard },
  factory: ({ yard: { limits: all } }, { clock }): Limits => {
    const taken = (name: string): Place[] =>
      [...(all.get(name) ?? [])]
        .map(([who, until]) => ({ who, until }))
        .filter(({ until }) => until > clock.currentTimeMillis());

    return {
      take: async ({ name, who, until, most }) => {
        const others = taken(name).filter((place) => place.who !== who);
        if (others.length >= most) return false;

        all.set(name, new Map([...others, { who, until }].map((each) => [each.who, each.until])));
        return true;
      },
      give: async ({ name, who }) => {
        all.get(name)?.delete(who);
      },
      who: async (name) => taken(name),
    };
  },
});

const list = resource({
  label: "memory.list",
  depends: { yard },
  factory: ({ yard: { list: all } }): List => ({
    put: async (row) => {
      if ((all.get(row.id)?.rev ?? 0) <= row.rev) all.set(row.id, row);
    },
    find: async ({ project, id }) =>
      [...all.values()]
        .filter((row) => project === undefined || row.project === project)
        .filter((row) => id === undefined || row.id === id)
        .filter(({ state }) => state !== "gone")
        .toSorted((a, b) => b.at - a.at),
    gone: async () => [...all.values()].filter(({ state }) => state === "gone"),
  }),
});

const again = operation({
  label: "memory.again",
  depends: { yard },
  run: async ({ yard: { threads, queue, timers, limits, list } }) => {
    for (const all of [queue, timers, limits, list]) all.clear();
    for (const [id, kept] of threads) threads.set(id, { ...kept, told: 0 });

    const lines = [...threads.values()].flatMap((kept) => kept.lines.slice(-1));
    const times = lines.map((line) => lineShape.parse(JSON.parse(line)).at);
    return times.length ? Math.max(...times) : undefined;
  },
});

export const memory = capsule({
  label: "memory",
  config: { yard: given.optional },
  exports: { threads, queue, timers, live, limits, list, again },
});
