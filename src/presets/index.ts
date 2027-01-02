import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { changePaper } from "@/stores/book";
import { bookSlot, listSlot, liveSlot } from "@/stores/slots";
import { tellAll } from "@/thread/hint";

import { check, parse, yamlTag } from "./form";
import { type Pin, pinShape, type Preset, type Rights, type Seat } from "./shapes";
import { startersOf } from "./starters";

// The presets of all servers. Each version is a paper of its own, and it never changes. One more paper has
// the last version of each one, and the one version that each project follows.

const indexShape = z.object({
  /** The starters came already. So one that you take away stays away. */
  begun: z.optional(z.boolean()),
  /** The last version of each one. */
  last: z.record(z.string(), z.int()),
  /** The version that a project follows, by the name of the project. A person selected it, once. */
  follows: z.optional(z.record(z.string(), pinShape)),
});

type Index = z.infer<typeof indexShape>;

const paperShape = z.object({ text: z.string(), by: z.string(), at: z.number() });

/** Agents of `turnyard.json` that are one of the others, with a model. */
const aliases = tag<Readonly<Record<string, { agent: string; model?: string | undefined }>>>({
  label: "presets.aliases",
});

/** All names that a role can have as its agent. */
const agents = tag<readonly string[]>({ label: "presets.agents" });

/** The servers of other people, by their names. */
const servers = tag<readonly string[]>({ label: "presets.servers" });

/** The projects of `turnyard.json`. */
const projects = tag<readonly string[]>({ label: "presets.projects" });

/** The agent of the presets that come with Turnyard. */
const usual = tag<string>({ label: "presets.usual" });

const indexOf = operation({
  label: "presets.indexOf",
  input: z.object({ text: z.optional(z.string()) }),
  run: (_, { input: { text } }): Index =>
    text === undefined ? { last: {} } : indexShape.parse(JSON.parse(text)),
});

const index = operation({
  label: "presets.index",
  depends: { book: bookSlot.required, indexOf },
  run: async ({ book, indexOf }) => indexOf.run({ input: { text: await book.read("presets") } }),
});

/** Changes the paper with the last versions. Each page hears of it. */
const changeIndex = operation({
  label: "presets.changeIndex",
  input: z.object({ change: z.custom<(had: Index) => Index>() }),
  depends: { changePaper, indexOf, tellAll },
  run: async ({ changePaper, indexOf, tellAll }, { input: { change } }) => {
    const next = (text?: string) => JSON.stringify(change(indexOf.run({ input: { text } })));
    await changePaper.run({ input: { name: "presets", change: next } });
    await tellAll.run({ input: { kind: "presets" } });
  },
});

const textOf = operation({
  label: "presets.textOf",
  input: pinShape,
  depends: { book: bookSlot.required },
  run: async ({ book }, { input: { preset, version } }) => {
    const paper = await book.read(`preset ${preset}@${version}`);
    return paper === undefined ? undefined : paperShape.parse(JSON.parse(paper));
  },
});

/** The ones that this server read already. They never change. */
const known = resource({ label: "presets.known", factory: () => new Map<string, Preset>() });

/** One version, ready to use. */
const load = operation({
  label: "presets.load",
  input: pinShape,
  depends: { known, textOf, parse },
  run: async ({ known, textOf, parse }, { input }): Promise<Preset> => {
    const name = `${input.preset}@${input.version}`;
    const had = known.get(name);
    if (had) return had;

    const paper = await textOf.run({ input });
    if (!paper) throw new Error(`There is no preset "${name}".`);
    const got = parse.run({ input: { text: paper.text } });
    if (got.kind === "no") throw new Error(`The preset "${name}" is broken: ${got.why.join(" ")}`);
    known.set(name, got.preset);
    return got.preset;
  },
});

const NAMED = /^([a-z][a-z0-9-]*)(?:@(\d+))?$/;

/** "mission" is its last version, and "mission@2" the second one. None: it is not there. */
const pinOf = operation({
  label: "presets.pinOf",
  input: z.object({ name: z.string() }),
  depends: { index },
  run: async ({ index }, { input: { name } }): Promise<Pin | undefined> => {
    const [, preset = "", given] = name.match(NAMED) ?? [];
    const { last } = await index.run();
    const newest = new Map(Object.entries(last)).get(preset) ?? 0;

    const version = Number(given ?? newest);
    return version >= 1 && version <= newest ? { preset, version } : undefined;
  },
});

/** All names, for a person. */
const lastOf = operation({
  label: "presets.lastOf",
  depends: { index },
  run: async ({ index }) => Object.keys((await index.run()).last).join(", "),
});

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

/** Writes the next version down. Another one can take the same number first: then it takes the one
 * after it. */
