import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";

import { serve, ws } from "@tinkered/bun";
import { exits } from "@tinkered/cli/test";
import { type Clock, createScope, operation, type Resource, type Scope } from "@tinkered/core";

import { acp } from "@/agents/acp";
import { claude } from "@/agents/claude";
import { kit } from "@/agents/claude/kit";
import { codex } from "@/agents/codex";
import { codexPlan } from "@/agents/codex/plan";
import { codexProgram } from "@/agents/codex/program";
import { command } from "@/agents/command";
import { npm } from "@/agents/npm";
import { push } from "@/agents/push";
import { script } from "@/agents/script";
import { alarms } from "@/alarms";
import { entities } from "@/entities";
import { host } from "@/host";
import { accounts } from "@/host/accounts";
import { bases } from "@/host/bases";
import { boxes } from "@/host/boxes";
import { bwrap } from "@/host/bwrap";
import { clear } from "@/host/clear";
import { copies } from "@/host/copies";
import { docker } from "@/host/docker";
import { folders } from "@/host/folders";
import { gate } from "@/host/gate";
import { guests, guestsShape } from "@/host/guests";
import { models } from "@/host/models";
import { outlet } from "@/host/outlet";
import { packStore } from "@/host/pack-store";
import { packs } from "@/host/packs";
import { payers } from "@/host/payers";
import { probe } from "@/host/probe";
import { type Project, projects, projectShape } from "@/host/projects";
import { remote } from "@/host/remote";
import { saves } from "@/host/saves";
import { tools } from "@/host/tools";
import { vault } from "@/host/vault";
import { wishes } from "@/host/wishes";
import { linkGate } from "@/link/gate";
import { linkGit } from "@/link/git";
import { hub } from "@/link/hub";
import { joins } from "@/link/joins";
import { linkServer } from "@/link/server";
import { mediator } from "@/mediator";
import { keys } from "@/mediator/keys";
import { serversShape } from "@/mediator/shapes";
import { numbers } from "@/numbers";
import { days } from "@/numbers/days";
import { page } from "@/page";
import { desk } from "@/page/desk";
import { pauses } from "@/pauses";
import type { Recall } from "@/presets/shapes";
import { records } from "@/records";
import { acts } from "@/restore/acts";
import { lastRestore } from "@/restore/last";
import { seal } from "@/seal";
import { sealedBook } from "@/seal/book";
import { secrets as chestOf } from "@/secrets";
import type { Wire } from "@/secrets/out";
import { memory } from "@/stores/memory";
import { openStores } from "@/stores/open";
import { papers } from "@/stores/papers";
import { shelf } from "@/stores/shelf";
import type { Book, Row } from "@/stores/slots";
import { sqlite } from "@/stores/sqlite";
import { api } from "@/surfaces/api";
import { bridge } from "@/surfaces/bridge";
import { cli } from "@/surfaces/cli";
import { files } from "@/surfaces/files";
import { github } from "@/surfaces/github";
import { messages } from "@/surfaces/messages";
import { pageDoor } from "@/surfaces/page-door";
import { paste } from "@/surfaces/paste";
import { phones } from "@/surfaces/phones";
import { programs } from "@/surfaces/programs";
import { slack } from "@/surfaces/slack";
import { webhooks } from "@/surfaces/webhooks";
import { harness } from "@/thread/harness";
import { ALL, type Grown, hintShape } from "@/thread/hint";
import { HERE } from "@/thread/numbers";
import type { Rule } from "@/thread/shapes";
import { traces } from "@/traces";

import { lateKit } from "./late-kit";
import { keep, makeKinds, makeWalls } from "./rights";

// The server of `cmds/serve.ts` on a real port, in this process, and the command line beside it.

const KEY = "the key";

/** The sign-in of the account. No container may see it. */
export const TOKEN = "sk-ant-oat01-false";

type What = {
  repo?: string;
  hosts?: string[];
  image?: string;
  rule?: Rule;
  base?: Project["base"];
  more?: Record<string, string>;
  backup?: Project["backup"];
  machines?: string[];
};

const projectOf = (what: What) => {
  const { repo, hosts, image, base, backup, more = {}, rule: push = "yes" } = what;
  const accounts = ["work", ...Object.keys(more)];
  return projectShape.parse({
    machines: what.machines ?? ["box"],
    repo,
    hosts,
    image,
    base,
    push,
    accounts,
    backup,
  });
};

