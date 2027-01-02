import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { bookSlot, listSlot, liveSlot } from "@/stores/slots";

import { entitiesOf, modelOf } from "./flow";
import { check, yamlTag } from "./form";
import { instruct, instructionsOf, newestOf, wordsFor } from "./instructions";
import { load, textOf } from "./load";
import { forget, forgetThreads, memoriesOf, recall } from "./memory";
import { ended, migrate, planned } from "./migration";
import {
  addPaper,
  changeIndex,
  followed,
  type Index,
  index,
  lastOf,
  named,
  noProject,
  pinOf,
  projects,
} from "./papers";
import { type Model, type Pin, pinShape, type Preset, type Rights, type Seat } from "./shapes";
import { SINCE, STARTERS, startersOf } from "./starters";
import { summaryAt } from "./windows";

// The presets of all servers. Each version is a paper of its own, and it never changes.

/** Agents of `turnyard.json` that are one of the others, with a model. */
const aliases = tag<Readonly<Record<string, { agent: string; model?: string | undefined }>>>({
  label: "presets.aliases",
});

/** All names that a role can have as its agent. */
const agents = tag<readonly string[]>({ label: "presets.agents" });

/** Our own agent with other models, and the tokens that fit in each one. */
const loops = tag<
  Readonly<Record<string, { model?: string | undefined; context?: number | undefined }>>
>({ label: "presets.loops" });

/** The servers of other people, by their names. */
const servers = tag<readonly string[]>({ label: "presets.servers" });

/** The agent of the presets that come with Turnyard. */
const usual = tag<string>({ label: "presets.usual" });

export type Kept =
  | { readonly kind: "kept"; readonly pin: Pin; readonly isNew: boolean }
  | { readonly kind: "no"; readonly why: readonly string[] };

/** The agents that nobody brought here. */
const strangers = operation({
  label: "presets.strangers",
  input: z.custom<Preset>(),
  depends: { agents: agents.required },
  run: ({ agents }, { input: { roles } }) =>
    Object.entries(roles)
      .filter(([, role]) => !agents.includes(role.agent))
      .map(
        ([name, role]) =>
          `roles.${name}.agent: there is no agent "${role.agent}" in turnyard.json. There is: ${agents.join(", ")}.`,
      ),
});

/** The roles whose session gets a summary before they hand off. */
const tooLate = operation({
  label: "presets.tooLate",
  input: z.custom<Preset>(),
  depends: { aliases: aliases.required, loops: loops.required, summaryAt },
  run: ({ aliases, loops, summaryAt }, { input: { roles } }) =>
    Object.entries(roles).flatMap(([name, { agent, maxContext }]) => {
      const own = Object.hasOwn(loops, agent) ? { ...loops[agent], agent: "loop" } : { agent };
      const input = Object.hasOwn(aliases, agent) ? { ...own, ...aliases[agent] } : own;
      const at = summaryAt.run({ input });
      if (at === undefined || typeof maxContext !== "number" || maxContext < at) return [];
      return [
        `roles.${name}.maxContext: it must be less than ${at}. There the agent "${agent}" makes a summary by itself.`,
      ];
    }),
});

/** Writes the next version down. */
const keep = operation({
  label: "presets.keep",
  input: z.object({ name: z.string(), text: z.string(), by: z.string(), after: z.number() }),
  depends: { addPaper, changeIndex },
  run: async (
    { addPaper, changeIndex },
    { input: { name, text, by, after }, clock },
  ): Promise<Pin> => {
    const paper = JSON.stringify({ text, by, at: clock.currentTimeMillis() });
    const version = await addPaper.run({ input: { name: `preset ${name}`, after, paper } });

    const change = (had: Index): Index => {
      const last = Math.max(version, had.last[name] ?? 0);
      return { ...had, last: { ...had.last, [name]: last } };
    };
    await changeIndex.run({ input: { change } });
    return { preset: name, version };
  },
});

