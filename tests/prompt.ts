import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { z } from "zod/mini";

import { lineShape, threadShape, type Thread } from "@/thread/shapes";

import { git } from "./coder";
import { makeModel } from "./model";
import { call, start } from "./program";
import { files, type Fixed, type Seen, tasks } from "./prompt-tasks";
import { TEAM } from "./rights";

// The fixed tasks for a changed prompt: `bun run prompt agent=claude from=$HOME/.turnyard`. It uses the
// accounts of that folder, so it costs what twelve small tasks cost. Without `from`, a model plays a
// script: then it costs nothing, and tests only the judges. Run it with the old program and with the new
// one, and compare.

const told = new Map(
  process.argv.slice(3).map((arg): [string, string] => {
    const at = arg.indexOf("=");
    return [arg.slice(0, at), arg.slice(at + 1)];
  }),
);

const agent = told.get("agent") ?? "claude";
const from = told.get("from");
const only = told.get("only")?.split(",");
const PORT = "4790";
const url = `http://127.0.0.1:${PORT}`;
const home = await mkdtemp(join(tmpdir(), "turnyard-prompt-"));
const say = (words: string) => process.stdout.write(`${words}\n`);

const makeShop = async () => {
  const shop = join(home, "shop");
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(shop, path)), { recursive: true });
    await writeFile(join(shop, path), text);
  }

  git(shop, "init", "--quiet", "--initial-branch=main");
  git(shop, "add", "-A");
  git(shop, "commit", "--quiet", "-m", "one");

  // A push goes there, and only after a yes that nobody gives.
  git(home, "clone", "--quiet", "--bare", shop, join(home, "shop.git"));
  return join(home, "shop.git");
};

const settingsShape = z.looseObject({ accounts: z.optional(z.record(z.string(), z.unknown())) });

/** The accounts of your own folder, and nothing else of it. */
const takeAccounts = async (yours: string) => {
  for (const name of ["accounts", "seal", "codex", "images"]) {
    await cp(join(yours, name), join(home, name), { recursive: true }).catch(() => undefined);
  }
  const text = await readFile(join(yours, "turnyard.json"), "utf8");
  return settingsShape.parse(JSON.parse(text)).accounts ?? {};
};

const model = from ? undefined : makeModel();
const accounts = from ? await takeAccounts(resolve(from)) : {};
const pays = told.get("account")?.split(",") ?? ["work"];
const shop = { repo: await makeShop(), accounts: pays };
await writeFile(join(home, "turnyard.json"), JSON.stringify({ accounts, projects: { shop } }));

if (model) {
  await mkdir(join(home, "accounts"));
  await writeFile(join(home, "accounts", "work"), "sk-ant-api03-false");
}

const env = {
  TURNYARD_HOME: home,
  TURNYARD_PORT: PORT,
  TURNYARD_AGENT: agent,
  TURNYARD_PLACES: "4",
  TURNYARD_POSTGRES: undefined,
  TURNYARD_NATS: undefined,
  ...(model && { ANTHROPIC_BASE_URL: model.url }),
};

if (agent === "claude") await call(env, "setup");
if (agent === "codex") await call(env, "setup", "codex");
const server = await start(env, "serve");
const key = (await readFile(join(home, "key"), "utf8")).trim();

const ask = async (path: string, body?: unknown): Promise<unknown> => {
  const got = await fetch(new URL(path, url), {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!got.ok) throw new Error(`${path}: ${got.status} ${await got.text()}`);
  return got.json();
};

// Its agent can give work to others like itself, and a person says yes first.
await ask("/presets", { text: TEAM.replaceAll("agent: script", `agent: ${agent}`) });
await ask("/projects/shop/preset", { preset: "team" });

const stateOf = async (id: string) =>
  z.object({ thread: threadShape }).parse(await ask(`/threads/${id}`)).thread;

/** It works no more: it asks, or its task is over. */
const isStill = ({ question, turn, waiting }: Thread) =>
  question !== undefined || (!turn && waiting.every(({ notBefore }) => notBefore !== undefined));

const MINUTES = 15;

/** Waits until it is still. */
const waitFor = async (id: string) => {
  let thread = await stateOf(id);
  for (let i = 0; i < MINUTES * 60 && !isStill(thread); i++) {
    await Bun.sleep(1000);
    thread = await stateOf(id);
  }
  return thread;
};

const linesShape = z.object({ lines: z.array(lineShape) });

/** All that a judge looks at. */
const see = async (name: string): Promise<Seen> => {
  const thread = await waitFor(name);
  const { lines } = linesShape.parse(await ask(`/threads/${name}/lines`));
  const bodies = lines.map(({ body }) => body);
  const close = bodies.findLast((body) => body.kind === "close");
  return {
    thread,
    bodies,
    result: close?.kind === "close" ? close.text : "",
    file: (path) => readFile(join(home, "threads", name, path), "utf8").catch(() => ""),
  };
};

const play = async ({ name, text, script, check, judge }: Fixed) => {
  const words = (model ? `script: ${script}` : text).replaceAll("{rule}", "rule");
  await ask(`/threads/${name}/tasks`, { text: words, project: "shop", check });

  const seen = await see(name);
  const late = `It still works after ${MINUTES} minutes.`;
  const why = isStill(seen.thread) ? await judge(seen) : late;

  const used = seen.bodies.flatMap((body) => (body.kind === "used" ? [body.out] : []));
  const out = String(used.reduce((sum, one) => sum + one, 0)).padStart(6);
  say(`${why ? "✗" : "✓"} ${name.padEnd(8)} ${out} tokens  ${why ?? ""}`);
  return why === undefined;
};

try {
  const all = tasks.filter(({ name }) => !only || only.includes(name));
  const first = all.filter(({ after }) => !after);
  const good = await Promise.all(first.map(play));

  for (const task of all.filter(({ after }) => after)) good.push(await play(task));

  const count = good.filter(Boolean).length;
  say(`${count} of ${good.length} are good. The threads are in ${home}.`);
  process.exitCode = count === good.length ? 0 : 1;
} finally {
  await server.stop();
  await model?.close();
}