/** What the server talks to, outside of this machine. */
const outsideOf = ({
  claude,
  agent = claude ? "claude" : "script",
  maker = fetch,
  webhooks: places = [],
  rules = {},
  shop = () => Promise.reject(new Error("There is no such address.")),
}: {
  claude?: string;
  agent?: string;
  maker?: typeof fetch;
  webhooks?: string[];
  rules?: Record<string, unknown>;
  shop?: Wire;
}) => ({ provider: claude ?? "http://127.0.0.1:9", usual: agent, maker, places, rules, shop });

/** One server of more, on the same stores. */
type Among = { name: string; postgres: string; nats: string; files?: string | undefined };

const SEAL = "a seal for the tests, long enough";

/** A paper of the book as a file of this home, opened with the seal. */
export const paperIn = async (home: string, name: string) => {
  const text = await readFile(join(home, `${name}.json`), "utf8");
  const mine = seal({ secret: SEAL });

  const scope = createScope({ capsules: [mine] });
  const open = await scope.run(mine.open, { input: { name: `papers/${name}`, text } });
  await scope.close();
  return open;
};

/** Its folder and its stores. A server that stops and starts again needs stores that stay. */
const makeStores = async (kept?: string, among?: Among) => {
  if (among) {
    const home = kept ?? (await mkdtemp(join(tmpdir(), "turnyard-house-")));
    const { name, ...at } = among;

    const first = createScope();
    const s3 = { accessKeyId: "", secretAccessKey: "" };
    const open = await first.run(openStores, { input: { home, ...at, s3, seal: SEAL } });
    await first.close();
    return { name, home, here: { live: open.live }, ...open };
  }

  const here = memory();
  const closer = seal({ secret: SEAL });
  if (!kept) {
    const home = await mkdtemp(join(tmpdir(), "turnyard-house-"));
    const own = papers({ dir: home });
    const book = sealedBook({ book: own.book, close: closer.close, open: closer.open });
    const files = shelf({ dir: home });
    return {
      name: "box",
      home,
      here,
      store: here,
      book: book.book,
      objects: undefined,
      notes: files.objects,
      place: undefined,
      seal: closer,
      stores: [here, closer, own, book, files],
    };
  }

  const store = sqlite({ file: join(kept, "turnyard.db") });
  const own = papers({ dir: kept });
  const book = sealedBook({ book: own.book, close: closer.close, open: closer.open });
  const files = shelf({ dir: kept });
  return {
    name: "box",
    home: kept,
    here,
    store,
    book: book.book,
    objects: undefined,
    notes: files.objects,
    place: undefined,
    seal: closer,
    stores: [here, store, closer, own, book, files],
  };
};

/** Keeps what the command line writes. */
const makePaper = () => {
  let text = "";
  return {
    write: (more: string) => {
      text += more;
    },
    text: () => text,
  };
};

type Chat = { url: string; wire: typeof fetch; projects?: string[] | undefined };

/** The Slack to ask, and the projects that it can name. */
const makeChat = ({ url = "", wire = fetch, projects = ["home"] }: Partial<Chat> = {}) => ({
  url,
  wire,
  projects,
});

/** Who can sign in with GitHub, and the GitHub to ask. */
type Github = { person: string; hub: { url: string; wire: typeof fetch } };

/** The ways to sign in to the page. */
const makeDoors = (
  book: Resource.Handle<Book>,
  record: ReturnType<typeof records>["write"],
  by?: Github,
) => {
  const url = "http://127.0.0.1";
  const doors = phones({ book, url, key: KEY, github: Boolean(by), record });
  if (!by) return { doors, people: [] };

  const people = github({
    book,
    url,
    person: by.person,
    site: by.hub.url,
    api: by.hub.url,
    wire: by.hub.wire,
    admit: doors.admit,
    paper: doors.paper,
    known: doors.known,
  });
  return { doors, people: [people] };
};

const machine = process.arch === "arm64" ? "aarch64" : "x86_64";

/** The one that Codex brings: a new one on each machine, also where the system has an old one. */
export const BWRAP = resolve(
  `node_modules/@openai/codex-linux-${process.arch}/vendor`,
  `${machine}-unknown-linux-musl/codex-resources/bwrap`,
);

