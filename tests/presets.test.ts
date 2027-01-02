import { readFile } from "node:fs/promises";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { records } from "@/records";
import { memory } from "@/stores/memory";
import type { Row } from "@/stores/slots";

import { ALONE, CREW, makeKinds, TOPICS } from "./rights";
import { makePapers } from "./world";

// The presets: what is refused at save, what a new thread gets, and that a version never changes.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const NAMED = {
  strong: { agent: "claude", model: "claude-opus-5-6" },
  second: { agent: "codex" },
  fast: { agent: "claude", model: "claude-haiku-5-5" },
};

const ROW = { rev: 1, title: "Old", agent: "script", role: "agent", at: 1 };

/** One server with these papers. Two of them can have the same ones. */
const makeServer = async (papers = makePapers(), servers = {}, old: readonly Row[] = []) => {
  const store = memory();
  const written = records({ book: papers.book });
  const around = { book: papers.book, live: store.live, list: store.list, record: written.write };
  const kinds = makeKinds(around, { guests: NAMED, servers });

  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), store, written, kinds],
  }).ready;
  closers.push(() => scope.close());
  const list = await scope.resolve(store.list);
  for (const row of old) await list.put(row);
  await scope.run(kinds.begin);
  return {
    papers,
    save: (text: string) => scope.run(kinds.save, { input: { text, by: "ann" } }),
    list: () => scope.run(kinds.list),
    show: (name: string) => scope.run(kinds.show, { input: { name } }),
    words: (preset: string, version: number, name: string, instructions?: number) =>
      scope.run(kinds.wordsFor, {
        input: { preset, version, name, project: "home", instructions },
      }),
    instruct: (text: string, project = "home") =>
      scope.run(kinds.instruct, { input: { project, text, by: "ann" } }),
    instructions: () => scope.run(kinds.instructions, { input: { project: "home" } }),
    select: (preset: string, project = "home") =>
      scope.run(kinds.select, { input: { project, preset, by: "ann" } }),
    follows: async () =>
      (await scope.run(kinds.following)).flatMap(({ project, pin }) =>
        pin ? [`${project} ${pin.preset}@${pin.version}`] : [],
      ),
    place: (more: { role?: string; agent?: string } = {}, project = "home") =>
      scope.run(kinds.placed, { input: { project, ...more } }),
    /** A thread of this project that started now, or so many migrations ago. */
    row: (id: string, state: Row["state"] = "rests", epoch = 0, project = "home") =>
      list.put({ ...ROW, id, state, epoch, project }),
    plan: (preset: string, project = "home") =>
      scope.run(kinds.planned, { input: { project, preset } }),
    migrate: (preset: string, from: string) =>
      scope.run(kinds.migrate, { input: { project: "home", preset, from, by: "ann" } }),
    ended: (epoch: number) => scope.run(kinds.ended, { input: { project: "home", epoch } }),
    seat: (preset: string, version: number, role?: string) =>
      scope.run(kinds.seatOf, { input: { pin: { preset, version }, role } }),
  };
};

type Placed = Awaited<ReturnType<Awaited<ReturnType<typeof makeServer>>["place"]>>;

const seatIn = (got: Placed) => {
  if (got.kind === "no") throw new Error(got.why);
  return got;
};

/** Two roles, with each field. */
const PAIR = `name: pair
start: lead
maxTries: 4
maxDepth: 2
roles:
  lead:
    agent: strong
    files: read
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: [ask, list, read, take]
    delegate:
      worker:
        threads: [new, own]
        delivery: [queued, immediate]
        approval: none
        maxParallel: 1
        maxTotal: 8
        timeout: none
    instructions: Lead.
  worker:
    agent: fast
    files: write
    checkBefore: fails
    skills: [any]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: [read, push]
    delegate:
      lead:
        threads: [giver]
        delivery: [immediate]
        approval: required
        maxParallel: 1
        maxTotal: 5
        timeout: none
    instructions: Work.
`;

