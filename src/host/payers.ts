import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Offer } from "@/thread/crew";
import type { Payer } from "@/thread/shapes";

import { type Coder, coders, Ended, type SignIn } from "./accounts";
import type { Guest } from "./guests";
import type { Limits } from "./models";
import type { Project, Projects } from "./projects";

// Who pays for a run. The project names its accounts, and you can pick one of them for a thread.
// When the provider refuses an account, or says that it is full, the backup of the project pays.
// What an account cannot do is only known here, in memory: a server that starts again tries it.

const projectSlot = tag<Operation.Handle<Project, { name: string }>>({ label: "payers.project" });

const listSlot = tag<Operation.Handle<Projects, { machine?: string | undefined }>>({
  label: "payers.list",
});

/** The agents that need no account. */
const free = tag<readonly string[]>({ label: "payers.free" });

/** An agent of yours. None: it is one of ours. */
const guestSlot = tag<Operation.Handle<Guest | undefined, { name: string }>>({
  label: "payers.guest",
});

/** All agents of yours. One with no file is not on this machine. */
const guestsSlot = tag<
  Operation.Handle<Promise<readonly { name: string; file: string | undefined }[]>, void>
>({ label: "payers.guests" });

/** The models that an account may pay for, when you set that in `turnyard.json`. */
const limits = tag<Limits>({ label: "payers.limits", default: {} });

/** The accounts that you paused. They are no backup either. */
const pausedSlot = tag<Operation.Handle<Promise<readonly string[]>, void>>({
  label: "payers.paused",
});

/** The sign-in of an account. A pass that the provider refused is renewed first, if it can be. */
const signInSlot = tag<Operation.Handle<Promise<SignIn>, { name: string; refused?: string }>>({
  label: "payers.signIn",
});

/** What a provider said about an account. */
export type Word =
  | { readonly kind: "works" }
  | { readonly kind: "refused" }
  | { readonly kind: "full"; readonly until: number };

type Trouble = {
  /** The provider does not take this sign-in. Another one in its place can work. */
  readonly refused?: string;
  /** No room until this time. */
  readonly until: number;
};

const troubles = resource({
  label: "payers.troubles",
  factory: () => new Map<string, Trouble>(),
});

const secretOf = operation({
  label: "payers.secretOf",
  input: z.object({ signIn: z.custom<SignIn>() }),
  run: (_, { input: { signIn } }) => {
    switch (signIn.kind) {
      case "proxy":
        return signIn.key;
      case "gate":
        return signIn.mark;
      case "key":
      case "plan":
      case "chatgpt":
        return signIn.token;
    }
  },
});

/** The gate heard this about an account. */
const heard = operation({
  label: "payers.heard",
  input: z.object({ account: z.string(), signIn: z.custom<SignIn>(), word: z.custom<Word>() }),
  depends: { troubles, secretOf, read: signInSlot.required },
  run: async ({ troubles, secretOf, read }, { input: { account, signIn, word } }) => {
    switch (word.kind) {
      case "works":
        troubles.delete(account);
        return;
      case "full":
        troubles.set(account, { until: word.until });
        return;
      case "refused": {
        const refused = secretOf.run({ input: { signIn } });
        if (troubles.get(account)?.refused === refused) return;
        troubles.set(account, { refused, until: 0 });
        // It renews at most once for each pass.
        await read.settle({ input: { name: account, refused } });
      }
    }
  },
});

type Look = {
  readonly agent: Coder;
  readonly state: "works" | "ended" | "full";
  /** You pay for each call, so it has no limit that is full. */
  readonly key: boolean;
  /** The models that it may pay for. None: all. */
  readonly only: readonly string[] | undefined;
};

/** The sign-in of an account. None: it is a plan that ended. One that nobody signed in to is an
 * error, and no backup hides it. */
const readIn = operation({
  label: "payers.readIn",
  input: z.object({ account: z.string() }),
  depends: { read: signInSlot.required },
  run: async ({ read }, { input: { account } }): Promise<SignIn | undefined> => {
    const got = await read.settle({ input: { name: account } });
    if (got.status === "success") return got.value;
    if (got.status === "failed" && got.error instanceof Ended) return undefined;
    throw got.status === "failed" ? got.error : new Error("The server closes.");
  },
});

