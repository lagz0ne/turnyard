import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { afterEach, describe, expect, test } from "vite-plus/test";

import { PIECE } from "@/host/pack-store";
import { projects } from "@/host/projects";
import { linkClient } from "@/link/client";
import { VERSION, VERSION_HEADER } from "@/link/contract";
import { linkPacks } from "@/link/packs";

import { closeAll, closers } from "./coder";
import { makeHouse } from "./house";
import { CREW, FREE, MASTER, TOPICS } from "./rights";
import { joinAs, makeShip } from "./ship";

// A second machine: how it joins, how it gets work over HTTP, and what it can not do. The agent is a
// script here.

afterEach(closeAll);

type Options = Parameters<typeof makeHouse>[0];

const makeYard = async (options: Options = {}) => {
  const house = await makeHouse({ machines: ["box", "ship"], ...options });
  closers.push(house.close);

  /** Joins as the person does it: with what the command line shows. */
  const join = async (name: string) => {
    const { code: exit, out, note } = await house.line(["hosts", "--add", name]);
    const [, code = ""] = /turnyard join \S+ (\S+)/.exec(out) ?? [];
    return { exit, note, out, code, ...(await joinAs(house.url, code)) };
  };
  const ship = async (more: Partial<Parameters<typeof makeShip>[0]> = {}) => {
    const { home } = more.home === undefined ? await join("ship") : { home: more.home };
    const machine = await makeShip({ ...more, home });
    closers.push(machine.close);
    return machine;
  };
  const send = (thread: string, script: string, ...flags: string[]) =>
    house.line(["send", thread, script, "--wait", ...flags]);
  return { house, join, ship, send };
};

describe("a machine joins", () => {
  test("with a code that works once, and gets a key of its own", async () => {
    const { house, join } = await makeYard();
    const first = await join("ship");
    expect(first.out).toMatch(
      /^On ship, run:\n {2}turnyard join https:\/\/turnyard.example [2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}\n/,
    );
    expect(first.got).toEqual({ kind: "joined", name: "ship" });
    expect(first.kept).toMatchObject({ url: house.url.replace(/\/$/, ""), name: "ship" });

    const again = await joinAs(house.url, first.code);
    expect(again.got).toEqual({
      kind: "no",
      why: "This code is over, or someone used it. Ask for a new one.",
    });
    expect(again.kept).toBeUndefined();

    expect((await join("ship")).note).toBe('There is a machine "ship" already.\n');
    expect((await join("here")).note).toContain("small letters and numbers");
    expect((await join("My Box")).note).toContain("small letters and numbers");
  });

  test("two codes for one name: the first one counts", async () => {
    const { house } = await makeYard();
    const codes = await Promise.all(
      [1, 2].map(async () => {
        const { out } = await house.line(["hosts", "--add", "ship", "--json"]);
        return String(JSON.parse(out).code);
      }),
    );
    const got = [];
    for (const code of codes) got.push((await joinAs(house.url, code)).got.kind);
    expect(got).toEqual(["joined", "no"]);
  });

  test("only over HTTPS, and only to a Turnyard", async () => {
    const { house } = await makeYard();
    const no = async (url: string) => (await joinAs(url, "code")).got;
    expect(await no("http://turnyard.example")).toEqual({
      kind: "no",
      why: '"http://turnyard.example" is not an address over HTTPS.',
    });
    expect(await no("turnyard")).toMatchObject({ kind: "no" });

    expect(await no("http://127.0.0.1:9")).toEqual({
      kind: "no",
      why: "No answer from http://127.0.0.1:9.",
    });
    expect(await no(new URL("threads", house.url).href)).toMatchObject({ kind: "no" });
  });

  test("a machine that you removed gets nothing", async () => {
    const { house, ship } = await makeYard();
    const machine = await ship();
    await expect.poll(() => machine.told).toEqual([undefined]);

    expect((await house.line(["hosts", "--remove", "ship"])).out).toContain("ship can not work");
    await expect
      .poll(() => machine.told.at(-1), { timeout: 20_000 })
      .toContain("The server does not know this machine.");
    expect((await house.line(["hosts", "--remove", "ship"])).note).toBe(
      'There is no machine "ship".\n',
    );
  }, 30_000);
});

