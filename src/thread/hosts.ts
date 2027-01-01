import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { type Pauses, pausesSlot } from "@/pauses";
import { limitsSlot, listSlot } from "@/stores/slots";

import { crew } from "./crew";
import { LEASE } from "./numbers";
import type { Thread } from "./shapes";
import { goesTo } from "./view";

// Which machine gets which thread. A thread has one lane in the queue: the machine with its files,
// or, when it is new, what it needs. A machine takes only from the lanes that it can work on.

/** The machines that you allow for a project. */
export const allowedSlot = tag<Operation.Handle<readonly string[], { project: string }>>({
  label: "harness.allowed",
});

/** The names of the machines that joined. The one of the server is not in it. */
export const joinedSlot = tag<Operation.Handle<Promise<readonly string[]>, void>>({
  label: "harness.joined",
});

/** You choose this account for a thread on the machine of the server. It answers why not, or nothing. */
export const chooseSlot = tag<
  Operation.Handle<Promise<string | undefined>, { project: string; agent: string; account: string }>
>({ label: "harness.choose" });

/** The machines that could work on a thread: the one with its files or the one that you chose, or
 * each one of its project. */
export const placesFor = operation({
  label: "harness.placesFor",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { allowed: allowedSlot.required, goesTo },
  run: ({ allowed, goesTo }, { input: { thread } }): readonly string[] => {
    const all = allowed.run({ input: { project: thread.project } });
    const place = goesTo.run({ input: { thread } });
    return place === undefined ? all : all.filter((name) => name === place);
  },
});

const atShape = z.object({ host: z.string() });

const atLane = operation({
  label: "harness.atLane",
  input: atShape,
  run: (_, { input: { host } }) => `at ${host}`,
});

const needShape = z.object({
  project: z.string(),
  agent: z.string(),
  account: z.optional(z.string()),
});

const needLane = operation({
  label: "harness.needLane",
  input: needShape,
  run: (_, { input: { project, agent, account = null } }) =>
    JSON.stringify([project, agent, account]),
});

/** The lane of a thread. None: no machine may work on it. With one machine there is no choice, so
 * its run says what is missing. */
export const laneOf = operation({
  label: "harness.laneOf",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { placesFor, atLane, needLane },
  run: ({ placesFor, atLane, needLane }, { input: { thread } }) => {
    const [host, ...more] = placesFor.run({ input: { thread } });
    if (host === undefined) return undefined;
    if (!more.length) return atLane.run({ input: { host } });
    const { project, agent, account } = thread;
    return needLane.run({ input: { project, agent, account } });
  },
});

/** The lanes that a machine takes from. A thread with no choice gets the first account there. */
export const lanesOf = operation({
  label: "harness.lanesOf",
  input: z.object({ host: z.string(), pauses: z.custom<Pauses>() }),
  depends: { crew, allowed: allowedSlot.required, atLane, needLane },
  run: ({ crew, allowed, atLane, needLane }, { input: { host, pauses } }) => {
    const lanes = (crew.hosts.get(host)?.offers ?? [])
      .filter(({ project }) => allowed.run({ input: { project } }).includes(host))
      .flatMap(({ project, agent, accounts }) =>
        [undefined, ...accounts]
          .filter((account) => !pauses.accounts.includes(account ?? accounts[0] ?? ""))
          .map((account) => needLane.run({ input: { project, agent, account } })),
      );
    return [atLane.run({ input: { host } }), ...lanes];
  },
});

/** The agents that some machine can run for a project. */
export const agentsOf = operation({
  label: "harness.agentsOf",
  input: z.object({ project: z.string() }),
  depends: { crew, allowed: allowedSlot.required },
  run: async ({ crew, allowed }, { input: { project } }) => {
    const names = allowed.run({ input: { project } }).flatMap((host) => {
      const offers = crew.hosts.get(host)?.offers ?? [];
      return offers.filter((offer) => offer.project === project).map((offer) => offer.agent);
    });
    return [...new Set(names)].toSorted();
  },
});