/** Can this account pay now? */
const look = operation({
  label: "payers.look",
  input: z.object({ account: z.string() }),
  depends: { troubles, secretOf, readIn, limits },
  run: async (deps, { input: { account }, clock }): Promise<Look> => {
    const only = Object.hasOwn(deps.limits, account) ? deps.limits[account]?.models : undefined;
    const signIn = await deps.readIn.run({ input: { account } });
    if (!signIn) return { agent: "codex", state: "ended", key: false, only };

    const { kind, agent } = signIn;
    const { refused, until = 0 } = deps.troubles.get(account) ?? {};
    const ended = refused === deps.secretOf.run({ input: { signIn } });
    const full = until > clock.currentTimeMillis() ? "full" : "works";
    const key = ["key", "proxy", "gate"].includes(kind);
    return { agent, state: ended ? "ended" : full, key, only };
  },
});

/** An account pays in its own agent. An agent of yours cannot have a plan: that needs a key. And an
 * account that is for some models only does not pay for another one. */
const fits = operation({
  label: "payers.fits",
  input: z.object({ known: z.custom<Look>(), agent: z.string() }),
  depends: { guest: guestSlot.required },
  run: ({ guest }, { input: { known, agent } }) => {
    const mine = guest.run({ input: { name: agent } });
    if (!mine) return known.agent === agent;

    const may = !known.only || mine.model === undefined || known.only.includes(mine.model);
    return known.key && known.agent === mine.calls && may;
  },
});

/** Who of these accounts pays: your choice, else one that you set for this model, else the first one with
 * no list of models, else the first. */
const firstOf = operation({
  label: "payers.firstOf",
  input: z.object({
    able: z.array(z.object({ account: z.string(), known: z.custom<Look>() })),
    model: z.optional(z.string()),
    choice: z.optional(z.string()),
  }),
  run: (_, { input: { able, model, choice } }) =>
    able.find(({ account }) => account === choice) ??
    able.find(({ known: { only } }) => model !== undefined && only?.includes(model)) ??
    able.find(({ known: { only } }) => !only) ??
    able[0],
});

/** The account of a project that pays in this agent. */
const fit = operation({
  label: "payers.fit",
  input: z.object({
    names: z.array(z.string()),
    agent: z.string(),
    choice: z.optional(z.string()),
  }),
  depends: { look, fits, firstOf, guest: guestSlot.required },
  run: async ({ look, fits, firstOf, guest }, { input: { names, agent, choice } }) => {
    const mine = guest.run({ input: { name: agent } });
    const all = await Promise.all(
      names.map(async (account) => ({ account, got: await look.settle({ input: { account } }) })),
    );
    const able = all.flatMap(({ account, got }) =>
      got.status === "success" && fits.run({ input: { known: got.value, agent } })
        ? [{ account, known: got.value }]
        : [],
    );
    const first = firstOf.run({ input: { able, model: mine?.model, choice } });

    // Nobody signed in to one that comes before it: you hear that.
    const lost = all.find(
      ({ account, got }) => account === first?.account || got.status === "failed",
    );
    if (lost?.got.status === "failed") throw lost.got.error;
    if (first) return { account: first.account, state: first.known.state };

    const why = `No account of this project works in ${agent}: ${names.join(", ")}.`;
    if (!mine) throw new Error(why);
    throw new Error(`${why} It needs an API key or a proxy for the calls of ${mine.calls}.`);
  },
});

/** The backup, when it can pay now. */
const spareFor = operation({
  label: "payers.spareFor",
  input: z.object({
    account: z.optional(z.string()),
    agent: z.string(),
    why: z.enum(["ended", "full"]),
  }),
  depends: { look, fits, paused: pausedSlot.required },
  run: async ({ look, fits, paused }, { input: { account, agent, why } }) => {
    if (account === undefined || (await paused.run()).includes(account)) return undefined;
    const known = await look.run({ input: { account } });
    if (!fits.run({ input: { known, agent } })) return undefined;
    if (why === "full" && !known.key) {
      throw new Error(`The backup for a full plan must be an API key, and "${account}" is a plan.`);
    }
    return known.state === "works" ? account : undefined;
  },
});

export type Picked = Payer & {
  readonly account: string;
  /** When this account gets full, the next run has another one. */
  readonly spare: boolean;
};

