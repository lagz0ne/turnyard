import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { makeHouse } from "./house";
import { makeBrowser, makeHub } from "./hub";
import { enter } from "./phone";

// Tasks from an issue, over real ports, with a small GitHub of ours.

const closers: (() => Promise<unknown>)[] = [];

/** Stops all that runs. */
const stop = async () => {
  for (const close of closers.splice(0).toReversed()) await close();
};

afterEach(stop);

const makeHome = () => mkdtemp(join(tmpdir(), "turnyard-bridge-"));

const unescape = (text: string) => text.replaceAll("&quot;", '"').replaceAll("&amp;", "&");

/** The form that makes the app. */
const formOf = (text: string) => {
  const action = new URL(unescape(/action="([^"]+)"/.exec(text)?.[1] ?? ""));
  const manifest = JSON.parse(unescape(/name="manifest" value="([^"]+)"/.exec(text)?.[1] ?? ""));
  return { manifest, state: action.searchParams.get("state") ?? "" };
};

type Hub = ReturnType<typeof makeHub>;

const makeAll = async ({ hub = makeHub(), home }: { hub?: Hub; home?: string } = {}) => {
  const house = await makeHouse({ github: { person: "lagz0ne", hub }, home });
  closers.push(house.close);
  /** A browser that is signed in. */
  const signIn = async () => {
    const { out } = await house.line(["phone", "mine", "--json"]);
    const { cookie } = await enter(house.url, JSON.parse(out).link);

    const browser = makeBrowser(house.url);
    const [name = "", value = ""] = cookie.split("=");
    browser.jar.set(name, value);
    return browser;
  };
  return { ...house, hub, signIn };
};

type All = Awaited<ReturnType<typeof makeAll>>;

/** You make the app, and install it in the repository. */
const connect = async ({ hub, signIn }: All) => {
  const mine = await signIn();
  const { manifest, state } = formOf((await mine.open("/github/tasks")).text);
  const made = await mine.open(hub.create(manifest, state));
  hub.pick("shop");
  return { mine, manifest, made };
};

const THREAD = "home-issue-12";

test("a comment of yours is a task, and the question and the result are comments too", async () => {
  const all = await makeAll();
  const { hub, line } = all;
  hub.write("stranger", "It started on Monday.");
  await connect(all);

  const first = hub.write("lagz0ne", "/turnyard ask Which, @you? | by name | by price");
  await expect
    .poll(hub.told)
    .toEqual([
      "Which, @\u200byou?\n\n1. by name\n2. by price\n\nAnswer with `/answer 1`, or `/answer` and your words.",
    ]);
  expect(hub.eyes).toEqual([first.id]);
  const before = (await line(["read", THREAD])).out;
  expect(before).toContain("The search is slow");
  // Strangers write here, and read the answers.
  expect(await (await all.ask("GET", `/threads/${THREAD}`)).json()).toMatchObject({
    thread: { outside: true },
  });
  expect(before).toContain("stranger wrote:\n> It takes 3 seconds.\n> Please help.");
  expect(before).toContain("> It started on Monday.");

  hub.write("lagz0ne", "/answer 2");
  await expect.poll(() => hub.told().at(-1)).toBe('Done, with "by price".');
  expect((await line(["read", THREAD])).out).toContain("by price");

  // The agent knows the first part already.
  hub.write("stranger", "It is fast here too.");
  hub.write("lagz0ne", "/turnyard say Thanks");
  await expect.poll(() => hub.told().at(-1)).toBe("Done.");
  const [, , more = ""] = (await line(["read", THREAD])).out.split("This task comes from");
  expect(more).toContain("> It is fast here too.");
  expect(more).not.toContain("Please help.");
});

