import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vite-plus/test";

import { makeHouse } from "./house";
import { enter } from "./phone";
import { makeWorkspace } from "./workspace";

// Tasks from Slack, over real ports, with a small Slack of ours.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

type Options = {
  slack?: ReturnType<typeof makeWorkspace>;
  home?: string;
  projects?: string[];
};

const makeAll = async ({ slack = makeWorkspace(), home, projects }: Options = {}) => {
  const house = await makeHouse({ chat: { ...slack, projects }, home });
  closers.push(house.close);
  slack.at(house.url);

  const { out } = await house.line(["phone", "mine", "--json"]);
  const { cookie } = await enter(house.url, JSON.parse(out).link);
  /** The page that connects Slack, in a browser that is signed in. */
  const page = async (sent?: Record<string, string>) => {
    const got = await fetch(new URL("/slack", house.url), {
      method: sent ? "POST" : "GET",
      headers: { cookie },
      redirect: "manual",
      ...(sent ? { body: new URLSearchParams(sent) } : {}),
    });
    return { status: got.status, text: await got.text() };
  };
  return { ...house, slack, page };
};

type All = Awaited<ReturnType<typeof makeAll>>;

/** You bring the two texts, and write the code in Slack. */
const connect = async ({ slack, page }: All) => {
  const { text } = await page({ token: slack.TOKEN, secret: slack.SECRET });
  const code = /<code>(me [0-9a-f]{8})<\/code>/.exec(text)?.[1] ?? "";
  await slack.write("U1", code);
  return code;
};

const nameFor = (ts: string) => `home-slack-${ts.replace(".", "-")}`;

describe("connect", () => {
  test("you make the app, bring two texts, and write a code so that it knows you", async () => {
    const all = await makeAll();
    const { slack, page } = all;
    const first = await page();
    const link = /href="([^"]+)"/.exec(first.text)?.[1]?.replaceAll("&amp;", "&") ?? "";
    const manifest = JSON.parse(new URL(link).searchParams.get("manifest_json") ?? "");
    expect(manifest.settings.event_subscriptions).toEqual({
      request_url: "https://turnyard.example/slack/events",
      bot_events: ["app_mention", "message.im"],
    });
    // Slack asks for the address before we know its secret.
    const asks = JSON.stringify({ type: "url_verification", challenge: "abc" });
    expect(await (await slack.callUs(asks)).text()).toBe("abc");
    expect((await slack.callUs("{}")).status).toBe(403);

    expect(await page({ token: "xoxb-wrong", secret: "x" })).toMatchObject({
      status: 400,
      text: expect.stringContaining("did not accept"),
    });
    const code = await connect(all);
    expect(slack.messages.at(-1)?.text).toContain("Now I know you");
    expect((await page()).text).toContain("<b>Ann</b>");
    // The code works once.
    await slack.write("U2", code);
    expect((await page()).text).toContain("<b>Ann</b>");
    expect(await (await slack.callUs(asks)).text()).toBe("abc");

    expect((await page({ off: "1" })).text).toContain("Make the app in Slack");
    expect((await slack.write("U1", "say hi")).status).toBe(403);
  });

  test("only who is signed in can open its page", async () => {
    const { url } = await makeAll();
    const got = await fetch(new URL("/slack", url), { redirect: "manual" });
    expect([got.status, got.headers.get("location")]).toEqual([303, "https://turnyard.example/in"]);
  });
});

test("a message is a task, a button is the answer, and the result comes back there", async () => {
  const all = await makeAll();
  const { slack, line } = all;
  await connect(all);

  const { ts, status } = await slack.write("U1", "ask Which &lt;one&gt;? | by name | by price");
  expect([status, slack.eyes]).toEqual([200, [ts]]);
  await expect
    .poll(() => slack.told(ts))
    .toEqual([
      { text: "Which <one>?\n\nWrite `answer:` and your words.", buttons: ["by name", "by price"] },
    ]);

  // The app in Slack can show old buttons for a moment.
  const note = structuredClone(slack.messages.at(-1));
  expect(await slack.tap("U2", note, 1)).toBe(200);
  expect(slack.whispers).toEqual([{ user: "U2", text: "Only Ann can answer this." }]);
  expect(await slack.tap("U1", note, 1)).toBe(200);
  await expect
    .poll(() => slack.told(ts))
    .toEqual([
      { text: expect.stringContaining("This question is over."), buttons: [] },
      { text: expect.stringContaining("by price"), buttons: [] },
    ]);
  await slack.tap("U1", note, 0);
  expect(slack.whispers).toHaveLength(2);

  // The next message in that thread is the next task of ours, also when Slack sends it twice.
  const next = await slack.write("U1", "say again", { thread: ts });
  await slack.callUs(slack.bodyOf(next));
  await expect.poll(() => slack.told(ts).length).toBe(3);
  const lines = (await line(["read", nameFor(ts)])).out;
  expect(lines.match(/say again/g)).toHaveLength(1);
});