test("a new Turnyard has five presets, and you select one for each project", async () => {
  const { list, place, select, follows, show } = await makeServer();
  expect(await list()).toEqual([
    { name: "chat", version: 1, start: "agent", roles: ["agent"] },
    { name: "project-chat", version: 1, start: "coordinator", roles: ["coordinator", "worker"] },
    { name: "mission", version: 1, start: "lead", roles: ["lead", "doer"] },
    { name: "master", version: 1, start: "master", roles: ["master"] },
    // A record starts its roles, and no message does.
    { name: "cookout", version: 1, start: undefined, roles: ["builder", "reviewer"] },
  ]);

  const no = await place();
  expect(no.kind === "no" && no.why).toBe(
    'The project "home" has no preset yet, so nothing starts there. Select one on the page "Presets", or with: turnyard project home --preset <name>. There is: chat, project-chat, mission, master, cookout.',
  );
  expect(await select("chat")).toMatchObject({ kind: "kept", pin: { version: 1 }, isNew: true });
  expect(await follows()).toEqual(["home chat@1"]);
  expect(await place()).toMatchObject({
    kind: "seat",
    agent: "script",
    role: { preset: "chat", version: 1, name: "agent", files: "write", maxTries: 5 },
  });
  expect(await place({}, "shop")).toMatchObject({ kind: "no" });
  expect(await show("none")).toBeUndefined();
  expect(await show("chat@2")).toBeUndefined();
});

test("with threads from before presets, one more says what they can do", async () => {
  const row: Row = {
    id: "old",
    rev: 1,
    title: "Old",
    project: "home",
    agent: "script",
    role: "",
    epoch: 0,
    state: "rests",
    at: 0,
  };
  const { list, seat } = await makeServer(makePapers(), {}, [row]);
  expect((await list()).map(({ name }) => name)).toContain("before-presets");
  expect((await seat("before-presets", 1))?.role).toMatchObject({
    maxDepth: 3,
    delegate: { agent: { threads: ["new", "any"], approval: "required", maxParallel: 8 } },
  });
});

test("a preset is complete: each right and each number is in the thread", async () => {
  const { save, seat, words } = await makeServer();
  expect(await save(PAIR)).toEqual({
    kind: "kept",
    pin: { preset: "pair", version: 1 },
    isNew: true,
  });

  expect(await seat("pair", 1)).toEqual({
    agent: "claude",
    model: "claude-opus-5-6",
    role: {
      preset: "pair",
      version: 1,
      name: "lead",
      files: "read",
      checkBefore: "fails",
      skills: ["any"],
      maxContext: "none",
      handoff: { limit: 40_000, maxTotal: 10 },
      tools: ["ask", "list", "read", "take"],
      maxTries: 4,
      maxDepth: 2,
      delegate: {
        worker: {
          threads: ["new", "own"],
          delivery: ["queued", "immediate"],
          approval: "none",
          maxParallel: 1,
          maxTotal: 8,
          timeout: "none",
        },
      },
      team: {
        lead: { files: "read", push: false, checkBefore: "fails" },
        worker: { files: "write", push: true, checkBefore: "fails" },
      },
    },
  });
  expect(await seat("pair", 1, "worker")).toMatchObject({ model: "claude-haiku-5-5" });
  expect(await seat("pair", 1, "boss")).toBeUndefined();
  expect(await words("pair", 1, "worker")).toBe("Work.");
});

