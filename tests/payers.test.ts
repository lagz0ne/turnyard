import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";

import { codexPlan } from "@/agents/codex/plan";
import { accounts } from "@/host/accounts";
import { payers, type Word } from "@/host/payers";
import { projects, settingsShape } from "@/host/projects";
import { seal } from "@/seal";

import { makeRenewer, signIn } from "./chatgpt";
import { makeGuests } from "./house";

// Who pays for the next run, after all that a provider can say about an account.

const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const KEY = "sk-ant-api03-key";
const PLAN = "sk-ant-oat01-plan";

/** One project with these accounts, and what each one has as its sign-in. */
const begin = async (
  shop: { accounts: string[]; backup?: { ended?: string; full?: string } },
  secrets: Record<string, string>,
  env: Record<string, string> = {},
  limits: Record<string, { models: string[] }> = {},
) => {
  const home = await mkdtemp(join(tmpdir(), "turnyard-payers-"));
  const official = capsule({
    label: "payers.official",
    exports: {
      load: operation({
        label: "payers.load",
        run: () => Promise.resolve({ file: resolve("node_modules/.bin/codex") }),
      }),
    },
  });
  const work = projects({ all: settingsShape.parse({ projects: { shop } }).projects });
  const plans = codexPlan({ program: official.load, env });
  const closer = seal({ secret: "a seal for the tests, long enough" });
  const signIns = accounts({
    dir: join(home, "accounts"),
    close: closer.close,
    open: closer.open,
    enter: plans.enter,
    pass: plans.pass,
  });
  const mine = makeGuests({
    other: { command: ["sh"] },
    second: { command: ["sh"], calls: "codex" },
    missing: { command: ["no-such-agent"] },
    deep: { command: ["sh"], calls: "codex", model: "deep/seek" },
  });
  const paused: string[] = [];
  const payer = payers({
    paused: operation({ label: "payers.pausedNow", run: async () => paused }),
    project: work.find,
    list: work.list,
    free: ["script"],
    guest: mine.find,
    guests: mine.list,
    signIn: signIns.read,
    limits,
  });
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      official,
      work,
      mine,
      plans,
      closer,
      signIns,
      payer,
    ],
  }).ready;
  closers.push(() => scope.close());

  const save = (name: string, token: string, proxy?: { url: string }) =>
    scope.run(signIns.save, { input: { name, token, proxy } });
  for (const [name, token] of Object.entries(secrets)) await save(name, token);

  return {
    home,
    save,
    pick: (choice?: string, agent = "claude") =>
      scope.run(payer.pick, { input: { project: "shop", agent, choice } }),
    choose: (account: string, agent = "claude", project = "shop") =>
      scope.run(payer.choose, { input: { project, agent, account } }),
    offers: () => scope.run(payer.offers),
    paused,
    hear: async (account: string, word: Word) => {
      const known = await scope.run(signIns.read, { input: { name: account } });
      await scope.run(payer.heard, { input: { account, signIn: known, word } });
    },
  };
};

const refused = { kind: "refused" } as const;
const works = { kind: "works" } as const;
const full = (ms: number) => ({ kind: "full", until: Date.now() + ms }) as const;

test("the first account that fits pays, or the one that you chose", async () => {
  const { pick, choose } = await begin(
    { accounts: ["work", "other", "codex"] },
    { work: PLAN, other: KEY, codex: "sk-proj-a" },
  );
  expect(await pick()).toEqual({ account: "work", spare: false });
  expect(await pick("other")).toEqual({ account: "other", spare: false });
  expect(await pick(undefined, "codex")).toEqual({ account: "codex", spare: false });
  // The project does not name it any more, or it works in another agent.
  expect(await pick("old")).toEqual({ account: "work", spare: false });
  expect(await pick("codex")).toEqual({ account: "work", spare: false });

  expect(await choose("other")).toBeUndefined();
  expect(await choose("old")).toContain('The project "shop" has no account "old".');
  expect(await choose("work", "claude", "blog")).toContain('The project "blog" has no account');
  expect(await choose("codex")).toBe('"codex" works only in codex.');
  expect(await choose("work", "script")).toBe('The agent "script" has no account.');
});

