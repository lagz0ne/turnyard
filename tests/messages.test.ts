import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, expect, test } from "vite-plus/test";

import { told } from "@/page/told";

import { makeHouse, paperIn } from "./house";
import { makeMaker } from "./maker";
import { enter, makePhone } from "./phone";
import { FREE, TOPICS } from "./rights";

// Messages to a phone, over real ports. Only the maker of the phone is ours.

const closers: (() => Promise<unknown>)[] = [];

/** Stops all that runs. */
const stop = async () => {
  for (const close of closers.splice(0).toReversed()) await close();
};

afterEach(stop);

type Options = Parameters<typeof makeHouse>[0];

/** A server, the maker of the phones, and phones that are signed in. */
const makeAll = async (options: Options = {}) => {
  const maker = makeMaker();
  const house = await makeHouse({ maker: maker.wire, ...options });
  closers.push(house.close);

  const signIn = async (browser = maker.makeBrowser(), { old = false } = {}) => {
    const { out } = await house.line(["phone", "mine", "--json"]);
    const { cookie } = await enter(house.url, JSON.parse(out).link);
    const phone = await makePhone({ url: house.url, cookie, messages: old ? {} : browser });
    closers.push(phone.close);
    return { ...phone, browser, cookie };
  };
  return { ...house, maker, signIn };
};

type Maker = ReturnType<typeof makeMaker>;

/** The messages after the first one, which says that it works. */
const notes = ({ got }: Maker) => got.map(({ note }) => note).slice(1);

const makeHome = () => mkdtemp(join(tmpdir(), "turnyard-messages-"));

/** What the server wrote down about messages. */
const keptIn = (home: string) => paperIn(home, "messages");

const fileIn = (home: string) => readFile(join(home, "messages.json"), "utf8");

const writeKept = (home: string, text: string) => writeFile(join(home, "messages.json"), text);

const asks = { thread: "shop", title: expect.stringMatching(/^ask Which/), text: "Which?" };

test("you turn messages on, go away, and hear about a question and the end, each once", async () => {
  const { line, maker, signIn } = await makeAll();
  await line(["send", "old", "say Before"]);
  const { scope } = await signIn();
  await scope.run(told.look);
  expect(scope.resolve(told.state).get()).toBe("off");

  expect(await scope.run(told.turnOn)).toEqual({ kind: "done" });
  expect(scope.resolve(told.state).get()).toBe("on");
  expect(maker.got[0]?.note).toMatchObject({ title: "Turnyard" });

  await line(["send", "shop", "ask Which? | red | blue; say Bye"]);
  await expect.poll(() => notes(maker)).toMatchObject([asks]);
  await line(["answer", "shop", "1", "--wait"]);
  await expect
    .poll(() => notes(maker))
    .toMatchObject([asks, { thread: "shop", title: expect.stringMatching(/^Done: ask/) }]);

  // A newer message takes the place of the older one while the phone is off.
  const [, first, second] = maker.got;
  expect(first?.topic).toMatch(/^[\w-]{32}$/);
  expect(second?.topic).toBe(first?.topic);

  await scope.run(told.turnOff);
  expect(scope.resolve(told.state).get()).toBe("off");
  await line(["send", "shop", "--wait", "say More"]);
  await line(["send", "bell", "--wait", "say More"]);
  expect(notes(maker)).toHaveLength(2);
});

test("the work of a child is no news, and its question is", async () => {
  const { line, maker, signIn } = await makeAll({ preset: FREE });
  const { scope } = await signIn();
  await scope.run(told.turnOn);

  await line(["send", "shop", "give say Uno; say Started"]);
  const over = { thread: "shop", title: expect.stringMatching(/^Done: give/) };
  await expect.poll(() => notes(maker)).toMatchObject([over]);

  await line(["send", "yard", "give ask Which? | red; say Started"]);
  const asks = { thread: "yard.1", text: "Which?" };
  await expect.poll(() => notes(maker)).toMatchObject([over, asks]);

  // What you say to a child yourself is news again.
  await line(["send", "shop.1", "say Due"]);
  await expect.poll(() => notes(maker)).toMatchObject([over, asks, { thread: "shop.1" }]);
});

test("what you see on a page does not ring, and what you do not see rings when you leave", async () => {
  const clock = makeTestClock({ now: 1_000_000 });
  const { line, maker, home, signIn } = await makeAll({ clock });
  const { scope } = await signIn();
  await scope.run(told.turnOn);
  clock.setTime(clock.currentTimeMillis() + 1);

  // You look at this thread, so you know it.
  await scope.run(told.arrive, { input: { thread: "shop" } });
  await line(["send", "shop", "ask Which? | red"]);
  await line(["send", "late", "ask When?"]);
  await expect.poll(async () => (await line(["list"])).out).toMatch(/needs you[^]*needs you/);
  await scope.run(told.here);
  expect(notes(maker)).toEqual([]);

  // You do not touch the page for 3 minutes. Then you are away.
  const timer = setInterval(() => clock.setTime(clock.currentTimeMillis() + 10_000), 5);
  closers.push(async () => clearInterval(timer));
  await expect.poll(() => notes(maker)).toMatchObject([{ thread: "late", text: "When?" }]);

  // The list shows each thread.
  await scope.run(told.arrive, { input: {} });
  await scope.run(told.away);
  clearInterval(timer);
  await scope.run(told.arrive, { input: {} });
  await line(["send", "third", "ask Who?"]);
  // It knows that you saw this one. Without that, it rings when you leave.
  await expect.poll(async () => JSON.parse(await keptIn(home)).told).toHaveProperty("third");
  await scope.run(told.away);
  await line(["send", "fourth", "ask Why?"]);
  await expect.poll(() => notes(maker)).toHaveLength(2);
  expect(notes(maker)[1]).toMatchObject({ thread: "fourth" });
});

