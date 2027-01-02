import { afterEach, describe, expect, test } from "vite-plus/test";

import { board } from "@/page/contract";
import { yard } from "@/page/yard";

import { closeAll, closers } from "./coder";
import { makeHouse } from "./house";
import { enter, makePhone } from "./phone";
import { makeWorld } from "./world";

// The switch: you pause all new work, or the new work of one machine or one account.

afterEach(closeAll);

const calm = async (options: Parameters<typeof makeWorld>[0] = {}) => {
  const world = await makeWorld(options);
  closers.push(world.close);
  const { scope, core } = world.at();
  return {
    world,
    send: (thread: string, text: string, on?: string) =>
      scope.run(core.send, {
        input: { thread, id: `${thread} 1`, by: "ann", text, on },
      }),
    use: (thread: string, account: string) =>
      scope.run(core.tell, { input: { thread, said: { kind: "use", account } } }),
    reason: async (thread: string) => (await scope.run(core.why, { input: { thread } }))?.reason,
    stuck: () => scope.run(core.stuck),
    rests: (thread: string) =>
      world.until(async () => {
        const [row] = await scope.run(core.find, { input: { id: thread } });
        return row?.state === "rests";
      }),
  };
};

describe("new work", () => {
  test("waits while you pause all of it, and no alarm comes", async () => {
    const { world, send, reason, stuck, rests } = await calm();
    await world.turn("all", "", true);
    await world.turn("all", "", true);
    await send("a", "say hi");
    await world.settle();
    expect(await reason("a")).toEqual({ kind: "paused" });
    expect(await stuck()).toMatchObject({ still: [], off: [] });

    await world.turn("all", "", false);
    expect(await rests("a")).toBe(true);
  });

  test("goes to the other machine while you pause one", async () => {
    const { world, send, reason, rests } = await calm({ machines: ["box", "ship"] });
    await world.turn("machine", "box", true);
    await send("a", "say hi");
    expect(await rests("a")).toBe(true);
    expect(world.at().scope).toBeDefined();

    await send("b", "say hi", "box");
    await world.settle();
    expect(await reason("b")).toMatchObject({
      kind: "place",
      hosts: [{ name: "box", state: "paused" }],
    });
    await world.turn("machine", "box", false);
    expect(await rests("b")).toBe(true);
  });

  test("waits for the account that would pay, with a choice and without one", async () => {
    const { world, send, use, reason, stuck, rests } = await calm();
    await send("a", "say hi");
    expect(await rests("a")).toBe(true);

    await world.turn("account", "own", true);
    await send("b", "say hi");
    await send("c", "say hi");
    await use("c", "own");
    await world.settle();
    for (const id of ["b", "c"]) {
      expect(await reason(id)).toMatchObject({
        kind: "place",
        hosts: [{ name: "box", state: "unpaid", account: "own" }],
      });
    }
    expect(await stuck()).toMatchObject({ still: [] });

    await world.turn("account", "own", false);
    expect(await rests("b")).toBe(true);
    expect(await rests("c")).toBe(true);
  });

  test("that waits already stops too, and a run goes on to its end", async () => {
    const push = Promise.withResolvers<{ end: "done"; text: string }>();
    const { world, send, reason, rests } = await calm({ act: () => push.promise });
    await send("a", "push x");
    await send("b", "say hi");
    await world.settle();
    await world.turn("account", "own", true);
    push.resolve({ end: "done", text: "Pushed x." });
    expect(await rests("a")).toBe(true);
    await world.settle();
    expect(await reason("b")).toMatchObject({ kind: "place" });

    await world.turn("account", "own", false);
    expect(await rests("b")).toBe(true);
  });
});

test("the command line pauses, says why a thread waits, and resumes", async () => {
  const house = await makeHouse();
  closers.push(house.close);
  const { line } = house;
  await expect.poll(async () => (await line(["hosts"])).out).toContain("box");

  expect((await line(["pause"])).out).toBe("Paused: all.\n");
  await line(["send", "a", "say hi"]);
  expect((await line(["why", "a"])).out).toContain("You paused all new work.");
  expect((await line(["resume"])).out).toBe("Nothing is paused.\n");
  await expect.poll(async () => (await line(["list"])).out).toMatch(/rests +a/);

  expect((await line(["pause", "--on", "box", "--account", "work"])).out).toBe(
    "Paused: machine box, account work.\n",
  );
  expect((await line(["hosts"])).out).toContain("You paused it. It takes no new work");
  await line(["send", "a", "say hi"]);
  expect((await line(["why", "a"])).out).toContain("box: you paused it.");
  await line(["resume", "--on", "box", "--json"]);

  const wrong = await line(["pause", "--on", "bx"]);
  expect(wrong).toMatchObject({ code: 1, note: 'There is no machine "bx". There is: box.\n' });
  expect((await line(["pause", "--account", "wrk"])).note).toContain("There is: work.");
  expect((await line(["resume", "--account", "work"])).out).toBe("Nothing is paused.\n");
});

test("a call with other words changes nothing", async () => {
  const { ask, close } = await makeHouse();
  closers.push(close);
  for (const method of ["POST", "DELETE"]) {
    expect((await ask(method, "/pauses", JSON.stringify({ kind: "some" }))).status).toBe(400);
  }
  expect(await (await ask("GET", "/pauses")).json()).toEqual({ paused: [] });
});

test("the page shows each machine and account, and has the switch", async () => {
  const house = await makeHouse();
  closers.push(house.close);
  const { cookie } = await enter(
    house.url,
    JSON.parse((await house.line(["phone", "mine", "--json"])).out).link,
  );
  const { scope, close } = await makePhone({ url: house.url, cookie });
  closers.push(close);

  const view = () => scope.resolve(yard.view).get();
  await expect
    .poll(async () => {
      await scope.run(yard.see, { input: { look: false } });
      return view()?.hosts.map(({ name }) => name);
    })
    .toEqual(["box"]);
  await scope.run(yard.see, { input: { look: true } });
  expect(view()?.hosts[0]?.facts.length).toBeGreaterThan(2);
  expect(view()).toMatchObject({ paused: false, accounts: [{ name: "work", paused: false }] });

  const turn = (kind: "all" | "machine" | "account", name: string, on: boolean) =>
    scope.run(yard.turn, { input: { kind, name, on } });
  await turn("account", "work", true);
  await turn("all", "", true);
  expect(view()).toMatchObject({ paused: true, accounts: [{ name: "work", paused: true }] });
  const top = () => scope.resolve(board.paused).get();
  await expect.poll(top).toEqual(["work", ""]);

  await turn("account", "work", false);
  await turn("all", "", false);
  await expect.poll(top).toEqual([]);
});
