import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { exits } from "@tinkered/cli/test";
import { type Clock, createScope } from "@tinkered/core";

import { acp } from "@/agents/acp";
import { claude } from "@/agents/claude";
import { kit } from "@/agents/claude/kit";
import { codexPlan } from "@/agents/codex/plan";
import { codexProgram } from "@/agents/codex/program";
import { command } from "@/agents/command";
import { npm } from "@/agents/npm";
import { script } from "@/agents/script";
import { host } from "@/host";
import { accounts } from "@/host/accounts";
import { bases } from "@/host/bases";
import { boxes } from "@/host/boxes";
import { clear } from "@/host/clear";
import { copies } from "@/host/copies";
import { folders } from "@/host/folders";
import { gate } from "@/host/gate";
import { models } from "@/host/models";
import { outlet } from "@/host/outlet";
import { packs } from "@/host/packs";
import { payers } from "@/host/payers";
import { probe } from "@/host/probe";
import { projects } from "@/host/projects";
import { remote } from "@/host/remote";
import { saves } from "@/host/saves";
import { tools } from "@/host/tools";
import { wishes } from "@/host/wishes";
import { linkClient } from "@/link/client";
import { enter } from "@/link/enter";
import { hub, hubGit } from "@/link/hub";
import { linkKeys } from "@/link/keys";
import { linkPacks } from "@/link/packs";
import { linkSecrets } from "@/link/secrets";
import { numbers } from "@/numbers";
import { seal } from "@/seal";
import { memory } from "@/stores/memory";
import { traces } from "@/traces";

import { makeGuests, makeRunner, signInAll } from "./house";

// The machine of `cmds/host.ts` in this process. It joined a server, and has its own folder.

/** Joins a server with a code. */
export const joinAs = async (url: string, code: string, home?: string) => {
  const own = home ?? (await mkdtemp(join(tmpdir(), "turnyard-ship-")));
  const way = enter({ file: join(own, "host.json"), wire: fetch });
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), way],
  }).ready;

  const got = await scope.run(way.join, { input: { url, code } });
  const kept = await scope.run(way.read);

  await scope.close();
  return { home: own, got, kept };
};

export const makeShip = async (options: {
  home: string;
  /** The real Claude Code, with this address in place of its provider. */
  claude?: string;
  /** Its accounts, each with its sign-in. */
  secrets?: Record<string, string>;
  places?: number;
  /** The limits of its own accounts. */
  accounts?: Record<string, { calls: number }>;
  /** The agents that you bring to it. */
  guests?: Record<string, unknown>;
  /** The way to the server, with its cuts. */
  wire?: typeof fetch;
  clock?: Clock.Handle;
  /** A base that took this long gets a pack. */
  worth?: number;
}) => {
  const { home, claude: provider = "http://127.0.0.1:9", secrets = {}, places = 1 } = options;
  const { wire = fetch } = options;
  const way = enter({ file: join(home, "host.json"), wire: fetch });
  const kept = await createScope({ capsules: [way] }).run(way.read);
  if (!kept) throw new Error("This machine did not join.");

  const { url, name, key } = kept;
  const told: (string | undefined)[] = [];
  const mine = makeGuests(options.guests);
  const work = projects({ all: {} });
  const line = linkClient({
    url,
    key,
    wire,
    learn: work.learn,
    tell: (trouble) => void told.push(trouble),
  });
  const { tool, fast, runs, runner } = makeRunner(home, { PATH: process.env.PATH });
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${url}/link/git/.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Bearer ${key}`,
  };
  const place = folders({ home, runner: runs, once: runner.once, gitEnv });
  const parts = npm({ lock: await readFile("bun.lock", "utf8"), wire: fetch });
  const from = { parts: parts.find, get: parts.get, there: parts.isThere };
  const second = codexProgram({
    dir: join(home, "codex"),
    source: resolve("node_modules"),
    ...from,
  });
  const plans = codexPlan({ program: second.load, env: { PATH: process.env.PATH } });
  const far = linkKeys({ url, key, wire });
  const closer = seal({ secret: "a seal for the tests, long enough" });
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
    limits: options.accounts,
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
  const here = memory();
  const sends = models({
    providers: { claude: provider, codex: provider, chatgpt: `${provider}/plan` },
    wire: fetch,
    signIn: signIns.read,
    news: payer.heard,
    accounts: options.accounts,
    limits: here.limits,
  });
  const sender = linkSecrets({ url, key, wire });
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
  const shed = linkPacks({ url, key, wire });
  const packing = packs({
    home,
    once: runner.once,
    find: shed.find,
    read: shed.read,
    write: shed.write,
    done: shed.done,
    shared: false,
    worth: options.worth,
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
  const program = kit(from);
  const player = script({
    pace: 0,
    recall: line.recall,
    entity: line.entity,
    screen: line.screen,
    wish: wanted.tell,
  });
  const coder = claude({ box: inside.open, kit: program.load });
  const third = acp({
    find: mine.find,
    load: mine.load,
    box: inside.open,
    listen: wanted.listenAsk,
  });
  const counts = numbers({ keep: line.counted });
  const plain = command({ run: inside.bare });
  const box = host({
    name,
    places,
    offers: payer.offers,
    agents: [player.work, coder.work, third.work, plain.work],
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

  await signInAll(
    await createScope({ capsules: [parts, second, plans, far, closer, signIns] }).ready,
    signIns,
    secrets,
  );
  const cleaner = clear({ home, gone: line.gone, git: place.git, volume: tool.dropVolume });
  const { clock } = options;
  const scope = await createScope({
    ...(clock ? { clock } : {}),
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      traces({ dir: join(home, "traces") }),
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
      mine,
      third,
      plain,
      box,
      looker,
      cleaner,
    ],
  }).ready;
  return {
    home,
    name,
    /** What it says about its line to the server. */
    told,
    /** The accounts that it knows as paused. */
    paused: () => scope.run(line.paused),
    /** Removes the files of deleted threads now. */
    clear: () => scope.run(cleaner.round),
    pack: () => scope.run(packing.round),
    close: async () => {
      const end = await scope.close();
      if (end.status === "failed") throw end.error;
    },
  };
};
