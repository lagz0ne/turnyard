import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { run } from "@tinkered/bun";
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
import { script } from "@/agents/script";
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
import { packs } from "@/host/packs";
import { payers } from "@/host/payers";
import { probe } from "@/host/probe";
import { projects, settingsShape } from "@/host/projects";
import { remote } from "@/host/remote";
import { saves } from "@/host/saves";
import { tools } from "@/host/tools";
import { warm } from "@/host/warm";
import { wishes } from "@/host/wishes";
import { linkClient } from "@/link/client";
import { enter } from "@/link/enter";
import { hub, hubGit } from "@/link/hub";
import { linkKeys } from "@/link/keys";
import { linkPacks } from "@/link/packs";
import { linkSecrets } from "@/link/secrets";
import { numbers } from "@/numbers";
import { seal } from "@/seal";
import { ownSeal } from "@/seal/own";
import { lock } from "@/stores/lock";
import { memory } from "@/stores/memory";
import { traces } from "@/traces";
import { collector } from "@/traces/collector";

import { envShape, LOOP, SOURCE } from "./env";

// `turnyard host`: this machine works for the server that it joined. It runs the agents and keeps
// their folders and its own accounts. The queue, the threads and the settings are on the server.

await run(async ({ env, stdout, signal }) => {
  const {
    TURNYARD_HOME: home,
    TURNYARD_SEAL: given,
    TURNYARD_PLACES: places,
    TURNYARD_CLAUDE_MODEL: model,
    TURNYARD_CODEX_MODEL: codexModel,
    TURNYARD_LOOP_MODEL: loopModel,
    ANTHROPIC_BASE_URL: anthropic,
    OPENAI_BASE_URL: openai,
    CHATGPT_BASE_URL: chatgpt,
    TURNYARD_RUNNER: runs,
    OTEL_EXPORTER_OTLP_ENDPOINT: collectorUrl,
    OTEL_EXPORTER_OTLP_HEADERS: collectorHeaders,
    PATH,
    HOME,
    DOCKER_HOST,
  } = envShape.parse(env);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const closer = seal({
    secret: await createScope({ signal }).run(ownSeal, { input: { home, given } }),
  });
  const way = enter({ file: join(home, "host.json"), wire: fetch });
  const server = await createScope({ signal, capsules: [way] }).run(way.read, { signal });
  if (!server) {
    throw new Error("This machine joined no server. Run: turnyard join <address> <code>");
  }

  // Only its own agents, and the limits of its own accounts, are in the file of this machine.
  const kept = await readFile(join(home, "turnyard.json"), "utf8").catch(() => "{}");
  const settings = settingsShape.safeParse(JSON.parse(kept));
  if (!settings.success) throw new Error(`turnyard.json: ${z.prettifyError(settings.error)}`);

  const mine = guests({
    all: settings.data.agents.yours,
    own: { command: LOOP, model: loopModel, loops: settings.data.agents.loops },
    which: (name) => Bun.which(name, { PATH }),
  });
  const { url, name, key } = server;
  const work = projects({ all: {} });
  const line = linkClient({
    url,
    key,
    wire: fetch,
    learn: work.learn,
    tell: (trouble) => stdout.write(`${trouble ?? `"${name}" works for ${url}.`}\n`),
  });
  const counts = numbers({ keep: line.counted });
  const collects = createScope({ signal }).run(collector, {
    input: {
      url: collectorUrl,
      headers: collectorHeaders,
      who: { version, name },
      wire: fetch,
      count: counts.count,
    },
  });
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
  // The key is in the environment of Git, where no other program can read it, and only for the server.
  const count = Number(env.GIT_CONFIG_COUNT ?? 0);
  const gitEnv = {
    ...env,
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: `http.${url}/link/git/.extraHeader`,
    [`GIT_CONFIG_VALUE_${count}`]: `Authorization: Bearer ${key}`,
  };
  const place = folders({ home, runner: runs, once: runner.once, gitEnv });
  const parts = npm({ lock: packages, wire: fetch });
  const from = { parts: parts.find, get: parts.get, there: parts.isThere };
  const second = codexProgram({ dir: join(home, "codex"), source: SOURCE, ...from });
  const plans = codexPlan({ program: second.load, env });
  const far = linkKeys({ url, key, wire: fetch });
  const signIns = accounts({
    dir: join(home, "accounts"),
    close: closer.close,
    open: closer.open,
    enter: plans.enter,
    pass: plans.pass,
    far: far.read,
  });
  const payer = payers({
    paused: line.paused,
    project: work.find,
    list: work.list,
    free: ["script", "command"],
    guest: mine.find,
    guests: mine.list,
    signIn: signIns.read,
    limits: settings.data.accounts,
  });
  const gateDir = join(home, "gate");
  const wanted = wishes();
  const between = hubGit({ url, git: place.git, store: place.store, project: work.find });
  const own = tools({
    wish: wanted.tell,
    asks: wanted.asksOf,
    find: line.find,
    state: line.state,
    read: line.read,
    offer: line.offer,
    later: line.later,
    recall: line.recall,
    entity: line.entity,
    screen: line.screen,
    mine: line.secrets,
    talk: between.talk,
    use: line.use,
  });
  const origin = remote({
    home,
    project: work.find,
    git: place.git,
    store: place.store,
    wish: wanted.tell,
    carry: between.carry,
  });
  // A limit of an account on this machine counts only here.
  const here = memory();
  const sends = models({
    providers: { claude: anthropic, codex: openai, chatgpt },
    wire: fetch,
    signIn: signIns.read,
    news: payer.heard,
    accounts: settings.data.accounts,
    limits: here.limits,
  });
  const sender = linkSecrets({ url, key, wire: fetch });
  const exit = outlet({
    dir: join(home, "outlet"),
    door: gateDir,
    mine: line.secrets,
    send: sender.send,
    wish: wanted.tell,
  });
  const watched = gate({
    dir: gateDir,
    signIn: signIns.read,
    send: sends.send,
    git: origin.serve,
    tools: own.serve,
    has: exit.has,
    way: exit.open,
    shut: exit.close,
  });
  const shed = linkPacks({ url, key, wire: fetch });
  const packing = packs({
    home,
    once: runner.once,
    find: shed.find,
    read: shed.read,
    write: shed.write,
    done: shed.done,
    shared: false,
  });
  const ground = bases({
    home,
    door: gateDir,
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
  const files = hub({
    talk: between.talk,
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
    talk: between.talk,
  });
  const inside = boxes({
    ready: runner.ready,
    start: runner.start,
    end: runner.end,
    door: gateDir,
    project: work.find,
    place: files.open,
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
  const player = script({
    pace: 40,
    recall: line.recall,
    entity: line.entity,
    screen: line.screen,
    wish: wanted.tell,
  });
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
    save: files.save,
    bring: files.bring,
    first: files.first,
    own: files.own,
    changed: safe.changed,
    skills: safe.skills,
    give: added.give,
    check: inside.check,
    listen: wanted.listen,
    words: line.words,
    recall: line.recall,
    next: line.next,
    wait: line.wait,
    read: line.read,
    says: line.says,
    grow: line.grow,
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
    signIn: signIns.read,
    works: signIns.works,
    needs: work.needs,
    wire: fetch,
    looked: line.looked,
    pressed: line.pressed,
  });
  const keeper = warm({
    claude: program.file,
    codex: second.file,
    guests: mine.list,
    needs: work.needs,
    works: signIns.works,
  });
  const cleaner = clear({ home, gone: line.gone, git: place.git, volume: tool.dropVolume });
  return createScope({
    signal,
    capsules: [
      lock({ file: join(home, "lock.db") }),
      ...collects.parts,
      traces({ dir: join(home, "traces"), also: collects.add }),
      work,
      line,
      counts,
      tool,
      fast,
      place,
      parts,
      second,
      plans,
      far,
      closer,
      signIns,
      here,
      sends,
      payer,
      wanted,
      own,
      between,
      origin,
      sender,
      exit,
      watched,
      shed,
      packing,
      ground,
      safe,
      added,
      files,
      inside,
      program,
      player,
      coder,
      other,
      mine,
      third,
      plain,
      box,
      looker,
      keeper,
      cleaner,
    ],
  });
});