/** Who pays for the next run of a thread. */
const pick = operation({
  label: "payers.pick",
  input: z.object({
    project: z.string(),
    agent: z.string(),
    /** Your choice. One that the project does not name any more does not count. */
    choice: z.optional(z.string()),
  }),
  depends: { project: projectSlot.required, fit, spareFor },
  run: async (deps, { input: { project, agent, choice } }): Promise<Picked> => {
    const { accounts, backup = {} } = deps.project.run({ input: { name: project } });
    const names = accounts.toSorted((a, b) => Number(b === choice) - Number(a === choice));
    const { account, state } = await deps.fit.run({ input: { names, agent, choice } });
    const [ended, full] = await Promise.all([
      deps.spareFor.run({ input: { account: backup.ended, agent, why: "ended" } }),
      deps.spareFor.run({ input: { account: backup.full, agent, why: "full" } }),
    ]);

    const other = { works: undefined, ended, full }[state];
    if (state === "works" || other === undefined || other === account) {
      return { account, spare: full !== undefined && full !== account };
    }
    return { account: other, instead: { account, why: state }, spare: false };
  },
});

const sayNo = operation({
  label: "payers.sayNo",
  input: z.object({ known: z.custom<Look>(), account: z.string(), agent: z.string() }),
  depends: { guest: guestSlot.required },
  run: ({ guest }, { input: { known, account, agent } }) => {
    const mine = known.key ? guest.run({ input: { name: agent } }) : undefined;
    if (!mine) return `"${account}" works only in ${known.agent}.`;
    return known.only && known.agent === mine.calls
      ? `"${account}" pays only for these models: ${known.only.join(", ")}.`
      : `"${account}" pays only for the calls of ${known.agent}.`;
  },
});

/** Why this account cannot pay for this agent. Nothing: it can. */
const whyNot = operation({
  label: "payers.whyNot",
  input: z.object({ account: z.string(), agent: z.string() }),
  depends: { look, fits, sayNo },
  run: async ({ look, fits, sayNo }, { input: { account, agent } }) => {
    const got = await look.settle({ input: { account } });
    if (got.status !== "success") {
      return got.status === "failed" && got.error instanceof Error ? got.error.message : "No.";
    }

    const known = got.value;
    if (fits.run({ input: { known, agent } })) return undefined;
    return sayNo.run({ input: { known, account, agent } });
  },
});

/** You choose an account for a thread. It answers why not, or nothing. An account that had trouble
 * gets a new chance. */
const choose = operation({
  label: "payers.choose",
  input: z.object({ project: z.string(), agent: z.string(), account: z.string() }),
  depends: { project: projectSlot.required, guest: guestSlot.required, whyNot, troubles },
  run: async (deps, { input: { project, agent, account } }): Promise<string | undefined> => {
    const pays = coders.some((one) => one === agent) || deps.guest.run({ input: { name: agent } });
    if (!pays) return `The agent "${agent}" has no account.`;

    const known = deps.project.settle({ input: { name: project } });
    const accounts = known.status === "success" ? known.value.accounts : [];
    if (!accounts.includes(account)) {
      return `The project "${project}" has no account "${account}". It has: ${accounts.join(", ")}.`;
    }

    deps.troubles.delete(account);
    return deps.whyNot.run({ input: { account, agent } });
  },
});

/** What the accounts on this machine can pay for, in each project. */
const offers = operation({
  label: "payers.offers",
  depends: {
    list: listSlot.required,
    free: free.required,
    guests: guestsSlot.required,
    look,
    fits,
  },
  run: async ({ list, free, guests, look, fits }): Promise<Offer[]> => {
    const here = (await guests.run()).filter(({ file }) => file !== undefined);
    const paid = [...coders, ...here.map(({ name }) => name)];
    const each = Object.entries(list.run({ input: {} })).map(async ([project, { accounts }]) => {
      const known = await Promise.all(
        accounts.map(async (account) => {
          const got = await look.settle({ input: { account } });
          return got.status === "success" ? [{ account, known: got.value }] : [];
        }),
      );
      const all = paid.map((agent) => {
        const mine = known.flat().filter(({ known }) => fits.run({ input: { known, agent } }));
        return { project, agent, accounts: mine.map(({ account }) => account) };
      });
      return [
        ...free.map((agent) => ({ project, agent, accounts: [] })),
        ...all.filter(({ accounts }) => accounts.length),
      ];
    });
    return (await Promise.all(each)).flat();
  },
});

export const payers = capsule({
  label: "payers",
  config: {
    project: projectSlot.required,
    list: listSlot.required,
    free: free.required,
    /** The agents that you bring. */
    guest: guestSlot.required,
    guests: guestsSlot.required,
    signIn: signInSlot.required,
    paused: pausedSlot.required,
    limits,
  },
  exports: { pick, choose, offers, heard },
});
