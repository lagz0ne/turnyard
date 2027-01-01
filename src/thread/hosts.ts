import { operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { limitsSlot, listSlot, liveSlot } from "@/stores/slots";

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

/** An agent that a machine can run for a project, with the accounts that can pay for it there. */
export const offerShape = z.object({
  project: z.string(),
  agent: z.string(),
  accounts: z.array(z.string()),
});

export type Offer = z.infer<typeof offerShape>;

type Host = { readonly places: number; readonly offers: readonly Offer[]; readonly heard: number };

/** What each machine last said about itself. Nobody keeps it: it says it again soon. */
const crew = resource({ label: "harness.crew", factory: () => new Map<string, Host>() });

/** It rings when a machine is new here, when it looked at itself, and when it must look. */
export const TOPIC = "looks";

/** A machine asks for work, and says what it can do. */
export const greet = operation({
  label: "harness.greet",
  input: z.object({ host: z.string(), places: z.number(), offers: z.array(offerShape) }),
  depends: { crew, live: liveSlot.required },
  run: async ({ crew, live }, { input: { host, places, offers }, clock }) => {
    const fresh = !crew.has(host);
    crew.set(host, { places, offers, heard: clock.currentTimeMillis() });
    if (fresh) await live.say(TOPIC, "");
  },
});

/** A machine is still there. */
export const heardOf = operation({
  label: "harness.heardOf",
  input: z.object({ host: z.string() }),
  depends: { crew },
  run: ({ crew }, { input: { host }, clock }) => {
    const known = crew.get(host);
    if (known) crew.set(host, { ...known, heard: clock.currentTimeMillis() });
  },
});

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

/** The lanes that a machine takes from. */
export const lanesOf = operation({
  label: "harness.lanesOf",
  input: atShape,
  depends: { crew, allowed: allowedSlot.required, atLane, needLane },
  run: ({ crew, allowed, atLane, needLane }, { input: { host } }) => {
    const lanes = (crew.get(host)?.offers ?? [])
      .filter(({ project }) => allowed.run({ input: { project } }).includes(host))
      .flatMap(({ project, agent, accounts }) =>
        [undefined, ...accounts].map((account) =>
          needLane.run({ input: { project, agent, account } }),
        ),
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
      const offers = crew.get(host)?.offers ?? [];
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
      for (const offer of crew.get(host)?.offers ?? []) {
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
    (crew.get(host)?.offers ?? []).some(
      ({ project, agent, accounts }) =>
        project === thread.project &&
        agent === thread.agent &&
        (account === undefined || accounts.includes(account)),
    ),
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
    if (out !== undefined || !crew.has(host)) return out;
    if (canPay.run({ input: { host, thread, account } })) return undefined;
    return account === undefined
      ? `"${host}" has no account for ${agent}.`
      : `"${host}" does not have the account "${account}" for ${agent}.`;
  },
});

/** Each machine with its places. `off`: the server did not hear it for the time of a lease. One that
 * is off and did not join is gone: you removed it. */
export const places = operation({
  label: "harness.places",
  depends: {
    crew,
    joined: joinedSlot.required,
    limits: limitsSlot.required,
    list: listSlot.required,
  },
  run: async ({ crew, joined, limits, list }, { clock }) => {
    const rows = new Map((await list.find({})).map((row) => [row.id, row.title]));
    const mine = await joined.run();
    const names = [...new Set([...crew.keys(), ...mine])];
    const all = await Promise.all(
      names.map(async (name) => {
        const { places: most = 0, heard } = crew.get(name) ?? {};
        const has = (await limits.who(name)).map(({ who: id }) => ({
          id,
          title: rows.get(id) ?? "",
        }));
        const off = heard === undefined || heard + LEASE <= clock.currentTimeMillis();
        return { name, most, has, off, heard };
      }),
    );
    return all.filter(({ name, off }) => !off || mine.includes(name));
  },
});

/** The machines that a thread waits for, each with what stops it there. */
export const waitsFor = operation({
  label: "harness.waitsFor",
  input: z.object({ thread: z.custom<Thread>() }),
  depends: { places, placesFor, goesTo, canPay },
  run: async ({ places, placesFor, goesTo, canPay }, { input: { thread } }) => {
    const all = await places.run();
    const names = placesFor.run({ input: { thread } });
    const place = goesTo.run({ input: { thread } });
    // Its files are on a machine that the project does not name any more.
    if (!names.length && place !== undefined) {
      return [{ name: place, most: 0, has: [], state: "out" as const }];
    }

    return names.map((name) => {
      const { most = 0, has = [], off = true } = all.find((one) => one.name === name) ?? {};
      // With one machine there is no choice: it gets the thread, and its run says what is missing.
      const fits =
        names.length === 1 ||
        canPay.run({ input: { host: name, thread, account: thread.account } });
      const state = off ? ("off" as const) : fits ? ("ready" as const) : ("cannot" as const);
      return { name, most, has, state };
    });
  },
});
