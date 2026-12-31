import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { run, serve } from "@tinkered/bun";
import { createScope } from "@tinkered/core";

import { push } from "@/agents/push";
import { script } from "@/agents/script";
import { host } from "@/host";
import { lock } from "@/stores/lock";
import { memory } from "@/stores/memory";
import { sqlite } from "@/stores/sqlite";
import { api } from "@/surfaces/api";
import { harness } from "@/thread/harness";
import { traces } from "@/traces";

import { envShape } from "./env";

// The server, with one host in it. Only this file names a store, an agent or a surface.

await run(async ({ env, stdout, signal }) => {
  const { TURNYARD_HOME: home, TURNYARD_PORT: port, TURNYARD_PLACES: places } = envShape.parse(env);
  await mkdir(home, { recursive: true, mode: 0o700 });
  const keyFile = join(home, "key");
  await writeFile(keyFile, crypto.randomUUID(), { flag: "wx", mode: 0o600 }).catch(() => undefined);
  await chmod(keyFile, 0o600);
  const key = (await readFile(keyFile, "utf8")).trim();

  const store = sqlite({ file: join(home, "turnyard.db") });
  const here = memory();
  const outside = push({ file: join(home, "pushes.jsonl") });
  const player = script({ pace: 40 });
  const core = harness({
    threads: store.threads,
    queue: store.queue,
    timers: store.timers,
    limits: store.limits,
    list: store.list,
    live: here.live,
    act: outside.act,
    hosts: { here: places },
    agent: "script",
  });
  const box = host({
    name: "here",
    agents: [player.work],
    starts: core.hostStarts,
    next: core.next,
    wait: core.wait,
    read: core.read,
    says: core.hostSays,
    grow: core.grow,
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
  });
  const door = serve({
    port,
    // Only this machine. A page or a phone comes in through your own proxy.
    hostname: "127.0.0.1",
    handlers: [calls],
    paths: ["/threads", "/threads/*"],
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
      box,
      calls,
    ],
  });
});
