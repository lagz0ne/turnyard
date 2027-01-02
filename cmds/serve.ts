import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { run, serve, ws } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import packages from "root/bun.lock" with { type: "text" };
import { version } from "root/package.json";
import { z } from "zod/mini";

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
import { guests } from "@/host/guests";
import { models } from "@/host/models";
import { outlet } from "@/host/outlet";
import { packStore } from "@/host/pack-store";
import { packs } from "@/host/packs";
import { payers } from "@/host/payers";
import { probe } from "@/host/probe";
import { projects, settingsShape } from "@/host/projects";
import { remote } from "@/host/remote";
import { saves } from "@/host/saves";
import { tools } from "@/host/tools";
import { vault } from "@/host/vault";
import { warm } from "@/host/warm";
import { wishes } from "@/host/wishes";
import { linkGate } from "@/link/gate";
import { linkGit } from "@/link/git";
import { hub } from "@/link/hub";
import { joins } from "@/link/joins";
import { linkKeys } from "@/link/keys";
import { linkServer } from "@/link/server";
import { mediator } from "@/mediator";
import { keys } from "@/mediator/keys";
import { numbers } from "@/numbers";
import { days } from "@/numbers/days";
import { page } from "@/page";
import { desk } from "@/page/desk";
import { pauses } from "@/pauses";
import { presets } from "@/presets";
import { records } from "@/records";
import { acts } from "@/restore/acts";
import { lastRestore } from "@/restore/last";
import { screens } from "@/screens";
import { secrets } from "@/secrets";
import { lock } from "@/stores/lock";
import { openStores } from "@/stores/open";
import { api } from "@/surfaces/api";
import { assets } from "@/surfaces/assets";
import { bridge } from "@/surfaces/bridge";
import { files } from "@/surfaces/files";
import { github } from "@/surfaces/github";
import { messages } from "@/surfaces/messages";
import { pageDoor } from "@/surfaces/page-door";
import { phones } from "@/surfaces/phones";
import { programs } from "@/surfaces/programs";
import { slack } from "@/surfaces/slack";
import { webhooks } from "@/surfaces/webhooks";
import { harness } from "@/thread/harness";
import { traces } from "@/traces";
import { collector } from "@/traces/collector";

import { AGENTS, envShape, LOOP, SOURCE } from "./env";
import icon from "./page/icon.png" with { type: "file" };
import index from "./page/index.html";
import worker from "./page/worker.js" with { type: "text" };

// The server, with one host in it. Only this file names an agent or a surface. `stores/open.ts` picks the
// stores.