test("an account that you paused is no backup", async () => {
  const { pick, hear, paused } = await begin(
    { accounts: ["work", "key"], backup: { ended: "key" } },
    { work: PLAN, key: KEY },
  );
  await hear("work", refused);

  paused.push("key");
  expect(await pick()).toEqual({ account: "work", spare: false });

  paused.pop();
  expect(await pick()).toMatchObject({ account: "key" });
});

test("a backup pays when an account ended, until it works again", async () => {
  const { pick, hear, save, choose } = await begin(
    { accounts: ["work", "key"], backup: { ended: "key" } },
    { work: PLAN, key: KEY },
  );
  const other = { account: "key", instead: { account: "work", why: "ended" }, spare: false };

  await hear("work", refused);
  expect(await pick()).toEqual(other);

  // You sign in again: another sign-in is in its place.
  await save("work", `${PLAN}-new`);
  expect(await pick()).toEqual({ account: "work", spare: false });

  await hear("work", refused);
  await hear("work", refused);
  expect(await pick()).toEqual(other);
  // You choose it once more: then it gets a new chance.
  expect(await choose("work")).toBeUndefined();
  expect(await pick("work")).toEqual({ account: "work", spare: false });

  await hear("work", refused);
  await hear("work", works);
  expect(await pick()).toEqual({ account: "work", spare: false });
});

test("with no backup that can pay, the account tries again", async () => {
  const { pick, hear } = await begin(
    { accounts: ["work", "key"], backup: { ended: "key" } },
    { work: PLAN, key: KEY },
  );
  await hear("work", full(60_000));
  expect(await pick()).toEqual({ account: "work", spare: false });

  await hear("key", refused);
  await hear("work", refused);
  expect(await pick()).toEqual({ account: "work", spare: false });
});

test("a full plan waits, or an API key pays until it has room", async () => {
  const { pick, hear } = await begin(
    { accounts: ["work", "key"], backup: { full: "key" } },
    { work: PLAN, key: KEY },
  );
  expect(await pick()).toEqual({ account: "work", spare: true });

  await hear("work", full(60_000));
  expect(await pick()).toEqual({
    account: "key",
    instead: { account: "work", why: "full" },
    spare: false,
  });
  await hear("work", full(-1));
  expect(await pick()).toEqual({ account: "work", spare: true });
});

test("a proxy can pay for a full plan too", async () => {
  const { pick, hear, save } = await begin(
    { accounts: ["work", "door"], backup: { full: "door" } },
    { work: PLAN },
  );
  await save("door", "door-key", { url: "http://127.0.0.1:9" });
  expect(await pick()).toEqual({ account: "work", spare: true });
  await hear("work", full(60_000));
  expect(await pick()).toMatchObject({ account: "door" });
});

test("a second plan never pays for a full one", async () => {
  const { pick } = await begin(
    { accounts: ["work", "home"], backup: { full: "home" } },
    { work: PLAN, home: PLAN },
  );
  await expect(pick()).rejects.toThrow('must be an API key, and "home" is a plan');
});

test("a project cannot name a backup that is not one of its accounts", () => {
  const shop = { accounts: ["work"], backup: { ended: "home" } };
  expect(settingsShape.safeParse({ projects: { shop } }).error?.issues[0]?.message).toBe(
    "A backup must be one of the accounts of its project.",
  );
});

test("nobody signed in: no backup hides that", async () => {
  const { pick, choose } = await begin(
    { accounts: ["work", "key"], backup: { ended: "key" } },
    { key: KEY },
  );
  await expect(pick()).rejects.toThrow("turnyard login work");
  expect(await choose("work")).toContain("turnyard login work");
});

