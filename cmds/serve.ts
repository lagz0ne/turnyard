import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { run, serve } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import packages from "root/bun.lock" with { type: "text" };
import { z } from "zod/mini";

import { claude } from "@/agents/claude";
import { kit } from "@/agents/claude/kit";
import { push } from "@/agents/push";
import { script } from "@/agents/script";
import { host } from "@/host";
import { accounts } from "@/host/accounts";
import { bases } from "@/host/bases";
import { boxes } from "@/host/boxes";
import { docker } from "@/host/docker";
import { folders } from "@/host/folders";
import { gate } from "@/host/gate";
import { probe } from "@/host/probe";
import { projects, settingsShape } from "@/host/projects";
import { remote } from "@/host/remote";
import { saves } from "@/host/saves";
import { wishes } from "@/host/wishes";
import { lock } from "@/stores/lock";
import { memory } from "@/stores/memory";
import { sqlite } from "@/stores/sqlite";
import { api } from "@/surfaces/api";
import { harness } from "@/thread/harness";
import { traces } from "@/traces";

import { envShape } from "./env";

// The server, with one host in it. Only this file names a store, an agent or a surface.

await run(async ({ env, stdout, signal }) => {
  const {
    TURNYARD_HOME: home,
    TURNYARD_PORT: port,
    TURNYARD_PLACES: places,
    TURNYARD_AGENT: agent,
    TURNYARD_CLAUDE_MODEL: model,
    ANTHROPIC_BASE_URL: provider,
    PATH,
    HOME,
    DOCKER_HOST,
  } = envShape.parse(env);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const keyFile = join(home, "key");
  await writeFile(keyFile, crypto.randomUUID(), { flag: "wx", mode: 0o600 }).catch(() => undefined);
  await chmod(keyFile, 0o600);
  const key = (await readFile(keyFile, "utf8")).trim();

  const store = sqlite({ file: join(home, "turnyard.db") });
  const here = memory();
  const outside = push({ file: join(home, "pushes.jsonl") });
  const player = script({ pace: 40 });
  const kept = await readFile(join(home, "turnyard.json"), "utf8").catch(() => '{"projects":{}}');
  const settings = settingsShape.safeParse(JSON.parse(kept));
  if (!settings.success) throw new Error(`turnyard.json: ${z.prettifyError(settings.error)}`);

  const work = projects({ all: settings.data.projects });
  const machine = { PATH, HOME, DOCKER_HOST };
  const tool = docker({ home, env: machine });
  const place = folders({ home, once: tool.once });
  const wanted = wishes();
  const origin = remote({
    home,
    project: work.find,
    git: place.git,
    store: place.store,
    wish: wanted.tell,
  });
  const signIns = accounts({ dir: join(home, "accounts") });
  const way = join(home, "gate");
  const watched = gate({
    dir: way,
    provider,
    wire: fetch,
    signIn: signIns.read,
    git: origin.serve,
  });
  const ground = bases({
    home,
    door: way,
    project: work.find,
    way: watched.openWay,
    once: tool.once,
    git: place.git,
    newest: place.newest,
    has: place.has,
    place: place.open,
  });
  const safe = saves({
    project: work.find,
    open: ground.open,
    has: place.has,
    once: tool.once,
  });
  const inside = boxes({
    command: tool.command,
    ready: tool.ready,
    flags: tool.flags,
    door: way,
    env: machine,
    project: work.find,
    place: ground.open,
    gate: watched.open,
  });
  const packed = {
    // Only the program file needs a place for it: `bun install` has it in the source.
    dir: Bun.isStandaloneExecutable ? join(home, "claude-code") : undefined,
    lock: packages,
  };
  const finder = kit(packed);
  const code = await createScope({ signal, capsules: [finder] }).run(finder.find, { signal });
  const program = kit({ ...packed, given: code && (await import(code)) });
  const coder = claude({ model, box: inside.open, kit: program.load });
  const core = harness({
    threads: store.threads,
    queue: store.queue,
    timers: store.timers,
    limits: store.limits,
    list: store.list,
    live: here.live,
    acts: [outside.act, origin.act],
    hosts: { here: places },
    agent,
    rule: work.rule,
  });
  const box = host({
    name: "here",
    agents: [player.work, coder.work],
    save: safe.save,
    bring: safe.bring,
    listen: wanted.listen,
    starts: core.hostStarts,
    next: core.next,
    wait: core.wait,
    read: core.read,
    says: core.hostSays,
    grow: core.grow,
  });
  const looker = probe({
    name: "here",
    docker: tool.version,
    image: tool.image,
    agent: program.look,
    signIn: signIns.read,
    needs: work.needs,
    wire: fetch,
    looked: core.hostLooked,
    pressed: core.pressed,
  });
  const calls = api({
    key,
    send: core.send,
    tell: core.tell,
    state: core.state,
    find: core.find,
    read: core.read,
    follow: core.follow,
    why: core.why,
    hosts: core.machines,
    press: core.press,
  });
  const door = serve({
    port,
    // Only this machine. A page or a phone comes in through your own proxy.
    hostname: "127.0.0.1",
    handlers: [calls],
    paths: ["/threads", "/threads/*", "/hosts", "/hosts/*"],
    stdout,
  });
  return createScope({
    signal,
    capsules: [
      lock({ file: join(home, "lock.db") }),
      traces({ dir: join(home, "traces") }),
      door,
      store,
      here,
      outside,
      core,
      player,
      work,
      tool,
      place,
      safe,
      ground,
      wanted,
      origin,
      signIns,
      watched,
      inside,
      program,
      coder,
      box,
      looker,
      calls,
    ],
  });
});