test("in a channel, others give information, and only you give work", async () => {
  const all = await makeAll();
  const { slack, line, ask } = all;
  await connect(all);

  const channel = "C1";
  const { ts } = await slack.write("U2", "The search is slow, see <https://x.example/1|this>", {
    channel,
  });
  await slack.write("U2", "<@UBOT> say no", { channel, thread: ts });
  await slack.write("U2", "Since Monday.", { channel, thread: ts });
  // Slack does not give the name of this one.
  await slack.write("U9", "For me too.", { channel, thread: ts });
  await slack.write("U1", "<@UBOT> say hi <!channel>", { channel, thread: ts });
  await expect.poll(() => slack.told(ts).length).toBe(1);
  expect(slack.eyes).toHaveLength(1);

  const { out } = await line(["read", nameFor(ts)]);
  expect(out).toContain("Bob wrote:");
  expect(out).toContain("this (https://x.example/1)");
  expect(out).toContain("> Since Monday.");
  expect(out).toContain("Somebody wrote:");
  expect(out).toContain("> For me too.");
  expect(slack.told(ts)[0]?.text).not.toContain("<!channel>");
  expect(await (await ask("GET", `/threads/${nameFor(ts)}`)).json()).toMatchObject({
    thread: { outside: true },
  });
});

test("it says why it does not do something", async () => {
  const all = await makeAll({ projects: ["home", "bare"] });
  const { slack } = all;
  await connect(all);
  const says = async (text: string, more?: object, thread?: string) => {
    const { ts } = await slack.write("U1", text, { more, thread });
    const root = thread ?? ts;
    return { root, text: slack.told(root).at(-1)?.text };
  };

  expect((await says("say hi")).text).toBe(
    "Name the project first, as in `home: fix the login`. There are: home, bare.",
  );
  expect((await says("stop")).text).toBe("No thread of mine is here.");
  const file = await says("home: look", { subtype: "file_share", files: [{}] });
  expect(file.text).toContain("add the file on the page");

  const { root } = await says("home: wait 600s");
  expect((await says("answer: yes", {}, root)).text).toBe("No question waits here.");
  await slack.write("U1", "Stop", { thread: root });
  await expect.poll(() => slack.told(root).at(-1)?.text).toContain("This task is over: stopped.");

  const asked = await says("home: ask How?");
  await expect.poll(() => slack.told(asked.root).at(-1)?.text).toContain("How?");
  // The message is there a moment before the server knows its place.
  await expect
    .poll(async () => (await says("answer:", {}, asked.root)).text)
    .toBe("An answer needs words.");
  await slack.write("U1", "answer: slowly", { thread: asked.root });
  await expect.poll(() => slack.told(asked.root).at(-1)?.text).toContain("slowly");
});

test("a call that is not from Slack, is old, or is from another place does nothing", async () => {
  const all = await makeAll();
  const { slack, line } = all;
  await connect(all);
  const body = slack.bodyOf({ ts: "1.1", channel: "D1", user: "U1", text: "say hi" });

  expect((await slack.callUs(body, { secret: "other" })).status).toBe(403);
  expect((await slack.callUs(body, { age: 600 })).status).toBe(403);
  expect((await slack.callUs(body.replace('"T1"', '"T2"'))).status).toBe(200);
  await slack.write("U1", "say hi", { more: { subtype: "message_changed" } });
  await slack.write("U1", "say hi", { more: { bot_id: "B9" } });
  await slack.write("U2", "say hi");
  expect((await line(["list", "--json"])).out).toContain('"threads":[]');
});

test("after a stop and lost answers, each task and each message is there once", async () => {
  const home = await mkdtemp(join(tmpdir(), "turnyard-slack-"));
  const one = await makeAll({ home });
  const { slack } = one;
  await connect(one);

  // Our message is there, and we do not know it.
  slack.cutNext();
  const { ts } = await slack.write("U1", "say hi");
  await expect.poll(() => slack.told(ts).length).toBe(1);
  await one.close();
  closers.length = 0;

  const two = await makeAll({ slack, home });
  const { ts: later } = await slack.write("U1", "say there");
  await expect.poll(() => slack.told(later).length).toBe(1);
  await expect.poll(() => slack.told(ts).length).toBe(1);

  slack.break(true);
  expect((await slack.write("U1", "say broken", { channel: "C1", thread: ts })).status).toBe(0);
  const { status } = await slack.write("U1", "<@UBOT> say broken", { channel: "C1" });
  expect(status).toBe(500);
  slack.break(false);
  const last = slack.messages.at(-1);
  expect(last && (await slack.callUs(slack.bodyOf(last))).status).toBe(200);
  await expect.poll(() => slack.told(last?.ts ?? "").length).toBe(1);
  expect((await two.line(["list"])).out).toContain(nameFor(last?.ts ?? ""));
});