/** One folder for the files of the image in all tests. */
const makeFast = (
  home: string,
  env: Record<string, string | undefined>,
  tool: ReturnType<typeof docker>,
) =>
  bwrap({
    program: BWRAP,
    images: join(tmpdir(), "turnyard-images"),
    temp: join(home, "temp"),
    env,
    docker: tool.command,
    id: tool.image,
    sweep: tool.sweep,
  });

/** Each test of a real agent runs with both: `RUNNER=bwrap bun run test`. */
const RUNS = process.env.RUNNER === "bwrap" ? "bwrap" : "docker";

/** Signs in before the machine starts: it says at its start what it can do. */
export const signInAll = async (
  before: Scope.Handle,
  signIns: ReturnType<typeof accounts>,
  secrets: Record<string, string>,
) => {
  for (const [name, token] of Object.entries(secrets)) {
    await before.run(signIns.save, { input: { name, token } });
  }
  await before.close();
};

/** What makes the closed places, as `turnyard serve` chooses it. */
export const makeRunner = (
  home: string,
  env: Record<string, string | undefined>,
  runs: "docker" | "bwrap" = RUNS,
) => {
  const tool = docker({ home, env });
  const fast = makeFast(home, env, tool);
  return { tool, fast, runs, runner: { docker: tool, bwrap: fast }[runs] };
};

/** The agents that you bring to a machine. */
export const makeGuests = (all: Record<string, unknown> = {}, loop?: string) =>
  guests({
    all: guestsShape.parse(all).yours,
    own: {
      command: loop ? [loop] : undefined,
      model: "claude-opus-5-6",
      loops: guestsShape.parse(all).loops,
    },
    which: (name) => Bun.which(name),
  });

/** The door to the MCP servers of other people. */
const makeOthers = (
  home: string,
  closer: ReturnType<typeof seal>,
  used: ReturnType<typeof records>["use"],
  { servers = {}, far = fetch }: { servers?: Record<string, unknown>; far?: typeof fetch },
) => {
  const sealed = keys({ dir: join(home, "servers"), close: closer.close, open: closer.open });
  const others = mediator({
    servers: serversShape.parse(servers),
    wire: far,
    key: sealed.read,
    used,
  });
  return { sealed, others };
};