test.each([
  ["maxTries: 4\n", "", "maxTries is missing."],
  ["maxDepth: 2\n", "", "maxDepth is missing."],
  ["        maxTotal: 8\n", "", "roles.lead.delegate.worker.maxTotal is missing."],
  ["    files: read\n", "", "roles.lead.files is missing."],
  ["        approval: none\n", "", "roles.lead.delegate.worker.approval is missing."],
  ["    checkBefore: fails\n", "", "roles.lead.checkBefore is missing."],
  ["checkBefore: fails", "checkBefore: passes", "roles.lead.checkBefore"],
  ["    skills: [any]\n", "", "roles.lead.skills is missing."],
  ["skills: [any]", 'skills: [""]', "roles.lead.skills.0"],
  ["    maxContext: none\n", "", "roles.lead.maxContext is missing."],
  ["maxContext: none", "maxContext: lots", 'it is a number of tokens, or "none"'],
  ["maxContext: none", "maxContext: 967000", "it must be less than 967000"],
  ["    handoff: { limit: 40000, maxTotal: 10 }\n", "", "roles.lead.handoff is missing."],
  [
    "handoff: { limit: 40000, maxTotal: 10 }",
    "handoff: {}",
    "roles.lead.handoff.limit is missing.",
  ],
  [
    "handoff: { limit: 40000, maxTotal: 10 }",
    "handoff: { limit: 40000 }",
    "roles.lead.handoff.maxTotal is missing.",
  ],
  ["maxContext: none", "maxContext: 40000", "it must be less than maxContext"],
  ["        timeout: none\n", "", "roles.lead.delegate.worker.timeout is missing."],
  ["timeout: none", "timeout: soon", 'it is "none", or a time such as "10m"'],
  ["maxTotal: 8", "maxTotal: 0", "roles.lead.delegate.worker.maxTotal"],
  ["maxTotal: 8", "maxTotal: 8\n        backup: x", 'there is no field "backup"'],
  ["maxParallel: 1\n        maxTotal: 8", "maxParallel: 9\n        maxTotal: 8", "is less than"],
  ["start: lead", "start: boss", 'There is no role "boss".'],
  ["start: lead", "start: worker", 'Nothing starts the role "lead".'],
  ["tools: [read, push]", "tools: [read, fly]", 'there is no "fly"'],
  ["agent: fast", "agent: pi", 'there is no agent "pi" in turnyard.json'],
  ["threads: [new, own]", "threads: [own]", 'Nothing starts the role "worker".'],
  ["threads: [new, own]", "threads: [new]", '"immediate" has no effect'],
  ["threads: [new, own]", "threads: [new, giver]", ""],
  ["maxDepth: 2", "maxDepth: 1", "roles.worker delegates at depth 1, and maxDepth is 1."],
  ["name: pair", "name: Pair Work", "name"],
  ["roles:", "roles: [", ""],
] as const)("%j as %j is refused", async (old, next, why) => {
  const { save, list } = await makeServer();
  const text = PAIR.replace(old, next);
  expect(text).not.toBe(PAIR);

  const got = await save(text);
  // This one is right: each of the two gives work to the other one.
  if (next.includes("giver")) return expect(got.kind).toBe("kept");
  expect(got).toMatchObject({ kind: "no" });
  expect(got.kind === "no" && got.why.join("\n")).toContain(why);
  expect(await list()).toHaveLength(5);
});

test.each([
  ["ttl: none, limit: 60", "ttl: none", "memory.lessons.limit is missing."],
  ["scope: role", "scope: topic", "notes"],
  ["ttl: 24h", "ttl: soon", 'memory.tries.ttl: it is "none"'],
  ["limit: 60", "limit: 0", "memory.lessons.limit"],
  ["autoRecall: false", "autoRecall: false, decay: 1", 'there is no field "decay"'],
  ["tries: write, ", "", "memory.tries: no role may read or write it, so it has no effect"],
  ["{ lessons: read, ", "{ attic: read, lessons: read, ", 'there is no bank "attic"'],
] as const)("memory with %j as %j is refused", async (old, next, why) => {
  const { save } = await makeServer();
  const text = CREW.replaceAll("agent: script", "agent: fast");
  expect((await save(text)).kind).toBe("kept");
  expect(text).toContain(old);

  const got = await save(text.replace(old, next));
  expect(got.kind === "no" && got.why.join("\n")).toContain(why);
});

test("a version from before the newer fields goes on as it was", async () => {
  const papers = makePapers();
  const first = await makeServer(papers);
  await first.save(PAIR);
  const newer = /^ +(checkBefore|skills|maxContext|handoff|timeout): .*\n/gm;
  const paper = { text: PAIR.replace(newer, ""), by: "ann", at: 1 };
  papers.all.set("preset pair@1", JSON.stringify(paper));

  const { seat, save } = await makeServer(papers);

  const { role } = (await seat("pair", 1)) ?? {};
  expect(role).toMatchObject({ files: "read", delegate: { worker: { maxTotal: 8 } } });
  expect(role?.checkBefore).toBeUndefined();
  expect(role?.skills).toBeUndefined();
  expect(role?.maxContext).toBeUndefined();
  expect(role?.handoff).toBeUndefined();
  // A new version must say them.
  const got = await save(paper.text);
  expect(got.kind === "no" && got.why).toHaveLength(10);
});