/** Saves a preset as its next version. The same text again is the same version. */
const save = operation({
  label: "presets.save",
  input: z.object({ text: z.string(), by: z.string() }),
  depends: {
    check,
    servers: servers.required,
    strangers,
    tooLate,
    pinOf,
    textOf,
    keep,
    record: recordSlot.required,
  },
  run: async (deps, { input: { text, by } }): Promise<Kept> => {
    const { check, servers, strangers, tooLate, pinOf, textOf, keep, record } = deps;
    const got = check.run({ input: { text, servers: [...servers] } });
    if (got.kind === "no") return got;
    const why = [...strangers.run({ input: got.preset }), ...tooLate.run({ input: got.preset })];
    if (why.length) return { kind: "no", why };

    const { name } = got.preset;
    const had = await pinOf.run({ input: { name } });
    if (had && (await textOf.run({ input: had }))?.text === text) {
      return { kind: "kept", pin: had, isNew: false };
    }

    const pin = await keep.run({ input: { name, text, by, after: had?.version ?? 0 } });
    const what = `preset ${name}@${pin.version} saved`;
    await record.run({ input: { fact: { kind: "rule", what, by } } });
    return { kind: "kept", pin, isNew: true };
  },
});

/** Each preset with its last version, its roles. */
export type Shown = {
  readonly name: string;
  readonly version: number;
  /** None: its work starts with records. */
  readonly start?: string | undefined;
  readonly roles: readonly string[];
};

const list = operation({
  label: "presets.list",
  depends: { index, load },
  run: async ({ index, load }): Promise<readonly Shown[]> => {
    const { last } = await index.run();
    return Promise.all(
      Object.entries(last).map(async ([name, version]) => {
        const { start, roles } = await load.run({ input: { preset: name, version } });
        return { name, version, start, roles: Object.keys(roles) };
      }),
    );
  },
});

/** The text of one version, as you wrote it. */
const show = operation({
  label: "presets.show",
  input: z.object({ name: z.string() }),
  depends: { pinOf, textOf },
  run: async ({ pinOf, textOf }, { input }): Promise<(Pin & { text: string }) | undefined> => {
    const pin = await pinOf.run({ input });
    const paper = pin && (await textOf.run({ input: pin }));
    return paper && { ...pin, text: paper.text };
  },
});

/** An agent by its name: the program, and the model that goes with the name. */
const agentOf = operation({
  label: "presets.agentOf",
  input: z.object({ name: z.string() }),
  depends: { aliases: aliases.required },
  run: ({ aliases }, { input: { name } }): { agent: string; model?: string | undefined } =>
    Object.hasOwn(aliases, name)
      ? { ...aliases[name], agent: aliases[name]?.agent ?? name }
      : { agent: name },
});

/** The banks that a role may use, with their rules. */
const banksOf = operation({
  label: "presets.banksOf",
  input: z.object({
    role: z.custom<Preset["roles"][string]>(),
    memory: z.optional(z.custom<Preset["memory"]>()),
  }),
  run: (_, { input: { role, memory = {} } }): Rights["memory"] => {
    const all = Object.entries(role.memory ?? {}).flatMap(([bank, may]) => {
      const rule = memory[bank];
      return rule ? [[bank, { ...rule, may }] as const] : [];
    });
    return all.length ? Object.fromEntries(all) : undefined;
  },
});

/** What each role may do, in short. */
const teamOf = operation({
  label: "presets.teamOf",
  input: z.object({ roles: z.custom<Preset["roles"]>() }),
  run: (_, { input: { roles } }): Rights["team"] =>
    Object.fromEntries(
      Object.entries(roles).map(([name, { files, tools, checkBefore }]) => [
        name,
        { files, push: tools.includes("push"), checkBefore },
      ]),
    ),
});

/** All that a thread keeps of a role. None: the preset has no such role. */
const seatOf = operation({
  label: "presets.seatOf",
  input: z.object({ pin: pinShape, role: z.optional(z.string()) }),
  depends: { load, banksOf, agentOf, teamOf, entitiesOf },
  run: async (deps, { input: { pin, role } }): Promise<Seat | undefined> => {
    const { load, banksOf, agentOf, teamOf, entitiesOf } = deps;
    const whole = await load.run({ input: pin });
    const { roles, start, maxTries, maxDepth, memory } = whole;
    const name = role ?? start ?? "";
    const one = Object.hasOwn(roles, name) ? roles[name] : undefined;
    if (!one) return undefined;

    const {
      agent,
      instructions: _text,
      memory: _banks,
      scope: _scope,
      maxParallel: _many,
      ...may
    } = one;
    const { preset, version, epoch, instructions } = pin;
    const rights: Rights = {
      preset,
      version,
      epoch,
      instructions,
      name,
      ...may,
      maxTries,
      maxDepth,
      memory: banksOf.run({ input: { role: one, memory } }),
      entities: entitiesOf.run({ input: { preset: whole, role: name } }),
      team: teamOf.run({ input: { roles } }),
    };
    return { role: rights, ...agentOf.run({ input: { name: agent } }) };
  },
});