test("a ChatGPT plan that was refused renews once, and ends when it cannot", async () => {
  const renewer = makeRenewer();
  closers.push(renewer.close);
  const { home, pick, hear } = await begin(
    { accounts: ["plan", "key"], backup: { ended: "key" } },
    { key: "sk-proj-a" },
    renewer.env,
  );
  const folder = join(home, "accounts", "plan");
  await signIn(folder, 864_000);
  await hear("plan", refused);
  expect(renewer.asked).toEqual(["again-0"]);
  expect(await pick(undefined, "codex")).toEqual({ account: "plan", spare: false });

  renewer.end();
  await hear("plan", refused);
  await hear("plan", refused);
  expect(renewer.asked).toHaveLength(2);
  const other = { account: "key", instead: { account: "plan", why: "ended" }, spare: false };
  expect(await pick(undefined, "codex")).toEqual(other);

  // Its folder is there, and nobody is signed in.
  await writeFile(join(folder, "auth.json"), "{}");
  expect(await pick(undefined, "codex")).toEqual(other);
});

test("an agent of yours needs an API key or a proxy for its kind of calls", async () => {
  const { pick, choose, offers, hear } = await begin(
    { accounts: ["work", "other", "codex"], backup: { ended: "work", full: "other" } },
    { work: PLAN, other: KEY, codex: "sk-proj-a" },
  );
  expect(await pick(undefined, "other")).toEqual({ account: "other", spare: false });
  expect(await pick("work", "other")).toEqual({ account: "other", spare: false });
  expect(await pick(undefined, "second")).toEqual({ account: "codex", spare: false });
  expect(await choose("other", "other")).toBeUndefined();
  expect(await choose("work", "other")).toBe('"work" works only in claude.');
  expect(await choose("codex", "other")).toBe('"codex" pays only for the calls of codex.');

  // The one that is not on this machine is no offer.
  const all = await offers();
  expect(all.filter(({ accounts }) => accounts.length)).toEqual([
    { project: "shop", agent: "claude", accounts: ["work", "other"] },
    { project: "shop", agent: "codex", accounts: ["codex"] },
    { project: "shop", agent: "other", accounts: ["other"] },
    { project: "shop", agent: "second", accounts: ["codex"] },
    { project: "shop", agent: "deep", accounts: ["codex"] },
  ]);
  // A plan cannot be its backup.
  await hear("other", refused);
  expect(await pick(undefined, "other")).toEqual({ account: "other", spare: false });

  const plan = await begin({ accounts: ["work"] }, { work: PLAN });
  await expect(plan.pick(undefined, "other")).rejects.toThrow("for the calls of claude.");
  await expect(plan.pick(undefined, "codex")).rejects.toThrow("works in codex: work.");
});

test("an account for some models pays for these first, and for no other", async () => {
  const signedIn = { chat: "sk-proj-a", router: "sk-proj-b", third: "sk-proj-c" };
  const limits = { router: { models: ["deep/seek"] }, third: { models: ["a/b"] } };
  const accounts = ["third", "chat", "router"];
  const { pick, choose } = await begin({ accounts }, signedIn, {}, limits);
  expect(await pick(undefined, "deep")).toEqual({ account: "router", spare: false });
  expect(await pick("chat", "deep")).toEqual({ account: "chat", spare: false });
  expect(await pick("third", "deep")).toEqual({ account: "router", spare: false });
  expect(await choose("third", "deep")).toBe('"third" pays only for these models: a/b.');

  // Nobody knows the model of these before they call, so one with no list pays.
  expect(await pick(undefined, "codex")).toEqual({ account: "chat", spare: false });
  expect(await pick(undefined, "second")).toEqual({ account: "chat", spare: false });
  const alone = await begin({ accounts: ["third"] }, signedIn, {}, limits);
  expect(await alone.pick(undefined, "codex")).toEqual({ account: "third", spare: false });
});