export const makeHouse = async (
  options: {
    rule?: Rule;
    pace?: number;
    clock?: Clock.Handle;
    /** The real Claude Code, with this address in place of its provider. */
    claude?: string;
    /** The agent of each thread. */
    agent?: string;
    /** The repository of the threads. */
    repo?: string;
    /** What its container can reach. */
    hosts?: string[];
    image?: string;
    base?: Project["base"];
    /** A base that took this long gets a pack. */
    worth?: number;
    /** The sign-in of its account, in place of a plan. */
    token?: string;
    /** Its other accounts, each with its sign-in. */
    more?: Record<string, string>;
    backup?: Project["backup"];
    /** The limits of its accounts. */
    accounts?: Record<string, { calls: number }>;
    /** What the agents of new threads may do. None: you say yes before they give work to others. */
    preset?: string;
    /** The preset that its projects follow, by its name. None: the one above. "": nobody selected one. */
    follows?: string;
    /** The machines of its project. `box` is the one in the server. */
    machines?: string[];
    /** How long background work can go on after the last words. */
    linger?: number;
    /** Our words reach the real Claude Code this much later. */
    slowWords?: number;
    /** Its own machine says only then that it is there. */
    late?: Promise<void>;
    /** What makes the closed place of a run. */
    runner?: "docker" | "bwrap";
    /** What the command `docker` gets, in place of the real one. */
    docker?: Record<string, string>;
    /** What the official Codex gets, when it renews a plan. */
    codex?: Record<string, string>;
    /** The agents that you bring, as in `turnyard.json`. */
    guests?: Record<string, unknown>;
    /** The file of our own small agent. */
    loop?: string;
    github?: Github;
    /** The Slack to ask. */
    chat?: Chat;
    /** The MCP servers of other people, as in `turnyard.json`, and the way to them. */
    servers?: Record<string, unknown>;
    far?: typeof fetch;
    /** The maker of the phones, which takes our messages for them. */
    maker?: typeof fetch;
    /** The addresses that have a secret. */
    shop?: Wire;
    /** The addresses that may hear about its threads. */
    webhooks?: string[];
    /** The folder of a server that stopped. */
    home?: string | undefined;
    /** What `turnyard.json` says. */
    rules?: Record<string, unknown>;
    /** It is one of more servers. */
    among?: Among;
  } = {},
) => {
  const { provider, usual, maker, places, rules, shop } = outsideOf(options);
  const {
    name,
    home,
    here,
    store,
    book,
    objects,
    place: seat,
    seal: closer,
    stores,
    notes,
  } = await makeStores(options.home, options.among);
  const outside = push({ file: join(home, "pushes.jsonl") });
  const mine = makeGuests(options.guests, options.loop);
  const work = projects({ all: { home: projectOf(options) } });
  /** The machine of the server has the name "box" here. */
  const allowed = operation({
    label: "house.allowed",
    input: work.allowed.input,
    depends: { allowed: work.allowed },
    run: ({ allowed }, { input }) =>
      allowed.run({ input }).map((one) => (one === HERE ? "box" : one)),
  });
  const machine = { PATH: process.env.PATH, ...options.docker };
  const { tool, fast, runs, runner } = makeRunner(home, machine, options.runner);
  const place = folders({ home, runner: runs, once: runner.once });
  const shared = vault({
    home,
    git: place.git,
    store: place.store,
    project: work.find,
    projects: work.list,
    objects,
  });
  const wanted = wishes();
  const origin = remote({
    home,
    project: work.find,
    git: place.git,
    store: place.store,
    wish: wanted.tell,
    carry: shared.carry,
    talk: shared.talk,
  });
  const parts = npm({ lock: await readFile("bun.lock", "utf8"), wire: fetch });
  const from = { parts: parts.find, get: parts.get, there: parts.isThere };
  const second = codexProgram({
    dir: join(home, "codex"),
    source: resolve("node_modules"),
    ...from,
  });
  const plans = codexPlan({ program: second.load, env: { ...machine, ...options.codex } });
  const signIns = accounts({
    dir: join(home, "accounts"),
    close: closer.close,
    open: closer.open,
    enter: plans.enter,
    pass: plans.pass,
  });
  const written = records({ book });
  const kinds = makeKinds(
    { book, live: here.live, list: store.list, record: written.write },
    { ...options, usual },
  );
  const walls = makeWalls({ book, live: here.live, record: written.write });
  const chest = chestOf({
    book,
    record: written.write,
    used: written.use,
    projects: ["home"],
    isSealed: true,
    wire: shop,
  });
  const crew = joins({
    book,
    url: "https://turnyard.example",
    own: name,
    record: written.write,
  });
  const back = lastRestore({ book });
  const first = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), ...stores, written, crew, back, kinds],
  }).ready;
  await first.run(crew.claim, { input: { place: seat } });
  const since = await first.run(back.since);
  await first.run(written.compare, { input: { server: name, settings: rules } });
  await first.run(kinds.begin);
  await keep(first, kinds, { text: options.preset, agent: usual, follows: options.follows });
  await first.close();
  const outgoing = acts({ objects: notes, temp: join(home, "temp") });
  const held = pauses({ book, live: here.live, record: written.write });
  const payer = payers({
    paused: held.accounts,
    project: work.find,
    list: work.list,
    free: ["script", "command"],
    guest: mine.find,
    guests: mine.list,
    signIn: signIns.read,
    limits: options.accounts,
  });
  const { sealed, others } = makeOthers(home, closer, written.use, options);
  const diary = days({ book });
  const counts = numbers({ keep: diary.keep });
  const core = harness({
    threads: store.threads,
    queue: store.queue,
    timers: store.timers,
    limits: store.limits,
    list: store.list,
    live: here.live,
    acts: [outside.act, origin.act, walls.act, chest.act, others.act],
    note: outgoing.note,
    since,
    allowed,
    joined: crew.names,
    placed: kinds.placed,
    seat: kinds.seatOf,
    ended: kinds.ended,
    words: kinds.wordsFor,
    memory: kinds.recall,
    forget: kinds.forgetThreads,
    screens: walls.wish,
    rule: work.rule,
    choose: payer.choose,
    pauses: held.now,
    record: written.write,
    used: written.use,
    server: name,
    count: counts.count,
  });
  const items = entities({
    book,
    live: here.live,
    limits: store.limits,
    server: name,
    model: kinds.model,
    projects: ["home"],
    serve: core.serve,
    served: core.served,
    state: core.state,
  });
  const player = script({
    pace: options.pace ?? 0,
    recall: core.recall,
    entity: items.ask,
    screen: core.screen,
    wish: wanted.tell,
  });
  const own = tools({
    wish: wanted.tell,
    asks: wanted.asksOf,
    find: core.find,
    state: core.state,
    read: core.read,
    offer: others.offer,
    later: core.later,
    recall: core.recall,
    entity: items.ask,
    screen: core.screen,
    mine: chest.mine,
    talk: shared.talk,
    use: others.use,
  });
  const way = join(home, "gate");
  const sends = models({
    providers: { claude: provider, codex: provider, chatgpt: `${provider}/plan` },
    wire: fetch,
    signIn: signIns.read,
    news: payer.heard,
    accounts: options.accounts,
    limits: store.limits,
  });
  const exit = outlet({
    dir: join(home, "outlet"),
    door: way,
    mine: chest.mine,
    send: chest.send,
    wish: wanted.tell,
  });
  const watched = gate({
    dir: way,
    signIn: signIns.read,
    send: sends.send,
    git: origin.serve,
    tools: own.serve,
    has: exit.has,
    way: exit.open,
    shut: exit.close,
  });
  const shed = packStore({ objects: notes, temp: join(home, "temp") });
  const packing = packs({
    home,
    once: runner.once,
    find: shed.find,
    read: shed.read,
    write: shed.write,
    done: shed.done,
    shared: objects !== undefined,
    worth: options.worth,
  });
  const ground = bases({
    home,
    door: way,
    project: work.find,
    way: watched.openWay,
    once: runner.once,
    git: place.git,
    newest: place.newest,
    has: place.has,
    place: place.open,
    bring: packing.bring,
    mark: packing.mark,
    kind: `${process.platform} ${process.arch}`,
  });
  const safe = saves({
    project: work.find,
    open: ground.open,
    has: place.has,
    store: place.store,
    tips: place.tips,
    once: runner.once,
  });
  const between = hub({
    talk: shared.talk,
    open: ground.open,
    save: safe.save,
    bring: safe.bring,
    first: safe.first,
    own: safe.own,
  });
  const added = copies({
    home,
    project: work.find,
    store: place.store,
    talk: shared.talk,
  });
  const inside = boxes({
    ready: runner.ready,
    start: runner.start,
    end: runner.end,
    door: way,
    project: work.find,
    place: between.open,
    given: added.folderOf,
    gate: watched.open,
    pick: payer.pick,
    way: watched.openWay,
    secrets: exit.envFor,
    renew: place.renew,
    once: runner.once,
  });
  const program = kit(from);
  const slowly = lateKit({ load: program.load, by: options.slowWords });
  const coder = claude({ box: inside.open, kit: slowly.load, linger: options.linger });
  const other = codex({ box: inside.open, program: second.load });
  const third = acp({
    find: mine.find,
    load: mine.load,
    box: inside.open,
    listen: wanted.listenAsk,
  });
  const offers = operation({
    label: "house.offers",
    depends: { offers: payer.offers },
    run: async ({ offers }) => {
      await options.late;
      return offers.run();
    },
  });
  const plain = command({ run: inside.bare });
  const box = host({
    name,
    places: 1,
    offers,
    agents: [player.work, coder.work, other.work, third.work, plain.work],
    save: between.save,
    bring: between.bring,
    first: between.first,
    own: between.own,
    changed: safe.changed,
    skills: safe.skills,
    give: added.give,
    check: inside.check,
    listen: wanted.listen,
    words: core.words,
    recall: core.recall,
    next: core.next,
    wait: core.wait,
    read: core.read,
    says: core.hostSays,
    grow: core.grow,
    count: counts.count,
  });
  const looker = probe({
    name,
    docker: tool.version,
    bwrap: fast.version,
    runner: runs,
    image: tool.image,
    claude: program.look,
    codex: second.look,
    guests: mine.list,
    guest: mine.load,
    servers: others.list,
    server: others.look,
    signIn: signIns.read,
    works: signIns.works,
    needs: work.needs,
    wire: fetch,
    looked: core.hostLooked,
    pressed: core.pressed,
  });
  const { doors, people } = makeDoors(book, written.write, options.github);
  const { url: slackAt, wire: slackWire, projects: named } = makeChat(options.chat);
  const chat = slack({
    record: written.write,
    book,
    url: "https://turnyard.example",
    site: "https://api.slack.com/apps",
    api: slackAt,
    wire: slackWire,
    paper: doors.paper,
    known: doors.known,
    projects: named,
    find: core.find,
    send: core.send,
    tell: core.tell,
    state: core.state,
    read: core.read,
    live: here.live,
    limits: store.limits,
    server: name,
    pace: 20,
  });
  const bridges = people.map(({ tasksApp }) =>
    bridge({
      book,
      projects: { home: { repo: "https://github.com/lagz0ne/shop.git" }, bare: {} },
      app: tasksApp,
      api: options.github?.hub.url ?? "",
      wire: options.github?.hub.wire ?? fetch,
      send: core.send,
      tell: core.tell,
      state: core.state,
      read: core.read,
      live: here.live,
      limits: store.limits,
      server: name,
      pace: 20,
    }),
  );
  const wrong = alarms({
    book,
    live: here.live,
    limits: store.limits,
    server: name,
    stuck: core.stuck,
  });
  const ringer = messages({
    book,
    url: "https://turnyard.example",
    wire: maker,
    find: core.find,
    state: core.state,
    read: core.read,
    live: here.live,
    phones: doors.list,
    records: items.list,
    alarms: wrong.all,
    limits: store.limits,
    server: name,
  });
  const table = desk({
    send: core.send,
    tell: core.tell,
    remove: core.remove,
    state: core.state,
    find: core.find,
    read: core.read,
    row: core.row,
    live: here.live,
    known: doors.who,
    want: ringer.want,
    projects: { home: { accounts: ["work"], machines: options.machines ?? ["box"] } },
    usual,
    starts: core.starts,
    presets: kinds.list,
    showPreset: kinds.show,
    savePreset: kinds.save,
    selectPreset: kinds.select,
    following: kinds.following,
    planned: kinds.planned,
    migrate: kinds.migrate,
    memories: kinds.memories,
    dropMemory: kinds.forget,
    instructions: kinds.instructions,
    instruct: kinds.instruct,
    records: items.list,
    makes: items.makes,
    showRecord: items.show,
    changeRecord: items.change,
    screens: walls.shown,
    screensFile: walls.file,
    guard: chest.guard,
    secrets: chest.list,
    saveSecret: chest.save,
    removeSecret: chest.remove,
    closeSecret: chest.close,
    saveScreens: walls.save,
    undoScreens: walls.undo,
    resetScreens: walls.reset,
    alarms: wrong.all,
    machines: core.machines,
    press: core.press,
    pauses: held.list,
    turn: held.turn,
    issues: Boolean(options.github),
    chats: Boolean(options.chat),
  });
  const socket = ws.server({
    path: "/rpc",
    services: [page.board, page.api],
  });
  const front = pageDoor({ path: "/rpc", socket });
  const both = [
    page.board({
      serve: true,
      onStart: [table.signedIn],
      load: { rows: table.loadRows, threads: table.loadThreads, lines: table.loadLines },
    }),
    page.api({
      implement: {
        "thread.send": table.send,
        "thread.tell": table.tell,
        "thread.pick": table.pick,
        "thread.remove": table.remove,
        "yard.see": table.seeYard,
        "yard.turn": table.turnPause,
        "preset.show": table.showPreset,
        "preset.save": table.savePreset,
        "preset.select": table.selectPreset,
        "preset.plan": table.planMigration,
        "preset.migrate": table.migrateProject,
        "project.show": table.showProject,
        "project.instruct": table.instructAgents,
        "project.forget": table.forgetMemory,
        "record.show": table.showRecord,
        "record.write": table.writeRecord,
        "screens.file": table.screensFile,
        "screens.save": table.saveScreens,
        "screens.back": table.turnScreensBack,
        "secret.list": table.seeSecrets,
        "secret.save": table.saveSecret,
        "secret.remove": table.removeSecret,
        "secret.close": table.closeSecret,
        "phone.here": ringer.here,
        "phone.key": ringer.key,
        "phone.want": table.want,
        "phone.hush": ringer.hush,
      },
      onStart: [table.signedIn],
    }),
    front,
    socket,
    table,
    diary,
    counts,
    wrong,
    ringer,
    doors,
    ...people,
    ...bridges,
    chat,
  ];
  const allies = programs({ book, record: written.write });
  const hooks = webhooks({
    record: written.write,
    book,
    places,
    wire: fetch,
    find: core.find,
    state: core.state,
    read: core.read,
    live: here.live,
    limits: store.limits,
    server: name,
  });
  const calls = api({
    key: KEY,
    who: allies.who,
    keys: allies.list,
    addKey: allies.add,
    removeKey: allies.remove,
    follows: hooks.list,
    addFollow: hooks.add,
    removeFollow: hooks.remove,
    send: core.send,
    tell: core.tell,
    remove: core.remove,
    state: core.state,
    find: core.find,
    alarms: wrong.all,
    numbers: diary.last,
    records: written.last,
    used: written.use,
    read: core.read,
    follow: core.follow,
    why: core.why,
    hosts: core.machines,
    press: core.press,
    pauses: held.list,
    turn: held.turn,
    accounts: work.needs,
    presets: kinds.list,
    showPreset: kinds.show,
    savePreset: kinds.save,
    selectPreset: kinds.select,
    following: kinds.following,
    planned: kinds.planned,
    migrate: kinds.migrate,
    memories: kinds.memories,
    dropMemory: kinds.forget,
    instructions: kinds.instructions,
    instruct: kinds.instruct,
    entities: items.list,
    makes: items.makes,
    showEntity: items.show,
    changeEntity: items.change,
    screens: walls.file,
    guard: chest.guard,
    secrets: chest.list,
    saveSecret: chest.save,
    removeSecret: chest.remove,
    closeSecret: chest.close,
    saveScreens: walls.save,
    undoScreens: walls.undo,
    resetScreens: walls.reset,
    addHost: crew.invite,
    removeHost: crew.remove,
    invite: doors.invite,
    phones: doors.list,
    forget: doors.forget,
  });
  const cleaner = clear({
    home,
    gone: core.gone,
    git: place.git,
    volume: tool.dropVolume,
    objects,
    pull: shared.pull,
  });
  const gitDoor = linkGit({
    home,
    project: work.find,
    store: place.store,
    newest: place.newest,
    talk: shared.talk,
  });
  const machines = linkServer({
    join: crew.join,
    paused: held.accounts,
    known: crew.known,
    allowed,
    projects: work.list,
    next: core.next,
    wait: core.wait,
    read: core.read,
    says: core.hostSays,
    grow: core.grow,
    worksOn: core.worksOn,
    old: core.hostOld,
    looked: core.hostLooked,
    counted: counts.add,
    count: counts.count,
    pressed: core.pressed,
    state: core.state,
    find: core.find,
    words: core.words,
    gone: core.gone,
    offer: others.offer,
    later: core.later,
    recall: core.recall,
    entity: items.ask,
    screen: core.screen,
    secrets: chest.mine,
    send: chest.send,
    use: others.use,
    git: gitDoor.serve,
    findPack: shed.find,
    readPack: shed.read,
    writePack: shed.write,
    donePack: shed.done,
  });
  const keyGate = linkGate({
    known: crew.known,
    projects: work.list,
    signIn: signIns.read,
    send: sends.send,
  });
  const shown = files({
    known: doors.known,
    trusted: calls.allowed,
    add: added.add,
    state: core.state,
    project: work.find,
    store: place.store,
    talk: shared.talk,
  });
  const door = serve({
    port: 0,
    hostname: "127.0.0.1",
    websocket: front,
    handlers: [doors, ...people, chat, shown, machines, keyGate, calls],
    paths: [
      "/in",
      "/files",
      "/github",
      "/github/*",
      "/slack",
      "/slack/*",
      "/link/*",
      "/gate/*",
      "/threads",
      "/threads/*",
      "/numbers",
      "/records",
      "/pauses",
      "/presets",
      "/presets/*",
      "/projects",
      "/projects/*",
      "/screens",
      "/screens/*",
      "/secrets",
      "/secrets/*",
      "/keys",
      "/keys/*",
      "/hosts",
      "/hosts/*",
      "/phones",
      "/phones/*",
    ],
    stdout: { write: () => true },
  });
  const seen = exits({ file: process.env.TINKER_EXITS });
  const kept = traces({ dir: join(home, "traces") });
  const capsules = [
    seen,
    kept,
    door,
    ...stores,
    outside,
    outgoing,
    sealed,
    others,
    core,
    items,
    player,
    work,
    tool,
    fast,
    place,
    safe,
    added,
    shed,
    packing,
    ground,
    shared,
    cleaner,
    between,
    wanted,
    origin,
    plans,
    signIns,
    sends,
    payer,
    crew,
    held,
    kinds,
    walls,
    chest,
    written,
    gitDoor,
    shown,
    machines,
    keyGate,
    own,
    exit,
    watched,
    inside,
    parts,
    program,
    second,
    other,
    mine,
    third,
    plain,
    slowly,
    coder,
    box,
    looker,
    ...both,
    allies,
    hooks,
    calls,
  ];
  const secrets = { work: options.token ?? TOKEN, ...options.more };
  await signInAll(
    await createScope({ capsules: [parts, second, plans, closer, signIns] }).ready,
    signIns,
    secrets,
  );
  const { clock } = options;
  const scope = await createScope(clock ? { capsules, clock } : { capsules }).ready;
  const url = scope.resolve(serve.url).get()?.href ?? "";
  const does: string[] = [];
  const wholes: string[] = [];
  scope.resolve(here.live).hear(ALL, (word) => {
    if (!word) return;

    const hint = hintShape.parse(JSON.parse(word));
    if (hint.kind !== "grows") return;
    does.push(...hint.all.flatMap(({ now }) => now ?? []));
    wholes.push(...hint.all.flatMap(({ whole }) => whole ?? []));
  });

  /** What some agents write, in one message. */
  const grow = (all: Grown[]) => scope.run(core.grow, { input: { all } });

  /** Another server changed the list, and its words got lost. Then the line is back, and it rings. */
  const missed = async (row: Row) => {
    await scope.resolve(store.list).put(row);
    await scope.resolve(here.live).say(ALL, "");
  };

  /** One command of the command line, and what it wrote. */
  const line = async (
    argv: string[],
    more: { key?: string; url?: string; looks?: boolean; pipe?: string } = {},
  ) => {
    const out = makePaper();
    const note = makePaper();
    const own = cli({
      wire: fetch,
      url: more.url ?? url,
      key: more.key ?? KEY,
      stdout: out,
      stderr: note,
      terminal: more.looks ?? false,
      by: "ann",
      stdin: Readable.from([more.pipe ?? ""]),
    });

    const place = await createScope({
      capsules: [exits({ file: process.env.TINKER_EXITS }), paste, own],
    }).ready;
    // A test ends after a minute. Before that, a command that hangs says how far it came.
    const late = setTimeout(() => {
      const runs = execFileSync("ps", ["-eo", "pid,ppid,stat,etimes,args"]).toString().split("\n");
      const agents = runs.filter((run) => /bwrap|claude|codex|docker run/.test(run));
      const cut = agents.map((run) => run.slice(0, 200));
      console.error(["This hangs:", ...argv, out.text(), note.text(), ...cut].join("\n"));
    }, 50_000);
    const code = await place.run(own.command, { input: { argv } });
    clearTimeout(late);
    await place.close();
    return { code, out: out.text(), note: note.text() };
  };

  const ask = (method: string, path: string, body?: string, headers: Record<string, string> = {}) =>
    fetch(new URL(path, url), {
      method,
      headers: { authorization: `Bearer ${KEY}`, ...headers },
      body,
    });

  return {
    line,
    missed,
    grow,
    ask,
    url,
    /** All that the agents said they do. */
    does,
    wholes,
    auth: { authorization: `Bearer ${KEY}` },
    home,
    /** The files of deleted threads go now. */
    clear: () => scope.run(cleaner.round),
    /** What an agent does with the tools `remember` and `recall`. */
    recall: (thread: string, ask: Recall) => scope.run(core.recall, { input: { thread, ask } }),
    /** You give a secret, and what you see of all. */
    secret: (words: unknown) => scope.run(chest.save, { input: { words, by: "you" } }),
    secrets: () => scope.run(chest.list),
    closeSecret: (name: string) => scope.run(chest.close, { input: { name, by: "you" } }),
    dropSecret: (name: string) => scope.run(chest.remove, { input: { name, by: "you" } }),
    records: () => scope.run(written.last, { input: { days: 1 } }),
    /** One more preset. */
    preset: (text: string) => scope.run(kinds.save, { input: { text, by: "you" } }),
    pack: () => scope.run(packing.round),
    /** All rows of the trace files. */
    traces: async () => {
      const dir = join(home, "traces");
      const files = await Promise.all(
        (await readdir(dir)).map((name) => readFile(join(dir, name), "utf8")),
      );
      return files.join("");
    },
    // A fault that somebody handled must not mark the server as failed: it would show at the stop.
    close: async () => {
      const end = await scope.close();
      if (end.status === "failed") throw end.error;
    },
  };
};