/** Each project, and what it follows. */
export type Following = {
  readonly project: string;
  readonly pin?: Pin | undefined;
  /** The role that a message starts. None: its work starts with a record, or it follows no preset. */
  readonly start?: string | undefined;
};

const following = operation({
  label: "presets.following",
  depends: { named, followed, load },
  run: async ({ named, followed, load }): Promise<readonly Following[]> =>
    Promise.all(
      named.run().map(async (project) => {
        const pin = await followed.run({ input: { project } });
        const { start } = pin ? await load.run({ input: pin }) : {};
        return { project, pin, start };
      }),
    ),
});

/** Why a project cannot take this one. */
const notNew = operation({
  label: "presets.notNew",
  input: z.object({ project: z.string(), had: pinShape, pin: pinShape }),
  run: (_, { input: { project, had, pin } }) =>
    had.preset === pin.preset && had.version === pin.version
      ? undefined
      : `"${project}" follows ${had.preset}@${had.version}, and keeps it: its threads and their work belong to these roles. A change is a migration of the whole project. See its plan first, on the page "Presets" or with: turnyard project ${project} --preset ${pin.preset}@${pin.version} --plan`,
});

/** A person selects what a project follows. That happens once, because all its work belongs to it. Another
 * one is a migration. */
const select = operation({
  label: "presets.select",
  input: z.object({ project: z.string(), preset: z.string(), by: z.string() }),
  depends: {
    noProject,
    list: lastOf,
    pinOf,
    followed,
    notNew,
    changeIndex,
    record: recordSlot.required,
  },
  run: async (deps, { input: { project, preset, by } }): Promise<Kept> => {
    const { noProject, list, pinOf, followed, notNew, changeIndex, record } = deps;
    const lost = noProject.run({ input: { project } });
    if (lost !== undefined) return { kind: "no", why: [lost] };
    const pin = await pinOf.run({ input: { name: preset } });
    if (!pin) {
      return {
        kind: "no",
        why: [`There is no preset "${preset}". There is: ${await list.run()}.`],
      };
    }

    // Two can select at the same time. The first one counts.
    const first = await followed.run({ input: { project } });
    const change = (had: Index): Index => ({
      ...had,
      follows: { [project]: pin, ...had.follows },
    });
    if (!first) await changeIndex.run({ input: { change } });
    const had = (await followed.run({ input: { project } })) ?? pin;
    const why = notNew.run({ input: { project, had, pin } });
    if (why !== undefined) return { kind: "no", why: [why] };

    const what = `project ${project} follows ${pin.preset}@${pin.version}`;
    if (!first) await record.run({ input: { fact: { kind: "rule", what, by } } });
    return { kind: "kept", pin, isNew: !first };
  },
});

/** The place of a new thread, in the preset that its project follows. */
const placed = operation({
  label: "presets.placed",
  input: z.object({
    project: z.string(),
    role: z.optional(z.string()),
    /** A person can take another agent than the one of the role, also one that only a machine knows.
     * With no such machine, the thread waits and says it. */
    agent: z.optional(z.string()),
  }),
  depends: { list: lastOf, followed, newestOf, seatOf, agentOf },
  run: async (
    { list, followed, newestOf, seatOf, agentOf },
    { input: { project, role, agent } },
  ): Promise<(Seat & { kind: "seat" }) | { kind: "no"; why: string }> => {
    const pin = await followed.run({ input: { project } });
    if (!pin) {
      const why = `The project "${project}" has no preset yet, so nothing starts there. Select one on the page "Presets", or with: turnyard project ${project} --preset <name>. There is: ${await list.run()}.`;
      return { kind: "no", why };
    }

    const instructions = (await newestOf.run({ input: { project } })) || undefined;
    const seat = await seatOf.run({ input: { pin: { ...pin, instructions }, role } });
    if (!seat) {
      const why =
        role === undefined
          ? `The preset "${pin.preset}" has no role that a message starts. Its work starts with a record: on the page Records, or with "turnyard entity ${project}". Or name a role.`
          : `The preset "${pin.preset}" has no role "${role}".`;
      return { kind: "no", why };
    }
    if (agent === undefined) return { kind: "seat", ...seat };
    return { kind: "seat", role: seat.role, ...agentOf.run({ input: { name: agent } }) };
  },
});