describe("its work", () => {
  test("a thread goes to the machine that you name, and stays there", async () => {
    const { house, ship, send } = await makeYard();
    await ship();
    const asked = await send("a", "say Hello; ask Which? | red | blue; say Bye", "--on", "ship");
    expect(asked.code).toBe(10);
    const last = await house.line(["answer", "a", "2", "--wait"]);
    expect(last.out).toContain("Bye");
    await send("a", "say Again");

    const { thread } = await (await house.ask("GET", "/threads/a")).json();
    expect(thread).toMatchObject({ home: "ship", lease: { n: 3 } });
    expect((await send("a", "say No", "--on", "box")).note).toBe(
      '"a" is there already. To move it: turnyard use a --on box\n',
    );
    expect((await send("b", "say No", "--on", "moon")).note).toBe(
      'The project "home" is not on "moon". It is on: box, ship.\n',
    );
  });

  test("you move a thread, and it goes on with all that was said", async () => {
    const { house, ship, send } = await makeYard();
    await ship();
    await send("a", "say Hello", "--on", "ship");

    expect((await house.line(["use", "a", "--on", "box"])).out).toBe(
      "a goes to box with its next run. Files that Git ignores stay behind.\n",
    );

    const { out } = await send("a", "say Here");
    expect(out).toContain("(from ship to box, with its last save)");
    expect(out).toContain("Here");

    expect((await house.line(["use", "a", "--on", "moon"])).note).toBe(
      'The project "home" is not on "moon". It is on: box, ship.\n',
    );
    expect(await house.line(["use", "a"])).toMatchObject({ code: 2 });
  });

  test("two threads work at the same time, one on each machine", async () => {
    const { house, ship, send } = await makeYard();
    await ship();
    await expect
      .poll(async () => (await house.line(["hosts"])).out)
      .toMatch(/ship: 0 of 1 places taken/);

    await house.line(["send", "a", "wait 2s; say A"]);
    await house.line(["send", "b", "wait 2s; say B"]);
    await expect
      .poll(async () => {
        const all = await Promise.all(["a", "b"].map((id) => house.line(["why", id])));
        return all.map(({ out }) => `${out.split("\n")[0]}`).toSorted();
      })
      .toEqual(["It works now, on box.", "It works now, on ship."]);
    expect((await send("c", "say C")).out).toContain("C");
  });

  test("what it does grows on the page, and the look comes with a press", async () => {
    const { house, ship, send } = await makeYard();
    await ship();
    const { out } = await send("a", "say Hello there", "--on", "ship");
    expect(out).toContain("Hello there");

    const looked = await house.line(["hosts", "--look"]);
    expect(looked.code).toBe(0);
    expect(looked.out).toMatch(/ship: 0 of 1 places taken\n {2}\d+ seconds ago:\n {2}(ok|missing)/);
  }, 30_000);

  test("its agent sees the other threads of its project, and gives them work", async () => {
    const { house, ship, send } = await makeYard({ preset: FREE });
    await ship();
    await send("a", "give say One; say Started", "--on", "ship");
    await expect
      .poll(async () => (await house.line(["read", "a.1"])).out)
      .toMatch(/One|needs|saved/);
  });

  test("its agent keeps a memory for the agents of each machine", async () => {
    const { house, ship, send } = await makeYard({ preset: CREW, follows: "crew" });
    await ship();
    await send("a", "keep lessons Tests need Docker.", "--on", "ship");
    await send("b", "keep secrets Nothing", "--on", "ship");

    const { out } = await house.line(["project", "home"]);
    expect(out).toContain("Tests need Docker.");
    expect(out).not.toContain("Nothing");
    expect((await house.line(["read", "b"])).out).toMatch(/remember[^]*secrets Nothing/);
  });
});

test("an agent on another machine writes in a topic, as far as its rights go", async () => {
  const { house, ship, send } = await makeYard({ preset: TOPICS });
  await ship();
  await house.line(["entity", "home", "topic", "Pay", "How do we pay?"]);
  await send("a", "comment topic/1 By card", "--role", "builder", "--on", "ship");
  await send("b", "transition topic/1 close open Done", "--role", "builder", "--on", "ship");

  const { out } = await house.line(["entity", "home", "topic/1"]);
  expect(out).toContain("By card");
  expect(out).toContain("open");
  expect(out).not.toContain("Done");
});