await run(async ({ env, stdout, signal }) => {
  const {
    TURNYARD_HOME: home,
    TURNYARD_PORT: port,
    TURNYARD_POSTGRES: postgresUrl,
    TURNYARD_NATS: natsUrl,
    TURNYARD_NAME: name,
    TURNYARD_FILES: shares,
    S3_ENDPOINT: endpoint,
    S3_REGION: region,
    S3_ACCESS_KEY_ID: accessKeyId,
    S3_SECRET_ACCESS_KEY: secretAccessKey,
    TURNYARD_GATE: gateUrl,
    TURNYARD_PUBLIC: publicUrl,
    TURNYARD_GITHUB: person,
    TURNYARD_PLACES: places,
    TURNYARD_AGENT: agent,
    TURNYARD_CLAUDE_MODEL: model,
    TURNYARD_CODEX_MODEL: codexModel,
    TURNYARD_LOOP_MODEL: loopModel,
    ANTHROPIC_BASE_URL: anthropic,
    OPENAI_BASE_URL: openai,
    CHATGPT_BASE_URL: chatgpt,
    TURNYARD_RUNNER: runs,
    TURNYARD_SEAL: sealWord,
    OTEL_EXPORTER_OTLP_ENDPOINT: collectorUrl,
    OTEL_EXPORTER_OTLP_HEADERS: collectorHeaders,
    PATH,
    HOME,
    DOCKER_HOST,
  } = envShape.parse(env);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const s3 = { endpoint, region, accessKeyId, secretAccessKey };
  const opened = await createScope({ signal }).run(openStores, {
    input: { home, postgres: postgresUrl, nats: natsUrl, files: shares, s3, seal: sealWord },
    signal,
  });
  const { key, store, book, live, objects, notes, place: seat, seal, isSealed, stores } = opened;
  const diary = days({ book });
  const counts = numbers({ keep: diary.keep });
  const collects = createScope({ signal }).run(collector, {
    input: {
      url: collectorUrl,
      headers: collectorHeaders,
      who: { version, name },
      wire: fetch,
      count: counts.count,
    },
  });
  const outside = push({ file: join(home, "pushes.jsonl") });
  const wrote = await readFile(join(home, "turnyard.json"), "utf8").catch(() => '{"projects":{}}');
  const settings = settingsShape.safeParse(JSON.parse(wrote));
  if (!settings.success) throw new Error(`turnyard.json: ${z.prettifyError(settings.error)}`);

  const mine = guests({
    all: settings.data.agents.yours,
    own: { command: LOOP, model: loopModel, loops: settings.data.agents.loops },
    which: (name) => Bun.which(name, { PATH }),
  });
  const { yours, loops, named } = settings.data.agents;
  const known = [...AGENTS, ...Object.keys({ ...yours, ...loops, ...named })];
  const error = `TURNYARD_AGENT: there is no agent "${agent}". There is: ${known.join(", ")}.`;
  z.enum(known, { error }).parse(agent);

  const work = projects({ all: settings.data.projects });
  const names = Object.keys(settings.data.projects);
  const machine = { PATH, HOME, DOCKER_HOST };
  const tool = docker({ home, env: machine });
  const fast = bwrap({
    program: Bun.which("bwrap", { PATH }),
    images: join(home, "images"),
    temp: join(home, "temp"),
    env: machine,
    docker: tool.command,
    id: tool.image,
    sweep: tool.sweep,
  });
  const runner = { docker: tool, bwrap: fast }[runs];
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
  const parts = npm({ lock: packages, wire: fetch });
  const from = { parts: parts.find, get: parts.get, there: parts.isThere };
  const second = codexProgram({ dir: join(home, "codex"), source: SOURCE, ...from });
  const plans = codexPlan({ program: second.load, env });
  const open = publicUrl ?? `http://127.0.0.1:${port}`;
  const written = records({ book });
  const kinds = presets({
    book,
    live,
    list: store.list,
    record: written.write,
    yaml: Bun.YAML.parse,
    aliases: named,
    agents: known,
    loops,
    servers: Object.keys(settings.data.servers),
    projects: names,
    usual: agent,
  });
  const walls = screens({
    book,
    live,
    record: written.write,
    yaml: Bun.YAML.parse,
    projects: names,
  });
  const chest = secrets({
    book,
    record: written.write,
    used: written.use,
    projects: names,
    isSealed,
    wire: fetch,
  });
  const crew = joins({ book, url: open, own: name, record: written.write });
  const back = lastRestore({ book });
  const first = createScope({ signal, capsules: [...stores, written, crew, back, kinds] });
  const pass = await first.run(crew.claim, { input: { place: seat }, signal });
  const since = await first.run(back.since, { signal });
  await first.run(written.compare, { input: { server: name, settings: settings.data }, signal });
  await first.run(kinds.begin);
  await first.close();
  const outgoing = acts({ objects: notes, temp: join(home, "temp") });
  // When the gate runs alone, this server is a machine for it, as each other one.
  const far = linkKeys({ url: gateUrl, key: pass, wire: fetch });
  const signIns = accounts({
    dir: join(home, "accounts"),
    close: seal.close,
    open: seal.open,
    enter: plans.enter,
    pass: plans.pass,
    far: far.read,
  });
  const held = pauses({ book, live, record: written.write });
  const payer = payers({
    paused: held.accounts,
    project: work.find,
    list: work.list,
    free: ["script", "command"],
    guest: mine.find,
    guests: mine.list,
    signIn: signIns.read,
    limits: settings.data.accounts,
  });
  const sealed = keys({ dir: join(home, "servers"), close: seal.close, open: seal.open });
  const others = mediator({
    servers: settings.data.servers,
    wire: fetch,
    key: sealed.read,
    used: written.use,
  });
  const core = harness({
    threads: store.threads,
    queue: store.queue,
    timers: store.timers,
    limits: store.limits,
    list: store.list,
    live,
    acts: [outside.act, origin.act, walls.act, chest.act, others.act],
    note: outgoing.note,
    since,
    allowed: work.allowed,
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
    live,
    limits: store.limits,
    server: name,
    model: kinds.model,
    projects: names,
    serve: core.serve,
    served: core.served,
    state: core.state,
  });
  const player = script({
    pace: 40,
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
    providers: { claude: anthropic, codex: openai, chatgpt },
    wire: fetch,
    signIn: signIns.read,
    news: payer.heard,
    accounts: settings.data.accounts,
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
  const packed = {
    // Only the program file needs a place for it: `bun install` has it in the source.
    dir: Bun.isStandaloneExecutable ? join(home, "claude-code") : undefined,
    ...from,
  };
  const finder = kit(packed);
  const code = await createScope({ signal, capsules: [parts, finder] }).run(finder.find, {
    signal,
  });
  const program = kit({ ...packed, given: code && (await import(code)) });
  const coder = claude({ model, box: inside.open, kit: program.load });
  const other = codex({ model: codexModel, box: inside.open, program: second.load });
  const third = acp({
    find: mine.find,
    load: mine.load,
    box: inside.open,
    listen: wanted.listenAsk,
  });
  const plain = command({ run: inside.bare });
  const box = host({
    name,
    places,
    offers: payer.offers,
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
  const keeper = warm({
    claude: program.file,
    codex: second.file,
    guests: mine.list,
    needs: work.needs,
    works: signIns.works,
  });
  const doors = phones({
    record: written.write,
    book,
    url: open,
    key,
    github: Boolean(person),
  });
  const site = { api: "https://api.github.com", wire: fetch };
  const people = person
    ? [
        github({
          ...site,
          book,
          url: open,
          person,
          site: "https://github.com",
          admit: doors.admit,
          paper: doors.paper,
          known: doors.known,
        }),
      ]
    : [];
  const bridges = people.map(({ tasksApp }) =>
    bridge({
      ...site,
      book,
      projects: settings.data.projects,
      app: tasksApp,
      send: core.send,
      tell: core.tell,
      state: core.state,
      read: core.read,
      live,
      limits: store.limits,
      server: name,
    }),
  );
  const chat = slack({
    record: written.write,
    book,
    url: open,
    site: "https://api.slack.com/apps",
    api: "https://slack.com/api",
    wire: fetch,
    paper: doors.paper,
    known: doors.known,
    projects: names,
    find: core.find,
    send: core.send,
    tell: core.tell,
    state: core.state,
    read: core.read,
    live,
    limits: store.limits,
    server: name,
  });
  const wrong = alarms({
    book,
    live: live,
    limits: store.limits,
    server: name,
    stuck: core.stuck,
  });
  const ringer = messages({
    book,
    url: open,
    wire: fetch,
    find: core.find,
    state: core.state,
    read: core.read,
    live,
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
    live,
    known: doors.who,
    want: ringer.want,
    projects: settings.data.projects,
    usual: agent,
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
    issues: Boolean(person),
    // Slack calls only an address that the world can reach.
    chats: open.startsWith("https:"),
  });
  const socket = ws.server({
    path: "/rpc",
    services: [page.board, page.api],
    origin: publicUrl ?? null,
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
    places: settings.data.webhooks,
    wire: fetch,
    find: core.find,
    state: core.state,
    read: core.read,
    live,
    limits: store.limits,
    server: name,
  });
  const calls = api({
    key,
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
    allowed: work.allowed,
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
    alone: gateUrl,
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
  const fixed = assets({
    files: {
      "/sw.js": { type: "text/javascript", body: worker },
      "/icon.png": { type: "image/png", body: Bun.file(icon) },
    },
  });
  const door = serve({
    port,
    // Only this machine. A page or a phone comes in through your own proxy.
    hostname: "127.0.0.1",
    websocket: front,
    handlers: [doors, ...people, chat, fixed, shown, machines, keyGate, calls],
    pages: { "/*": index },
    paths: [
      "/in",
      "/sw.js",
      "/icon.png",
      "/files",
      ...(person ? ["/github", "/github/*"] : []),
      "/slack",
      "/slack/*",
      "/threads",
      "/threads/*",
      "/link/*",
      "/gate/*",
      "/numbers",
      "/records",
      "/hosts",
      "/hosts/*",
      "/phones",
      "/phones/*",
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
    ],
    stdout,
  });
  return createScope({
    signal,
    capsules: [
      lock({ file: join(home, "lock.db") }),
      ...collects.parts,
      traces({ dir: join(home, "traces"), also: collects.add }),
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
      parts,
      second,
      plans,
      far,
      signIns,
      sends,
      payer,
      crew,
      held,
      kinds,
      walls,
      chest,
      written,
      own,
      exit,
      watched,
      inside,
      program,
      coder,
      other,
      mine,
      third,
      plain,
      box,
      looker,
      keeper,
      ...both,
      fixed,
      shown,
      gitDoor,
      machines,
      keyGate,
      allies,
      hooks,
      calls,
    ],
  });
});