/** What you can start in a project: each agent with the accounts that pay for it on some machine. */
export const startsOf = operation({
  label: "harness.startsOf",
  input: z.object({ project: z.string() }),
  depends: { crew, allowed: allowedSlot.required },
  run: async ({ crew, allowed }, { input: { project } }) => {
    const starts = new Map<string, Set<string>>();
    for (const host of allowed.run({ input: { project } })) {
      for (const offer of crew.hosts.get(host)?.offers ?? []) {
        if (offer.project !== project) continue;
        starts.set(
          offer.agent,
          (starts.get(offer.agent) ?? new Set()).union(new Set(offer.accounts)),
        );
      }
    }
    return [...starts].map(([agent, accounts]) => ({ agent, accounts: [...accounts] }));
  },
});

/** Why a project does not work on this machine. None: it does. */
export const outOf = operation({
  label: "harness.outOf",
  input: z.object({ project: z.string(), host: z.string() }),
  depends: { allowed: allowedSlot.required },
  run: ({ allowed }, { input: { project, host } }) => {
    const all = allowed.run({ input: { project } });
    if (all.includes(host)) return undefined;
    return `The project "${project}" is not on "${host}". It is on: ${all.join(", ")}.`;
  },
});

/** A machine can run this agent, and this account can pay for it there. */
const canPay = operation({
  label: "harness.canPay",
  input: z.object({
    host: z.string(),
    thread: z.custom<Thread>(),
    account: z.optional(z.string()),
  }),
  depends: { crew },
  run: ({ crew }, { input: { host, thread, account } }) =>
    (crew.hosts.get(host)?.offers ?? []).some(
      ({ project, agent, accounts }) =>
        project === thread.project &&
        agent === thread.agent &&
        (account === undefined || accounts.includes(account)),
    ),
});

/** The account that would pay for a thread on this machine, when you paused it. */
export const unpaid = operation({
  label: "harness.unpaid",
  input: z.object({ host: z.string(), thread: z.custom<Thread>(), pauses: z.custom<Pauses>() }),
  depends: { crew },
  run: ({ crew }, { input: { host, thread, pauses } }) => {
    const { project, agent } = thread;
    const offer = crew.hosts
      .get(host)
      ?.offers.find((one) => one.project === project && one.agent === agent);
    const account = thread.account ?? offer?.accounts[0];
    return account !== undefined && pauses.accounts.includes(account) ? account : undefined;
  },
});

/** No machine may start it now, because of what you paused. The queue does not get it then. */
export const isHeld = operation({
  label: "harness.isHeld",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { pauses: pausesSlot.required, placesFor, unpaid },
  run: async ({ pauses, placesFor, unpaid }, { input: { thread } }) => {
    const now = await pauses.run();
    if (!now.accounts.length) return false;
    return placesFor
      .run({ input: { thread } })
      .every((host) => unpaid.run({ input: { host, thread, pauses: now } }) !== undefined);
  },
});

/** Why a thread cannot have this account. None: it can. */
export const whyNot = operation({
  label: "harness.whyNot",
  input: z.object({ thread: z.custom<Thread>(), account: z.string() }),
  depends: { placesFor, joined: joinedSlot.required, choose: chooseSlot.required, canPay },
  run: async (deps, { input: { thread, account } }): Promise<string | undefined> => {
    const { project, agent } = thread;
    const far = await deps.joined.run();
    let why = `No machine of "${project}" has the account "${account}" for ${agent}.`;
    for (const host of deps.placesFor.run({ input: { thread } })) {
      if (far.includes(host)) {
        if (deps.canPay.run({ input: { host, thread, account } })) return undefined;
        continue;
      }

      const said = await deps.choose.run({ input: { project, agent, account } });
      if (said === undefined) return undefined;
      why = said;
    }
    return why;
  },
});

/** Why a thread cannot go to this machine. None: it can, or the machine did not say yet what it has. */
export const whyNotOn = operation({
  label: "harness.whyNotOn",
  input: z.object({ thread: z.custom<Thread>(), host: z.string() }),
  depends: { crew, outOf, canPay },
  run: ({ crew, outOf, canPay }, { input: { thread, host } }): string | undefined => {
    const { project, agent, account } = thread;
    const out = outOf.run({ input: { project, host } });
    if (out !== undefined || !crew.hosts.has(host)) return out;
    if (canPay.run({ input: { host, thread, account } })) return undefined;
    return account === undefined
      ? `"${host}" has no account for ${agent}.`
      : `"${host}" does not have the account "${account}" for ${agent}.`;
  },
});