/** The rules for the records of a project. None: it follows no preset. */
const model = operation({
  label: "presets.model",
  input: z.object({ project: z.string() }),
  depends: { followed, load, modelOf },
  run: async ({ followed, load, modelOf }, { input }): Promise<Model | undefined> => {
    const pin = await followed.run({ input });
    return pin && modelOf.run({ input: { preset: await load.run({ input: pin }), pin } });
  },
});

/** The starters, and for threads from before presets the one that says what they could do until now. */
const firstOf = operation({
  label: "presets.firstOf",
  depends: {
    startersOf,
    usual: usual.required,
    servers: servers.required,
    list: listSlot.required,
  },
  run: async ({ startersOf, usual, servers, list }) => {
    const old = (await list.find({})).length > 0;
    return startersOf.run({ input: { agent: usual, servers: [...servers], old } });
  },
});

/** Writes a starter down as the next version. A text that is yours stays the last one, and so does one that
 * is the same. */
/** You took this starter away, or this Turnyard never needed it. One that came after its starters is new. */
const isAway = operation({
  label: "presets.isAway",
  input: z.object({ name: z.string(), had: z.custom<Index>() }),
  run: (_, { input: { name, had } }) =>
    had.begun === true && (had.starters ?? 1) >= (SINCE.get(name) ?? 1),
});

const bring = operation({
  label: "presets.bring",
  input: z.object({ name: z.string(), text: z.string(), had: z.custom<Index>() }),
  depends: { textOf, isAway, book: bookSlot.required },
  run: async ({ textOf, isAway, book }, { input: { name, text, had }, clock }) => {
    const version = new Map(Object.entries(had.last)).get(name) ?? 0;
    if (version === 0 && isAway.run({ input: { name, had } })) return undefined;
    const old = version ? await textOf.run({ input: { preset: name, version } }) : undefined;
    if (old && (old.by !== "turnyard" || old.text === text)) return undefined;

    // Another server can begin at the same time. The first paper stays, and both name the same one.
    const next = version + 1;
    const paper = JSON.stringify({ text, by: "turnyard", at: clock.currentTimeMillis() });
    await book.write({ name: `preset ${name}@${next}`, was: undefined, text: paper });
    return [name, next] as const;
  },
});

/** Brings the presets that come with Turnyard, and later each change of them once. A project keeps the
 * version that it follows. */
const begin = operation({
  label: "presets.begin",
  depends: { index, firstOf, bring, changeIndex },
  run: async ({ index, firstOf, bring, changeIndex }) => {
    const had = await index.run();
    const last = had.starters ?? (had.begun ? 1 : 0);
    if (last >= STARTERS) return;

    const all = await firstOf.run();
    const ones = await Promise.all(
      all.map(({ name, text }) => bring.run({ input: { name, text, had } })),
    );
    const change = (now: Index): Index => {
      const news = ones.flatMap((one) =>
        one ? [[one[0], Math.max(one[1], now.last[one[0]] ?? 0)] as const] : [],
      );
      return {
        ...now,
        begun: true,
        starters: STARTERS,
        last: { ...now.last, ...Object.fromEntries(news) },
      };
    };
    await changeIndex.run({ input: { change } });
  },
});

export const presets = capsule({
  label: "presets",
  config: {
    book: bookSlot.required,
    live: liveSlot.required,
    list: listSlot.required,
    record: recordSlot.required,
    yaml: yamlTag.required,
    aliases: aliases.required,
    /** Our own agent with other models. */
    loops: loops.required,
    agents: agents.required,
    servers: servers.required,
    projects: projects.required,
    usual: usual.required,
  },
  exports: {
    begin,
    save,
    list,
    show,
    select,
    following,
    planned,
    migrate,
    ended,
    placed,
    seatOf,
    model,
    wordsFor,
    recall,
    memories: memoriesOf,
    forget,
    forgetThreads,
    instruct,
    instructions: instructionsOf,
  },
});