test("what you write for a project is in each thread that starts after it", async () => {
  const papers = makePapers();
  const { place, select, instruct, instructions, words } = await makeServer(papers);
  await select("chat");
  expect(await instructions()).toBeUndefined();
  expect(seatIn(await place()).role.instructions).toBeUndefined();

  expect(await instruct("")).toEqual({ kind: "kept", version: 0, isNew: false });
  expect(await instruct("Use bun.")).toEqual({ kind: "kept", version: 1, isNew: true });
  expect(await instruct("Use bun.")).toEqual({ kind: "kept", version: 1, isNew: false });
  const { role } = seatIn(await place());
  expect(role).toMatchObject({ instructions: 1 });

  await instruct("Use pnpm.");
  expect(await instructions()).toEqual({ version: 2, text: "Use pnpm." });
  // The old thread keeps its version.
  expect(await words("chat", 1, "agent", role.instructions)).toMatch(
    /project "home"[^]+Use bun\.$/,
  );
  expect(await words("chat", 1, "agent", 2)).toMatch(/Use pnpm\.$/);

  // No words: nothing comes any more.
  await instruct("");
  const own = await words("chat", 1, "agent");
  expect(await words("chat", 1, "agent", 3)).toBe(own);
  expect(await instruct("x", "moon")).toEqual({
    kind: "no",
    why: 'There is no project "moon" in turnyard.json. There is: home, shop, other, bare.',
  });
});

test("two servers that write instructions at the same time take two numbers", async () => {
  const papers = makePapers();
  const one = await makeServer(papers);
  const two = await makeServer(papers);

  const got = await Promise.all([one.instruct("One."), two.instruct("Two.")]);

  const versions = got.map((one) => (one.kind === "kept" ? one.version : 0));
  expect(versions.toSorted()).toEqual([1, 2]);
  expect((await one.instructions())?.version).toBe(2);
});

describe("defaults", () => {
  const SHORT = `name: pair
start: a
maxTries: 1
maxDepth: 2
defaults:
  role:
    agent: script
    files: read
    checkBefore: fails
    skills: [lint]
    maxContext: none
    handoff: { limit: 40000, maxTotal: 10 }
    tools: [read]
  delegate:
    threads: [new]
    delivery: [queued]
    approval: none
    maxParallel: 2
    maxTotal: 2
    timeout: 10m
roles:
  a:
    instructions: A.
    delegate:
      b: { maxTotal: 9 }
      c: {}
  b:
    tools: [take]
    instructions: B.
  c:
    instructions: C.
`;

  test("an own value takes the place of the default as a whole", async () => {
    const { save, seat } = await makeServer();
    expect((await save(SHORT)).kind).toBe("kept");
    const b = { threads: ["new"], delivery: ["queued"], approval: "none" };
    expect((await seat("pair", 1))?.role).toMatchObject({
      files: "read",
      skills: ["lint"],
      tools: ["read"],
      delegate: { b: { ...b, maxParallel: 2, maxTotal: 9, timeout: "10m" } },
    });
    // The lists do not come together.
    expect((await seat("pair", 1, "b"))?.role.tools).toEqual(["take"]);
  });

  test.each([
    ["    tools: [read]\n", "    tools: [read]\n    delegate: {}\n", "delegate"],
    ["maxTries: 1", "maxTries: 9", ""],
    ["    maxTotal: 2\n", "", "roles.a.delegate.c.maxTotal is missing."],
    ["    maxParallel: 2\n", "", "roles.a.delegate.b.maxParallel is missing."],
  ] as const)("%j as %j", async (old, next, why) => {
    const { save } = await makeServer();
    const got = await save(SHORT.replace(old, next));
    if (!why) return expect(got.kind).toBe("kept");
    expect(got.kind === "no" && got.why.join("\n")).toContain(why);
  });

  test("a default that nothing uses is a mistake", async () => {
    const { save } = await makeServer();
    const both = SHORT.replace("  a:\n", "  a:\n    tools: [list]\n").replace(
      "  c:\n",
      "  c:\n    tools: []\n",
    );
    expect(await save(both)).toEqual({ kind: "no", why: ["Nothing uses defaults.role.tools."] });
  });
});