test("the server stops before it knows that a message went out: the phone gets the same one", async () => {
  const first = await makeAll({ home: await makeHome() });
  const { maker, home } = first;
  const { scope } = await first.signIn();
  await scope.run(told.turnOn);

  // The maker has it, and the server dies before it writes that down.
  const before = await fileIn(home);
  await first.line(["send", "shop", "ask Which? | red | blue"]);
  await expect.poll(() => notes(maker)).toMatchObject([asks]);
  await stop();
  await writeKept(home, before);

  const second = await makeHouse({ maker: maker.wire, home });
  closers.push(second.close);
  await expect.poll(() => notes(maker)).toHaveLength(2);
  const [one, other] = notes(maker);
  expect(other).toEqual(one);

  // Now it is written down, so the next start says nothing.
  await expect.poll(async () => JSON.parse(await keptIn(home)).told).toHaveProperty("shop");
  await stop();
  const third = await makeHouse({ maker: maker.wire, home });
  closers.push(third.close);
  await third.line(["send", "bell", "ask Who?"]);
  await expect.poll(() => notes(maker)).toHaveLength(3);
  expect(notes(maker)[2]).toMatchObject({ thread: "bell" });
});

test("a maker that is broken gets the message later, and a phone that is gone gets none", async () => {
  const clock = makeTestClock({ now: 1_000_000 });
  const { line, maker, home, signIn } = await makeAll({ clock });
  const { scope, browser } = await signIn();

  maker.breakWith(500);
  expect(await scope.run(told.turnOn)).toMatchObject({ kind: "no" });
  expect(scope.resolve(told.state).get()).toBe("cannot");
  maker.breakWith();
  await scope.run(told.turnOn);

  clock.setTime(clock.currentTimeMillis() + 1);
  maker.breakWith(0);
  await line(["send", "shop", "ask Which? | red | blue"]);
  await expect.poll(async () => (await line(["list"])).out).toContain("needs you");
  maker.breakWith(503);
  const timer = setInterval(() => clock.setTime(clock.currentTimeMillis() + 10_000), 5);
  closers.push(async () => clearInterval(timer));
  await Bun.sleep(50);
  expect(notes(maker)).toEqual([]);
  maker.breakWith();
  await expect.poll(() => notes(maker)).toMatchObject([asks]);

  // The maker will never take this one: it does not come again and again.
  maker.breakWith(413);
  await line(["send", "large", "ask Large?"]);
  await expect.poll(async () => JSON.parse(await keptIn(home)).told).toHaveProperty("large");
  maker.breakWith();

  // You took the page away from this phone, so its address is no more.
  await (await (await browser.workers.ready).pushManager.getSubscription())?.unsubscribe();
  await line(["send", "last", "ask Last?"]);
  await expect.poll(async () => JSON.parse(await keptIn(home)).boxes).toEqual([]);
  expect(notes(maker)).toHaveLength(1);
});

test("a phone that you sign out gets no more messages", async () => {
  const { line, maker, home, signIn } = await makeAll();
  const { scope } = await signIn();
  await scope.run(told.turnOn);

  const { out } = await line(["phones", "--json"]);
  const [{ id }] = JSON.parse(out);
  await line(["phones", "--forget", id]);
  await line(["send", "shop", "ask Which?"]);
  await expect.poll(async () => JSON.parse(await keptIn(home)).boxes).toEqual([]);
  expect(notes(maker)).toEqual([]);
});

test("a browser that has no messages, or where you said no", async () => {
  const { maker, home, signIn } = await makeAll();
  const old = await signIn(maker.makeBrowser(), { old: true });
  await old.scope.run(told.look);
  expect(old.scope.resolve(told.state).get()).toBe("cannot");
  await old.scope.run(told.turnOff);
  await old.scope.run(told.arrive, { input: { thread: "shop" } });

  const strict = await signIn(maker.makeBrowser({ says: "denied" }));
  expect(await strict.scope.run(told.turnOn)).toMatchObject({ kind: "no" });
  expect(strict.scope.resolve(told.state).get()).toBe("blocked");
  await strict.scope.run(told.look);
  expect(strict.scope.resolve(told.state).get()).toBe("blocked");
  await expect(fileIn(home)).rejects.toThrow();

  // With messages on, the page says it again when it opens, and takes away what you opened.
  const phone = await signIn();
  await phone.scope.run(told.turnOn);
  await phone.scope.run(told.look);
  expect(phone.scope.resolve(told.state).get()).toBe("on");
  await phone.scope.run(told.arrive, { input: { thread: "shop" } });
  expect(phone.browser.closed).toEqual(["shop"]);
  expect(maker.got).toHaveLength(1);
});

test("a record that needs you rings once, and the work of its agents does not ring", async () => {
  const { line, maker, signIn } = await makeAll({ preset: TOPICS });
  const { scope } = await signIn();
  await scope.run(told.turnOn);

  await line(["entity", "home", "topic", "Pay", "@builder\ncomment topic/1 Which bank?"]);
  const first = { path: "/r/home/topic/1", title: "Pay" };
  await expect.poll(() => notes(maker)).toMatchObject([first]);
  expect(notes(maker)[0]).not.toHaveProperty("thread");

  // A new line makes it news again. The ends of the two tasks are none.
  await line(["entity", "home", "topic/1", "@builder\nsay Hm"]);
  await expect.poll(() => notes(maker)).toMatchObject([first, first]);
  await line(["entity", "home", "topic", "Ship", "@builder\nsay Hm"]);
  const second = { path: "/r/home/topic/2", title: "Ship" };
  await expect.poll(() => notes(maker)).toMatchObject([first, first, second]);
});