test("only your own words count, and you hear why others do not", async () => {
  const all = await makeAll();
  const { hub, line } = all;
  await connect(all);

  hub.write("stranger", "/turnyard say Mine");
  hub.write("lagz0ne", "I would use /turnyard for this.");
  hub.write("lagz0ne", "/turnyard say Robot", { id: 3, name: "Helper" });
  const changed = hub.write("lagz0ne", "/turnyard say Changed");
  changed.updated_at = new Date(Date.now() + 2000).toISOString().replace(/\.\d+Z$/, "Z");
  await expect
    .poll(hub.told)
    .toEqual([
      'I do not take this one: the app "Helper" wrote it, and not you.',
      "I do not take a comment that changed. Write a new one.",
    ]);

  hub.write("lagz0ne", "/turnyard");
  hub.write("lagz0ne", "/answer 1");
  await expect
    .poll(() => hub.told().slice(2))
    .toEqual(["A task needs words.", "No question waits here."]);
  expect((await line(["list"])).out).not.toContain(THREAD);

  hub.write("lagz0ne", "/turnyard ask Which? | red");
  await expect.poll(() => hub.told().at(-1)).toContain("1. red");
  hub.write("lagz0ne", "/answer");
  await expect.poll(() => hub.told().at(-1)).toBe("An answer needs words.");
  hub.write("lagz0ne", "/stop");
  await expect.poll(() => hub.told().at(-1)).toBe("This task is over: stopped.");
  hub.write("lagz0ne", "/answer 1");
  await expect.poll(() => hub.told().at(-1)).toMatch(/is not open/);
  hub.write("lagz0ne", "/stop");
  await expect.poll(() => hub.told().at(-1)).toMatch(/./);
});

test("what you write on the page stays out of the issue", async () => {
  const all = await makeAll();
  const { hub, line } = all;
  await connect(all);
  hub.write("lagz0ne", "/turnyard say Open");
  await expect.poll(hub.told).toEqual(["Done."]);

  await line(["send", THREAD, "--wait", "say Private"]);
  await line(["send", THREAD, "--wait", "ask Private? | yes"]);
  await line(["answer", THREAD, "1", "--wait"]);
  hub.write("lagz0ne", "/turnyard say Open again");
  await expect.poll(hub.told).toEqual(["Done.", "Done."]);
});

test("a repository that you did not pick, and an issue that is locked, stop nothing", async () => {
  const all = await makeAll();
  const { hub, line } = all;
  await connect(all);
  hub.pick();
  hub.write("lagz0ne", "/turnyard say Early");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(hub.eyes).toEqual([]);

  hub.lock(true);
  hub.pick("shop");
  await expect.poll(async () => (await line(["list"])).out).toMatch(/rests +home-issue-12/);
  expect(hub.told()).toEqual([]);

  hub.lock(false);
  hub.write("lagz0ne", "/answer 1");
  await expect.poll(() => hub.told().at(-1)).toBe("No question waits here.");
});

test("after a stop of the server and a lost answer, each task and each comment is there once", async () => {
  const home = await makeHome();
  const one = await makeAll({ home });
  const { hub } = one;
  await connect(one);
  hub.write("lagz0ne", "/turnyard say One");
  await expect.poll(hub.told).toEqual(["Done."]);

  // GitHub writes the comment, and we do not hear it.
  hub.cut();
  hub.write("lagz0ne", "/turnyard say Two");
  await expect.poll(hub.told).toEqual(["Done.", "Done."]);
  await stop();

  // You write while the server is off.
  hub.write("lagz0ne", "/turnyard say Three");
  hub.breaks(true);
  const two = await makeAll({ home, hub });
  hub.breaks(false);
  await stop();
  const three = await makeAll({ home, hub });
  await expect.poll(hub.told).toEqual(["Done.", "Done.", "Done."]);
  const { out } = await three.line(["read", THREAD]);
  expect(out.match(/This task comes from/g)).toHaveLength(3);
  expect(two.home).toBe(three.home);
});

test("only who is signed in can make the app, and then pick more repositories", async () => {
  const all = await makeAll();
  const { hub, url } = all;
  expect(await makeBrowser(url).open("/github/tasks")).toMatchObject({
    status: 303,
    to: "http://127.0.0.1/in",
  });

  hub.signIn("stranger");
  const { mine, manifest, made } = await connect(all);
  expect(manifest).toMatchObject({
    name: "Turnyard tasks 127.0.0.1",
    default_permissions: { issues: "write" },
    public: false,
  });
  expect(made).toMatchObject({ status: 403 });

  hub.signIn("lagz0ne");
  const again = await connect(all);
  const pick = { status: 303, to: `${hub.url}/apps/turnyard-tasks/installations/new` };
  expect(again.made).toMatchObject(pick);
  expect(await mine.open("/github/tasks")).toMatchObject(pick);
  const { jar } = again.mine;
  const [state = ""] = (jar.get("turnyard-github") ?? "").split(".");
  expect(await again.mine.open(`/github/tasks/made?code=late&state=${state}`)).toMatchObject(pick);
});