test("a version never changes, and a project keeps the one that you selected", async () => {
  const { save, select, place, show } = await makeServer();
  await save(ALONE);
  // The same text is the same version.
  expect(await save(ALONE)).toMatchObject({ pin: { version: 1 }, isNew: false });
  const more = ALONE.replace("maxTries: 5", "maxTries: 2");
  expect(await save(more)).toMatchObject({ pin: { version: 2 }, isNew: true });

  expect((await show("team@1"))?.text).toBe(ALONE);
  expect(await show("team")).toEqual({ preset: "team", version: 2, text: more });
  await select("team@1");
  await select("team", "shop");
  expect(await place()).toMatchObject({ role: { version: 1, maxTries: 5 } });
  expect(await place({}, "shop")).toMatchObject({ role: { version: 2, maxTries: 2 } });

  // The same one again is no change. Another one is a migration, also a newer version.
  expect(await select("team@1")).toMatchObject({ kind: "kept", isNew: false });
  expect(await select("team")).toEqual({
    kind: "no",
    why: [
      expect.stringMatching(
        /^"home" follows team@1, and keeps it.*migration.*--preset team@2 --plan$/,
      ),
    ],
  });
  expect(await select("team@3", "other")).toMatchObject({ kind: "no" });
  expect(await select("team", "nowhere")).toMatchObject({ kind: "no" });
  expect(await place()).toMatchObject({ role: { version: 1 } });
});

test("you can take another role or another agent than the preset says", async () => {
  const { save, select, place } = await makeServer();
  await save(PAIR);
  await select("pair");

  expect(await place({ role: "worker", agent: "second" })).toEqual({
    kind: "seat",
    agent: "codex",
    role: expect.objectContaining({ name: "worker", files: "write" }),
  });
  expect(await place({ role: "boss" })).toMatchObject({ kind: "no" });

  // Only a machine can know this one.
  expect(await place({ agent: "pi" })).toMatchObject({ kind: "seat", agent: "pi" });
});

test.each([
  ["close: open, answered -> closed", "close: open -> closed", "", ""],
  ["reopen: answered -> open", "read: answered -> open", '"read" is a right of its own', ""],
  ["open: -> open", "open: closed -> open", "no transition creates it", ""],
  ["answer: open -> answered", "answer: open - answered", "it needs one arrow", ""],
  [
    "final: [closed]",
    "final: [closed, answered]",
    '"answered" is final, and "reopen" leaves it.',
    "",
  ],
  ["final: [closed]", "final: [closed, lost]", 'no way leads to "lost".', ""],
  [
    "reopen: answered -> open",
    "lose: answered -> lost",
    'no way leads from "lost" to a final state.',
    "",
  ],
  ["answered: { reviewer: all }", "gone: { reviewer: all }", 'the flow has no state "gone".', ""],
  [
    "answered: { reviewer: all }",
    "closed: { reviewer: all }",
    "it is final, so nobody starts there.",
    "",
  ],
  ["answered: { reviewer: all }", "answered: { boss: all }", 'there is no role "boss".', ""],
  [
    "builder: [read, comment, open, answer]",
    "builder: [comment, open, answer]",
    '"read" is missing.',
    "",
  ],
  [
    "builder: [read, comment, open, answer]",
    "builder: [read, open, fly]",
    'the flow has no transition "fly".',
    "",
  ],
  [
    "builder: [read, comment, open, answer]",
    "boss: [read, open, answer]",
    'rights: there is no role "boss".',
    'starts "builder", which has no rights here.',
  ],
  ["open: { maxTotal: 2 }", "open: {}", "rules.open.maxTotal is missing.", ""],
  [
    "open: { maxTotal: 2 }",
    "close: { maxTotal: 2 }",
    "rules.close: no agent creates a record with it",
    'an agent can create a record with "open"',
  ],
  ["open: { maxTotal: 2 }", "fly: { maxTotal: 2 }", 'rules: the flow has no transition "fly".', ""],
  ["maxTurns: 6\n", "", "maxTurns is missing.", ""],
  ["    maxParallel: 1\n", "", "roles.builder.maxParallel is missing.", ""],
  [
    "scope: project",
    "scope: project\n    maxParallel: 2",
    'only the scope "record" has more than one thread',
    "",
  ],
  ["    scope: project\n", "", "so roles.reviewer.scope is missing.", ""],
])("an entity with %j as %j says what is wrong", async (had, next, why, also) => {
  const { save } = await makeServer();
  const text = TOPICS.replace("name: team", "name: topics");
  expect(text).toContain(had);

  const got = await save(text.replace(had, next));
  const said = got.kind === "no" ? got.why.join("\n") : "";
  // The first one is right: nobody has to close an answered topic.
  expect(got.kind).toBe(why ? "no" : "kept");
  expect(said).toContain(why);
  expect(said).toContain(also);
});