const keep = operation({
  label: "presets.keep",
  input: z.object({ name: z.string(), text: z.string(), by: z.string(), after: z.number() }),
  depends: { book: bookSlot.required, changeIndex },
  run: async ({ book, changeIndex }, { input: { name, text, by, after }, clock }): Promise<Pin> => {
    const paper = JSON.stringify({ text, by, at: clock.currentTimeMillis() });
    let version = after + 1;
    while (
      !(await book.write({ name: `preset ${name}@${version}`, was: undefined, text: paper }))
    ) {
      version += 1;
    }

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
    pinOf,
    textOf,
    keep,
    record: recordSlot.required,
  },
  run: async (deps, { input: { text, by } }): Promise<Kept> => {
    const { check, servers, strangers, pinOf, textOf, keep, record } = deps;
    const got = check.run({ input: { text, servers: [...servers] } });
    if (got.kind === "no") return got;
    const why = strangers.run({ input: got.preset });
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
  readonly start: string;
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

/** All that a thread keeps of a role. None: the preset has no such role. */
const seatOf = operation({
  label: "presets.seatOf",
  input: z.object({ pin: pinShape, role: z.optional(z.string()) }),
  depends: { load, agentOf },
  run: async ({ load, agentOf }, { input: { pin, role } }): Promise<Seat | undefined> => {
    const { roles, start, maxTries, maxDepth } = await load.run({ input: pin });
    const name = role ?? start;
    const one = Object.hasOwn(roles, name) ? roles[name] : undefined;
    if (!one) return undefined;

    const { files, tools, delegate, agent } = one;
    const { preset, version } = pin;
    const rights: Rights = { preset, version, name, files, tools, delegate, maxTries, maxDepth };
    return { role: rights, ...agentOf.run({ input: { name: agent } }) };
  },
});

/** What the agent of a role reads. */
const wordsFor = operation({
  label: "presets.wordsFor",
  input: z.extend(pinShape, { name: z.string() }),
  depends: { load },
  run: async ({ load }, { input }) =>
    (await load.run({ input })).roles[input.name]?.instructions ?? "",
});

/** What a project follows. None: nobody selected it yet. */
const followed = operation({
  label: "presets.followed",
  input: z.object({ project: z.string() }),
  depends: { index },
  run: async ({ index }, { input: { project } }) =>
    new Map(Object.entries((await index.run()).follows ?? {})).get(project),
});

/** With no settings, there is one project: a thread is in it when nobody names another one. */
const named = operation({
  label: "presets.named",
  depends: { projects: projects.required },
  run: ({ projects }) => (projects.length ? projects : ["home"]),
});

/** Each project, and what it follows. */
export type Following = { readonly project: string; readonly pin?: Pin | undefined };

const following = operation({
  label: "presets.following",
  depends: { named, followed },
  run: async ({ named, followed }): Promise<readonly Following[]> =>
    Promise.all(
      named.run().map(async (project) => ({
        project,
        pin: await followed.run({ input: { project } }),
      })),
    ),
});

/** Why a project cannot take this one. */
const notNew = operation({
  label: "presets.notNew",
  input: z.object({ project: z.string(), had: pinShape, pin: pinShape }),
  run: (_, { input: { project, had, pin } }) =>
    had.preset === pin.preset && had.version === pin.version
      ? undefined
      : `"${project}" follows ${had.preset}@${had.version}, and keeps it: its threads and their work belong to these roles. A change is a migration of the whole project, and Turnyard has none yet.`,
});

/** A person selects what a project follows. That happens once, because all its work belongs to it. */
const select = operation({
  label: "presets.select",
  input: z.object({ project: z.string(), preset: z.string(), by: z.string() }),
  depends: {
    named,
    list: lastOf,
    pinOf,
    followed,
    notNew,
    changeIndex,
    record: recordSlot.required,
  },
  run: async (deps, { input: { project, preset, by } }): Promise<Kept> => {
    const { named, list, pinOf, followed, notNew, changeIndex, record } = deps;
    const projects = named.run();
    if (!projects.includes(project)) {
      const why = `There is no project "${project}" in turnyard.json. There is: ${projects.join(", ")}.`;
      return { kind: "no", why: [why] };
    }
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
  depends: { list: lastOf, followed, seatOf, agentOf },
  run: async (
    { list, followed, seatOf, agentOf },
    { input: { project, role, agent } },
  ): Promise<(Seat & { kind: "seat" }) | { kind: "no"; why: string }> => {
    const pin = await followed.run({ input: { project } });
    if (!pin) {
      const why = `The project "${project}" has no preset yet, so nothing starts there. Select one on the page "Presets", or with: turnyard project ${project} --preset <name>. There is: ${await list.run()}.`;
      return { kind: "no", why };
    }

    const seat = await seatOf.run({ input: { pin, role } });
    if (!seat) return { kind: "no", why: `The preset "${pin.preset}" has no role "${role}".` };
    if (agent === undefined) return { kind: "seat", ...seat };
    return { kind: "seat", role: seat.role, ...agentOf.run({ input: { name: agent } }) };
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

/** Brings the presets that come with Turnyard, once in the life of its stores. */
const begin = operation({
  label: "presets.begin",
  depends: { index, firstOf, book: bookSlot.required, changeIndex },
  run: async ({ index, firstOf, book, changeIndex }, { clock }) => {
    if ((await index.run()).begun) return;

    // Another server can begin at the same time. The first paper stays, and both name the same one.
    const all = await firstOf.run();
    for (const { name, text } of all) {
      const paper = JSON.stringify({ text, by: "turnyard", at: clock.currentTimeMillis() });
      await book.write({ name: `preset ${name}@1`, was: undefined, text: paper });
    }

    const ones = Object.fromEntries(all.map(({ name }) => [name, 1]));
    const change = (had: Index): Index => ({
      ...had,
      begun: true,
      last: { ...ones, ...had.last },
    });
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
    agents: agents.required,
    servers: servers.required,
    projects: projects.required,
    usual: usual.required,
  },
  exports: { begin, save, list, show, select, following, placed, seatOf, wordsFor },
});