/** Each machine with its places. `off`: the server did not hear it for the time of a lease. One that
 * is off and did not join is gone: you removed it. `old`: it comes, and its Turnyard is too old. */
export const places = operation({
  label: "harness.places",
  depends: {
    crew,
    joined: joinedSlot.required,
    limits: limitsSlot.required,
    list: listSlot.required,
    pauses: pausesSlot.required,
  },
  run: async ({ crew, joined, limits, list, pauses }, { clock }) => {
    const { machines } = await pauses.run();
    const rows = new Map((await list.find({})).map((row) => [row.id, row.title]));
    const mine = await joined.run();
    const names = [...new Set([...crew.hosts.keys(), ...mine])];

    const all = await Promise.all(
      names.map(async (name) => {
        const { places: most = 0, heard } = crew.hosts.get(name) ?? {};
        const has = (await limits.who(name)).map(({ who: id }) => ({
          id,
          title: rows.get(id) ?? "",
        }));

        const since = clock.currentTimeMillis() - LEASE;
        const off = heard === undefined || heard <= since;
        const old = off && (crew.olds.get(name) ?? since) > since;
        return { name, most, has, off, old, heard, paused: machines.includes(name) };
      }),
    );
    return all.filter(({ name, off }) => !off || mine.includes(name));
  },
});

type Places = Awaited<ReturnType<typeof places.run>>;

/** It does not hear this machine, or cannot understand it. */
const awayAt = operation({
  label: "harness.awayAt",
  input: z.object({ place: z.optional(z.custom<Places[number]>()) }),
  run: (_, { input: { place } }) => {
    if (place?.old) return "old";
    return !place || place.off ? "off" : undefined;
  },
});

/** What stops a thread on one machine. `cannot`: it has no account for this agent. `paused`: you paused
 * this machine. `unpaid`: you paused the account that would pay. */
const stateAt = operation({
  label: "harness.stateAt",
  input: z.object({
    thread: z.custom<Thread>(),
    place: z.optional(z.custom<Places[number]>()),
    host: z.string(),
    /** There is no other machine. Then it gets the thread, and its run says what is missing. */
    only: z.boolean(),
    pauses: z.custom<Pauses>(),
  }),
  depends: { awayAt, canPay, unpaid },
  run: (
    { awayAt, canPay, unpaid },
    { input: { thread, place, host, only, pauses } },
  ): "ready" | "off" | "old" | "cannot" | "paused" | "unpaid" => {
    const away = awayAt.run({ input: { place } });
    if (away) return away;

    if (place?.paused) return "paused";
    if (unpaid.run({ input: { host, thread, pauses } }) !== undefined) return "unpaid";
    if (only) return "ready";
    return canPay.run({ input: { host, thread, account: thread.account } }) ? "ready" : "cannot";
  },
});

/** The same as `waitsFor`, when you know all machines already. */
export const waitsAt = operation({
  label: "harness.waitsAt",
  input: z.object({ thread: z.custom<Thread>(), all: z.custom<Places>() }),
  depends: { placesFor, goesTo, stateAt, unpaid, pauses: pausesSlot.required },
  run: async (deps, { input: { thread, all } }) => {
    const { placesFor, goesTo, stateAt, unpaid } = deps;
    const pauses = await deps.pauses.run();
    const names = placesFor.run({ input: { thread } });
    const place = goesTo.run({ input: { thread } });
    // Its files are on a machine that the project does not name any more.
    if (!names.length && place !== undefined) {
      return [{ name: place, most: 0, has: [], state: "out" as const }];
    }

    return names.map((name) => {
      const place = all.find((one) => one.name === name);
      const only = names.length === 1;
      const state = stateAt.run({ input: { thread, place, host: name, only, pauses } });
      const account = unpaid.run({ input: { host: name, thread, pauses } });
      return { name, most: place?.most ?? 0, has: place?.has ?? [], state, account };
    });
  },
});

/** The machines that a thread waits for, each with what stops it there. */
export const waitsFor = operation({
  label: "harness.waitsFor",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { places, waitsAt },
  run: async ({ places, waitsAt }, { input: { thread } }) =>
    waitsAt.run({ input: { thread, all: await places.run() } }),
});