test("a preset where no record starts an agent needs no limits for that", async () => {
  const { save } = await makeServer();
  const text = TOPICS.replace("name: team", "name: topics").replace(/ {4}wake:\n(?: {6}.*\n)+/, "");
  const got = await save(text);
  expect(got.kind === "no" ? got.why : []).toEqual(
    expect.arrayContaining([
      "No record starts an agent, so maxTurns has no effect.",
      "roles.reviewer.scope: no record starts this role, so it has no effect.",
    ]),
  );
});

test("new texts of the starters come once, and never over a text of yours", async () => {
  const papers = makePapers();
  const { save, show } = await makeServer(papers);
  const mine = ((await show("chat"))?.text ?? "").replace("maxTries: 5", "maxTries: 2");
  await save(mine);

  // As an older Turnyard left it.
  const paper = z.object({ text: z.string(), by: z.string(), at: z.number() });
  const old = paper.parse(JSON.parse(papers.all.get("preset mission@1") ?? ""));
  papers.all.set("preset mission@1", JSON.stringify({ ...old, text: `${old.text}# Old.\n` }));
  const { starters: _, ...rest } = JSON.parse(papers.all.get("presets") ?? "{}");
  papers.all.set("presets", JSON.stringify(rest));

  const [one, two] = await Promise.all([makeServer(papers), makeServer(papers)]);
  const names = async (server: typeof one) =>
    (await server.list()).map(({ name, version }) => `${name}@${version}`);
  expect(await names(one)).toEqual([
    "chat@2",
    "project-chat@1",
    "mission@2",
    "master@1",
    "cookout@1",
  ]);
  expect(await names(two)).toEqual(await names(one));
  expect((await one.show("mission"))?.text).toBe(old.text);
  expect((await one.show("chat"))?.text).toBe(mine);
});

test("two servers that save at the same time take two numbers", async () => {
  const papers = makePapers();
  const [one, two] = [await makeServer(papers), await makeServer(papers)];
  const got = await Promise.all([one.save(ALONE), two.save(ALONE.replace("5", "2"))]);
  expect(
    got.flatMap((kept) => (kept.kind === "kept" ? [kept.pin.version] : [])).toSorted(),
  ).toEqual([1, 2]);

  const latest = await two.show("team");
  expect(latest?.version).toBe(2);
  expect(await one.show("team")).toEqual(latest);
});

test("two servers that select at the same time: the first one counts on both", async () => {
  const papers = makePapers();
  const [one, two] = [await makeServer(papers), await makeServer(papers)];
  const got = await Promise.all([one.select("chat"), two.select("mission")]);

  expect(got.map(({ kind }) => kind).toSorted()).toEqual(["kept", "no"]);
  expect(await one.follows()).toHaveLength(1);
  expect(await two.follows()).toEqual(await one.follows());
});

test("a project moves to another preset as a whole, and its threads end", async () => {
  const { select, plan, migrate, ended, place, row, follows } = await makeServer();
  await select("chat");
  await row("a");
  await row("b");
  await row("c", "rests", 0, "shop");

  expect(await plan("mission")).toEqual({
    kind: "plan",
    plan: {
      project: "home",
      from: "chat@1",
      to: "mission@1",
      ends: 2,
      open: [],
      records: [],
      memory: [],
      places: ["decided", "deadEnds"],
      look: [],
    },
  });
  expect(await follows()).toEqual(["home chat@1"]);
  expect(await ended(0)).toBeUndefined();

  expect(await migrate("mission", "chat@1")).toMatchObject({ kind: "done", plan: { ends: 2 } });
  expect(await follows()).toEqual(["home mission@1"]);
  expect(await ended(0)).toBe("mission@1");
  expect(await place()).toMatchObject({ role: { preset: "mission", epoch: 1 } });

  // Back again is one more move. The first threads stay ended, and count no more.
  await row("d", "rests", 1);
  expect(await migrate("chat", "mission@1")).toMatchObject({ kind: "done", plan: { ends: 1 } });
  expect(await ended(1)).toBe("chat@1");
  expect(await ended(0)).toBe("chat@1");
  expect(await ended(2)).toBeUndefined();
});