test("an agent on another machine changes a screen", async () => {
  const { house, ship, send } = await makeYard({ preset: MASTER });
  await ship();
  await send("a", 'screen home [{"machines": {}}]', "--on", "ship");
  await send("b", 'screen more ["chart"]', "--on", "ship");

  expect((await house.line(["screens"])).out).toMatch(/^# Version 1, [^]*home:\n {2}- machines\n/);
  expect((await house.line(["read", "b"])).out).toContain("more.1: this is no block");
});

describe("why a thread waits for a machine", () => {
  const why = async (house: Awaited<ReturnType<typeof makeHouse>>, thread: string) =>
    (await house.line(["why", thread])).out;

  test("it is off", async () => {
    const { house, join } = await makeYard();
    await join("ship");
    await house.line(["send", "a", "say Hello", "--on", "ship"]);
    expect(await why(house, "a")).toContain("  ship: it is off. Nobody heard it");
    expect((await house.line(["hosts"])).out).toMatch(/ship: it is off/);
  });

  test("it has no account for the agent", async () => {
    const { house, ship } = await makeYard({ agent: "claude", token: "" });
    await ship();
    await house.line(["send", "a", "Hello"]);
    await expect.poll(() => why(house, "a")).toContain("  ship: it has no account for this agent.");
  });
});

describe("a call to the server", () => {
  const makeCalls = async () => {
    const { house, join, send } = await makeYard();
    const { kept } = await join("ship");
    await send("a", "say Secret", "--on", "box");
    const call = async (name: string, body: unknown, headers: Record<string, string> = {}) => {
      const answer = await fetch(new URL(`link/${name}`, house.url), {
        method: "POST",
        headers: {
          authorization: `Bearer ${kept?.key}`,
          [VERSION_HEADER]: VERSION,
          ...headers,
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      return { status: answer.status, body: await answer.json() };
    };
    return { house, call };
  };

  test("says nothing for a thread of another machine", async () => {
    const { house, call } = await makeCalls();
    const word = { kind: "write", lease: 1, n: 9, word: { kind: "text", text: "Mine" } };
    expect(await call("says", { thread: "a", says: word })).toEqual({
      status: 200,
      body: { kind: "no", why: "This thread is not on this machine." },
    });

    const all = [{ thread: "a", text: "Mine", now: "Mine" }];
    expect((await call("grow", { all })).status).toBe(200);
    expect(house.does).not.toContain("Mine");
    expect((await call("wait", { thread: "a", rev: 0 })).body).toEqual({});
  });

  test("a packed base is in its projects only, and each word of it is checked", async () => {
    const { house, join } = await makeYard();
    const { kept } = await join("ship");
    const shed = linkPacks({ url: kept?.url ?? "", key: kept?.key ?? "", wire: fetch });
    const capsules = [exits({ file: process.env.TINKER_EXITS }), shed];
    const scope = await createScope({ capsules }).ready;
    closers.push(() => scope.close());

    const which = { project: "home", name: "0".repeat(24) };
    const id = `${Date.now()}-00000000`;
    const pack = { id, commit: "a".repeat(40), pieces: 1 };
    const bytes = new TextEncoder().encode("one");
    expect(await scope.run(shed.find, { input: which })).toBeUndefined();
    await scope.run(shed.write, { input: { ...which, id, piece: 0, bytes } });
    // All of its pieces are there only now.
    expect(await scope.run(shed.find, { input: which })).toBeUndefined();
    await scope.run(shed.done, { input: { ...which, pack } });
    expect(await scope.run(shed.find, { input: which })).toEqual(pack);
    expect(await scope.run(shed.read, { input: { ...which, id, piece: 0 } })).toEqual(bytes);

    const other = { ...which, project: "other" };
    await expect(scope.run(shed.find, { input: other })).rejects.toThrow("404");
    await expect(scope.run(shed.read, { input: { ...which, id, piece: 1 } })).rejects.toThrow(
      "404",
    );

    const call = async (path: string, body?: BodyInit) => {
      const got = await fetch(new URL(`link/base/home/${path}`, house.url), {
        method: body === undefined ? "GET" : "PUT",
        body,
        headers: { authorization: `Bearer ${kept?.key}`, [VERSION_HEADER]: VERSION },
      });
      return got.status;
    };
    expect(await call("..%2F..%2Fsaves")).toBe(404);
    expect(await call(`${which.name}/..%2Fx/0`)).toBe(404);
    expect(await call(`${which.name}/${id}/500`)).toBe(404);
    expect(await call(`${which.name}/${id}/done`, "{}")).toBe(400);
    expect(await call(`${which.name}/${id}/0`, new Uint8Array(PIECE + 1))).toBe(413);
  });

  test("shows the other threads of its projects, and lets it change none", async () => {
    const { house, join, send } = await makeYard();
    const { kept } = await join("ship");
    await send("b", "say Hello", "--on", "box");
    const line = linkClient({
      url: kept?.url ?? "",
      key: kept?.key ?? "",
      wire: fetch,
      learn: projects({ all: {} }).learn,
      tell: () => undefined,
    });
    const capsules = [exits({ file: process.env.TINKER_EXITS }), line];
    const scope = await createScope({ capsules }).ready;
    closers.push(() => scope.close());

    const thread = "b";
    expect(await scope.run(line.state, { input: { thread } })).toMatchObject({ home: "box" });
    expect(await scope.run(line.state, { input: { thread: "none" } })).toBeUndefined();
    const rows = await scope.run(line.find, { input: { project: "home" } });
    expect(rows.map(({ id }) => id)).toEqual(["b"]);
    expect(await scope.run(line.find, { input: { project: "other" } })).toEqual([]);

    const says = { kind: "beat", lease: 1 } as const;
    expect(await scope.run(line.says, { input: { thread, host: "ship", says } })).toEqual({
      kind: "no",
      why: "This thread is not on this machine.",
    });
    expect((await house.line(["hosts"])).out).toContain("ship");
  });

  test("the text that grows goes out together, and all of it before the line", async () => {
    const calls: { name: string; body: unknown }[] = [];
    const first = Promise.withResolvers<void>();
    // A server that takes its time for the first call.
    const wire = Object.assign(
      async (...sent: Parameters<typeof fetch>) => {
        const call = new Request(...sent);
        const name = call.url.split("/").at(-1) ?? "";
        calls.push({ name, body: await call.json() });
        if (calls.length === 1) await first.promise;
        return Response.json(name === "says" ? { kind: "no", why: "Only a test." } : {});
      },
      { preconnect: () => undefined },
    );
    const learn = projects({ all: {} }).learn;
    const line = linkClient({ url: "http://a", key: "k", wire, learn, tell: () => undefined });
    const capsules = [exits({ file: process.env.TINKER_EXITS }), line];
    const scope = await createScope({ capsules }).ready;
    closers.push(() => scope.close());

    const grow = (thread: string, text: string, now?: string) =>
      scope.run(line.grow, { input: { all: [{ thread, text, now }] } });
    // The run that writes first ends at once. The words of the others still go out.
    await scope.session((run) =>
      run.run(line.grow, { input: { all: [{ thread: "a", text: "One " }] } }),
    );
    await grow("a", "", "Reads b.txt");
    await grow("b", "Two ");
    await grow("a", "three ");
    await scope.run(line.grow, {
      input: { all: [{ thread: "a", text: "", whole: "One three " }] },
    });
    await grow("a", "four");

    const word = { kind: "text", text: "One three four" } as const;
    const says = { kind: "write", lease: 1, n: 1, word } as const;
    const said = scope.run(line.says, { input: { thread: "a", host: "ship", says } });
    first.resolve();
    expect(await said).toEqual({ kind: "no", why: "Only a test." });
    await expect.poll(() => calls).toHaveLength(4);

    // A later call also says how long the one before it took.
    expect(calls).toMatchObject([
      { name: "grow", body: { all: [{ thread: "a", text: "One " }] } },
      {
        name: "grow",
        body: { all: [{ thread: "a", text: "three four", whole: "One three four" }] },
      },
      { name: "says", body: { thread: "a", says } },
      { name: "grow", body: { all: [{ thread: "b", text: "Two " }] } },
    ]);
  });

  test("for a tool of another server: none is there, or no answer comes", async () => {
    const { house, join } = await makeYard();
    const { kept } = await join("ship");
    const line = linkClient({
      url: kept?.url ?? "",
      key: kept?.key ?? "",
      wire: fetch,
      learn: projects({ all: {} }).learn,
      tell: () => undefined,
    });
    const capsules = [exits({ file: process.env.TINKER_EXITS }), line];
    const scope = await createScope({ capsules }).ready;
    closers.push(() => scope.close());

    const use = (project: string) =>
      scope.run(line.use, { input: { project, name: "tracker__find", args: {} } });
    expect(await scope.run(line.offer, { input: { project: "other" } })).toEqual([]);
    expect(await use("other")).toEqual({ kind: "no", why: "This machine has no such project." });
    expect(await use("home")).toMatchObject({ kind: "no" });

    await house.close();
    expect(await use("home")).toEqual({
      kind: "no",
      why: "The server gave no answer. The call may have happened.",
    });
  });

  test("a file that you add comes to the machine, also for a task that it hears now", async () => {
    const { house, join: joins, ship, send } = await makeYard();
    const { home } = await joins("ship");
    await ship({ home });
    const path = join(house.home, "note.txt");
    await writeFile(path, "uno");
    await send("a", "say Hello", "--on", "ship", "--file", path);

    const dir = join(home, "given", Buffer.from("a").toString("hex"));
    const [save = ""] = (await readdir(dir)).filter((name) => !name.startsWith("."));
    expect(await readFile(join(dir, save, "note.txt"), "utf8")).toBe("uno");

    await house.line(["send", "a", "wait 2s; say Two"]);
    await writeFile(path, "due");
    await house.line(["send", "a", "say Three", "--immediate", "--file", path, "--wait"]);
    await expect.poll(async () => (await readdir(dir)).length).toBe(2);
  });

  test("an agent there gives itself a task, only in a thread of that machine", async () => {
    const { house, join, ship, send } = await makeYard();
    const { home, kept } = await join("ship");
    await ship({ home });
    await send("here", "say Hello", "--on", "box");
    await house.line(["send", "there", "wait 600s", "--on", "ship"]);
    const state = async () => (await (await house.ask("GET", "/threads/there")).json()).thread;
    await expect.poll(async () => (await state()).lease.host).toBe("ship");

    const line = linkClient({
      url: kept?.url ?? "",
      key: kept?.key ?? "",
      wire: fetch,
      learn: projects({ all: {} }).learn,
      tell: () => undefined,
    });
    const capsules = [exits({ file: process.env.TINKER_EXITS }), line];
    const scope = await createScope({ capsules }).ready;
    closers.push(() => scope.close());
    const later = (thread: string) =>
      scope.run(line.later, { input: { thread, id: "x", text: "Look again", minutes: 5 } });

    expect(await later("here")).toBe("This machine does not work on this thread.");
    expect(await later("there")).toBeUndefined();
    const mine = { id: "x", by: "there", other: true, text: "Look again" };
    await expect.poll(async () => (await state()).waiting).toMatchObject([mine]);
  });

  test("with no key, another version or wrong words gets a clear answer", async () => {
    const { call } = await makeCalls();
    const ask = { places: 1, offers: [], has: [] };
    expect(await call("next", ask, { authorization: "Bearer no" })).toMatchObject({ status: 401 });
    expect(await call("next", ask, { authorization: "" })).toMatchObject({ status: 401 });
    expect(await call("next", ask, { [VERSION_HEADER]: "99" })).toMatchObject({
      status: 426,
      body: { why: expect.stringContaining("Update the server first") },
    });
    expect(await call("join", {}, { [VERSION_HEADER]: "0" })).toMatchObject({ status: 426 });

    expect(await call("other", {})).toMatchObject({ status: 404 });
    expect(await call("next", "{")).toMatchObject({ status: 400 });
    expect(await call("next", {})).toMatchObject({ status: 400 });
    expect(await call("%E0", {})).toMatchObject({ status: 400 });
  });

  test("one that is too old gets no work, and you see what to do", async () => {
    const { house, call } = await makeCalls();
    const ask = { places: 1, offers: [], has: [] };
    const why = "Turnyard on this machine is too old for its server. Update it here.";
    expect(await call("next", ask, { [VERSION_HEADER]: "4" })).toEqual({
      status: 426,
      body: { why },
    });
    expect((await house.line(["hosts"])).out).toContain("ship: its Turnyard is too old");

    await house.line(["send", "b", "say Hello", "--on", "ship"]);
    const said = (await house.line(["why", "b"])).out;
    expect(said).toContain("ship: its Turnyard is too old. Update it there.");
  });

  test("gets as many threads as it has places, and its words count for these alone", async () => {
    const { house, join } = await makeYard();
    const { kept } = await join("ship");
    for (const thread of ["a", "b"]) await house.line(["send", thread, "say hi", "--on", "ship"]);
    await house.line(["send", "c", "wait 60s", "--on", "box"]);

    const call = async (name: string, body: unknown) => {
      const answer = await fetch(new URL(`link/${name}`, house.url), {
        method: "POST",
        headers: { authorization: `Bearer ${kept?.key}`, [VERSION_HEADER]: VERSION },
        body: JSON.stringify(body),
      });
      return { status: answer.status, body: await answer.json() };
    };
    const offers = [{ project: "home", agent: "script", accounts: [] }];
    const ask = { places: 2, offers, has: [] };
    const settings = (await call("next", ask)).body;
    expect(settings).toMatchObject({ kind: "settings" });

    const first = (await call("next", { ...ask, seen: settings.seen })).body;
    expect(first).toMatchObject({
      kind: "threads",
      threads: [
        { id: "a", lease: { host: "ship" } },
        { id: "b", lease: { host: "ship" } },
      ],
    });
    const all = [
      { thread: "a", text: "One", now: "Reads b.txt" },
      { thread: "c", text: "Two", now: "Reads c.txt" },
    ];
    expect((await call("grow", { all })).status).toBe(200);
    expect(house.does).toContain("Reads b.txt");
    expect(house.does).not.toContain("Reads c.txt");

    expect((await call("now", { thread: "a" })).status).toBe(404);
    expect((await call("grow", { thread: "a" })).status).toBe(400);
    expect((await call("next", "no")).status).toBe(400);
  });

  test("hears which accounts you paused", async () => {
    const { house, ship: start } = await makeYard();
    const ship = await start();
    expect(await ship.paused()).toEqual([]);
    await house.line(["pause", "--account", "work"]);
    await expect.poll(ship.paused, { timeout: 30_000 }).toEqual(["work"]);
  });

  test("gets the settings first, with no address of a repository", async () => {
    const { house } = await makeYard({ repo: "https://me:secret@example.com/shop.git" });
    const { out } = await house.line(["hosts", "--add", "ship", "--json"]);
    const { kept } = await joinAs(house.url, JSON.parse(out).code);

    const answer = await fetch(new URL("link/next", house.url), {
      method: "POST",
      headers: { authorization: `Bearer ${kept?.key}`, [VERSION_HEADER]: VERSION },
      body: JSON.stringify({ places: 1, offers: [], has: [] }),
    });

    const text = await answer.text();
    expect(JSON.parse(text)).toMatchObject({
      kind: "settings",
      projects: { home: { repo: "here", machines: ["box", "ship"], accounts: ["work"] } },
    });
    expect(text).not.toContain("secret");
  });
});

/** A way to the server that cuts each call with one chance: it does not go out, or its answer is
 * lost. */
const cutting = (seed: number, chance: number): typeof fetch => {
  let at = seed;
  const roll = () => {
    at = (at * 48271) % 2147483647;
    return at / 2147483647;
  };
  const go = async (...args: Parameters<typeof fetch>) => {
    const dice = roll();
    if (dice < chance) throw new Error("It did not go out.");
    const got = await fetch(...args);
    if (dice < chance * 2) {
      await got.body?.cancel();
      throw new Error("The answer got lost.");
    }
    return got;
  };
  return Object.assign(go, { preconnect: fetch.preconnect });
};

test("a bad line: each task is done once, and no try is lost", async () => {
  const seeds = [11, 12, 13, 14, 15, 16];
  const story = async (seed: number) => {
    const { house, ship, send } = await makeYard();
    await ship({ wire: cutting(seed, 0.12), places: 2 });
    const work = async (thread: string) => {
      await send(thread, "say One; say Two; push main; say Three", "--on", "ship");
      return (await house.line(["read", thread])).out;
    };
    return Promise.all([work("a"), work("b")]);
  };

  for (const out of (await Promise.all(seeds.map(story))).flat()) {
    for (const word of ["One", "Two", "Three"]) {
      expect(out.split("\n").filter((row) => row.trim() === word)).toHaveLength(1);
    }
    expect(out.match(/- done\./g)).toHaveLength(1);
    expect(out).not.toContain("(try 1)");
  }
}, 60_000);

test("a machine that stops and starts again goes on with its thread", async () => {
  const { house, join } = await makeYard();
  const { home } = await join("ship");
  const read = async () => (await house.line(["read", "a"])).out;
  const first = await makeShip({ home });
  await house.line(["send", "a", "say One; wait 2s; say Two", "--on", "ship"]);
  await expect.poll(read).toContain("One");
  await first.close();

  // The server never gives it to its own machine, which is free.
  await Bun.sleep(300);
  expect((await house.line(["why", "a"])).out).toContain("on ship");
  const second = await makeShip({ home });
  closers.push(second.close);
  await expect.poll(read, { timeout: 10_000 }).toContain("- done.");
  const out = await read();
  for (const word of ["One", "Two"]) {
    expect(out.split("\n").filter((row) => row.trim() === word)).toHaveLength(1);
  }
}, 30_000);