test.each(["before", "after"])(
  "a stop %s the write leaves the project on one preset",
  async (when) => {
    const papers = makePapers();
    const { select, migrate, follows } = await makeServer(papers);
    await select("chat");

    // The answer of the store gets lost.
    let isCut = true;
    const book = resource({
      label: "test.cutBook",
      depends: { book: papers.book },
      factory: ({ book }) => ({
        read: book.read,
        write: async (paper: Parameters<typeof book.write>[0]) => {
          if (!isCut || paper.name !== "presets") return book.write(paper);
          isCut = false;
          if (when === "after") await book.write(paper);
          throw new Error("cut");
        },
      }),
    });
    const cut = await makeServer({ all: papers.all, book });
    await expect(cut.migrate("mission", "chat@1")).rejects.toThrow("cut");

    // You say it again on another server.
    const again = await migrate("mission", "chat@1");
    const was = when === "after" ? '"home" follows mission@1 already.' : undefined;
    expect(again).toMatchObject(was ? { kind: "no", why: [was] } : { kind: "done" });
    expect(await follows()).toEqual(["home mission@1"]);
  },
);

test("a project does not move while a thread is open", async () => {
  const { select, plan, migrate, row, follows } = await makeServer();
  await select("chat");
  await row("a");
  await row("b", "needs you");
  await row("c", "waits");

  expect(await plan("mission")).toMatchObject({
    plan: {
      ends: 3,
      open: expect.arrayContaining([{ id: "b", title: "Old", state: "needs you" }]),
    },
  });
  expect(await migrate("mission", "chat@1")).toEqual({
    kind: "no",
    why: expect.arrayContaining(["These threads are not over yet:", "b: needs you", "c: waits"]),
  });
  expect(await follows()).toEqual(["home chat@1"]);
});

test("a move says why not", async () => {
  const { select, plan, migrate } = await makeServer();
  const none = 'There is no project "home" that follows a preset.';
  expect(await plan("chat")).toEqual({ kind: "no", why: [none] });

  await select("chat");
  const same = '"home" follows chat@1 already.';
  expect(await plan("chat")).toEqual({ kind: "no", why: [same] });
  expect(await plan("nothing")).toMatchObject({
    why: [expect.stringContaining('There is no preset "nothing". There is: chat,')],
  });
  expect(await migrate("nothing", "chat@1")).toMatchObject({ kind: "no" });

  // The plan was for another one.
  expect(await migrate("mission", "chat@2")).toEqual({
    kind: "no",
    why: ['"home" does not follow chat@2 any more. Look at a new plan.'],
  });
});

test("two servers that move a project at the same time: the first one counts on both", async () => {
  const papers = makePapers();
  const [one, two] = [await makeServer(papers), await makeServer(papers)];
  await one.select("chat");
  const got = await Promise.all([
    one.migrate("mission", "chat@1"),
    two.migrate("project-chat", "chat@1"),
  ]);

  expect(got.map(({ kind }) => kind).toSorted()).toEqual(["done", "no"]);
  expect(await two.follows()).toEqual(await one.follows());
  expect(await one.ended(1)).toBeUndefined();
});

test.each(["mission", "omp", "pi-subagents"])("the example %s is complete", async (name) => {
  const { save, seat } = await makeServer();
  const text = await readFile(`docs/presets/${name}.yaml`, "utf8");
  const got = await save(text);
  expect(got.kind === "no" ? got.why : []).toEqual([]);

  const pin = got.kind === "kept" ? got.pin : { preset: "", version: 0 };
  expect((await seat(pin.preset, pin.version))?.role.maxTries).toBeGreaterThan(0);
});

test("the tools of a server count by its name", async () => {
  const { save, show } = await makeServer(makePapers(), { tracker: {} });
  expect((await show("chat"))?.text).toContain("push, tracker]");
  expect((await save(ALONE.replace("push]", "tracker]"))).kind).toBe("kept");
});
