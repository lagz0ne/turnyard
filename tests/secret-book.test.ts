import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { afterEach, expect, test } from "vite-plus/test";

import type { Caller } from "@/host/wishes";
import type { Rights } from "@/presets/shapes";
import { records } from "@/records";
import { secrets } from "@/secrets";
import { NEW, USE } from "@/secrets/shapes";

import { makeRights } from "./rights";
import { HOST, makeShop, REAL } from "./shop";
import { makePapers } from "./world";

// The secrets by themselves: what you can write, who gets one, and what goes out and comes back.

const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

type Right = NonNullable<Rights["secrets"]>;

const RIGHT: Right = { use: ["any"], approval: "required", maxCalls: 9 };

/** A thread of the project "home". */
const makeWho = (right?: Right, more: Partial<Caller> = {}): Caller => ({
  id: "a",
  project: "home",
  role: makeRights({ secrets: right }),
  ...more,
});

const SHOP = { name: "SHOP_KEY", text: REAL, hosts: [HOST], projects: ["home"] };

type Wire = (url: string, init: RequestInit) => Promise<Response>;

const makeServer = async (
  options: { papers?: ReturnType<typeof makePapers>; isSealed?: boolean; wire?: Wire } = {},
) => {
  const { papers = makePapers(), isSealed = true } = options;
  const shop = makeShop();
  closers.push(shop.close);
  const written = records({ book: papers.book });
  const keep = secrets({
    book: papers.book,
    record: written.write,
    used: written.use,
    projects: ["home", "work"],
    isSealed,
    wire: options.wire ?? shop.wire,
  });
  const scope = await createScope({
    clock: makeTestClock({ now: 1_000_000 }),
    capsules: [exits({ file: process.env.TINKER_EXITS }), written, keep],
  }).ready;
  closers.push(() => scope.close());

  return {
    shop,
    save: (words: unknown) => scope.run(keep.save, { input: { words, by: "ann" } }),
    list: () => scope.run(keep.list),
    remove: (name: string) => scope.run(keep.remove, { input: { name, by: "ann" } }),
    close: (name: string) => scope.run(keep.close, { input: { name, by: "ann" } }),
    mine: (who = makeWho(RIGHT)) => scope.run(keep.mine, { input: { who } }),
    guard: (text: string) => scope.run(keep.guard, { input: { text } }),
    act: (input = "SHOP_KEY", call: string = USE, project = "home") => {
      const data = JSON.stringify({ project, thread: "a", hosts: [HOST] });
      return scope.run(keep.act, {
        input: { id: "1", name: call, input, data, until: 2_000_000 },
      });
    },
    send: (
      request: { path?: string; body?: string; headers?: [string, string][]; method?: string },
      who = makeWho({ ...RIGHT, approval: "none" }),
    ) =>
      scope.run(keep.send, {
        input: {
          who,
          host: HOST,
          method: request.method ?? "POST",
          path: request.path ?? "/",
          headers: request.headers ?? [],
          body: new Uint8Array(Buffer.from(request.body ?? "")),
          until: new AbortController().signal,
        },
      }),
    records: async () =>
      (await scope.run(written.last, { input: { days: 1 } })).map(({ what }) => what),
  };
};

type Server = Awaited<ReturnType<typeof makeServer>>;

/** The stand-in of the one secret that is there. */
const standInOf = async ({ mine }: Server) => (await mine())[0]?.standIn ?? "";

const answerOf = async (sent: Awaited<ReturnType<Server["send"]>>) => {
  if (sent.kind !== "got") throw new Error(`it asks for ${sent.name}`);
  return { status: sent.got.status, headers: sent.got.headers, text: await sent.got.text() };
};

test("you save a secret, and never see its text again", async () => {
  const server = await makeServer();
  const { save, list, close, remove, records, mine } = server;
  expect(await save(SHOP)).toEqual({ kind: "kept", isNew: true });
  const standIn = await standInOf(server);

  // A change with no text keeps the old one, and its stand-in stays.
  const more = { ...SHOP, text: undefined, hosts: [HOST, "pay.shop.test:8443"] };
  expect(await save(more)).toEqual({ kind: "kept", isNew: false });
  expect(await save({ ...SHOP, name: "ABLE_KEY" })).toEqual({ kind: "kept", isNew: true });
  const all = await list();
  expect(all.map(({ name }) => name)).toEqual(["ABLE_KEY", "SHOP_KEY"]);
  expect(all[1]).toEqual({
    name: "SHOP_KEY",
    hosts: [HOST, "pay.shop.test:8443"],
    projects: ["home"],
    threads: [],
    by: "ann",
    at: 1_000_000,
  });
  expect(JSON.stringify(all)).not.toContain(REAL);
  expect((await mine()).map((one) => one.standIn)).toContain(standIn);

  expect([await close("SHOP_KEY"), await close("NO_KEY")]).toEqual([true, false]);
  expect([await remove("SHOP_KEY"), await remove("SHOP_KEY")]).toEqual([true, false]);
  expect((await list()).map(({ name }) => name)).toEqual(["ABLE_KEY"]);

  const facts = await records();
  expect(facts).toEqual(
    expect.arrayContaining([
      `secret SHOP_KEY added: ${HOST}`,
      `secret SHOP_KEY changed: ${HOST}, pay.shop.test:8443`,
      "secret SHOP_KEY: each yes taken back",
      "secret SHOP_KEY deleted",
    ]),
  );
  expect(facts.join("\n")).not.toContain(REAL);
});

test.each([
  ["a small name", { name: "shop" }, "only big letters"],
  ["a name that programs use", { name: "NODE_OPTIONS" }, "use this name already"],
  ["a short text", { text: "1234" }, "fewer than 8"],
  ["two lines", { text: "one line\nand two" }, "one line of plain characters"],
  ["a whole address", { hosts: ["https://api.shop.test/x"] }, "with no https://"],
  ["no address", { hosts: [] }, "at least one address"],
  ["no project", { projects: [] }, "at least one project"],
  ["an unknown project", { projects: ["shop"] }, 'no project "shop"'],
  ["no text at first", { text: undefined }, 'no secret "SHOP_KEY" yet'],
])("%s is refused, and nothing is kept", async (_, wrong, why) => {
  const { save, list } = await makeServer();
  const got = await save({ ...SHOP, ...wrong });
  expect(got).toEqual({ kind: "no", why: [expect.stringContaining(why)] });
  expect(await list()).toEqual([]);
});

test("a server with no seal keeps no secret", async () => {
  const { save, list } = await makeServer({ isSealed: false });
  expect(await save(SHOP)).toEqual({ kind: "no", why: [expect.stringContaining("no seal")] });
  expect(await list()).toEqual([]);
});

test("a thread gets what its preset, its project and you let it have", async () => {
  const { save, mine, act } = await makeServer();
  await save(SHOP);
  await save({ ...SHOP, name: "WORK_KEY", projects: ["work"] });
  const names = async (who: Caller) => (await mine(who)).map((one) => [one.name, one.isOpen]);

  expect(await names(makeWho(RIGHT))).toEqual([["SHOP_KEY", false]]);
  expect(await names(makeWho({ ...RIGHT, approval: "none" }))).toEqual([["SHOP_KEY", true]]);
  expect(await names(makeWho({ ...RIGHT, use: ["OTHER_KEY"] }))).toEqual([]);
  expect(await names(makeWho({ ...RIGHT, use: ["SHOP_KEY"] }))).toHaveLength(1);
  expect(await names(makeWho(RIGHT, { project: "work" }))).toEqual([["WORK_KEY", false]]);
  expect(await names(makeWho())).toEqual([]);

  // Strangers can write in this one.
  expect(await names(makeWho(RIGHT, { outside: true }))).toEqual([]);

  // Your yes is for one thread. It can come twice.
  const yes = { end: "done", text: expect.stringContaining("Send your request again.") };
  expect([await act(), await act(undefined, NEW)]).toEqual([yes, yes]);
  expect(await names(makeWho(RIGHT))).toEqual([["SHOP_KEY", true]]);
  expect(await names(makeWho(RIGHT, { id: "b" }))).toEqual([["SHOP_KEY", false]]);

  const none = { end: "failed", text: expect.stringContaining("is not there") };
  expect([await act("NO_KEY"), await act("WORK_KEY"), await act("constructor")]).toEqual([
    ...[none, none, none],
  ]);
  expect(await act("SHOP_KEY", "delegate")).toBeUndefined();
});

test("the real text goes into each place of a request, and never comes back", async () => {
  const server = await makeServer();
  const { save, send, shop } = server;
  await save(SHOP);
  const fake = await standInOf(server);

  const json = await answerOf(
    await send({
      path: `/x?key=${fake}`,
      headers: [
        ["authorization", `Bearer ${fake}`],
        ["content-type", "application/json"],
        ["connection", "keep-alive"],
      ],
      body: JSON.stringify({ key: fake }),
    }),
  );
  const [first] = shop.got;
  expect(first?.url).toBe(`/x?key=${encodeURIComponent(REAL)}`);
  expect(first?.headers.get("authorization")).toBe(`Bearer ${REAL}`);
  expect(first?.body).toBe(JSON.stringify({ key: REAL }));
  expect(JSON.parse(json.text)).toEqual({
    auth: `Bearer ${fake}`,
    url: `/x?key=${fake}`,
    body: JSON.stringify({ key: fake }),
  });

  const pair = Buffer.from(`ann:${fake}`).toString("base64");
  const form = await answerOf(
    await send({
      headers: [
        ["Authorization", `Basic ${pair}`],
        ["X-Key", fake],
        ["Content-Type", "application/x-www-form-urlencoded"],
      ],
      body: `key=${fake}&n=1`,
    }),
  );
  const second = shop.got[1];
  expect(second?.headers.get("authorization")).toBe(
    `Basic ${Buffer.from(`ann:${REAL}`).toString("base64")}`,
  );
  expect(second?.body).toBe(`key=${encodeURIComponent(REAL)}&n=1`);
  expect(form.headers.get("x-key")).toBe(fake);
  expect(JSON.parse(form.text).auth).toBe(`Basic ${pair}`);

  // It comes in two pieces, with the cut in the middle of the real text.
  const pieces = await answerOf(await send({ path: "/pieces", method: "GET" }));
  expect(pieces.text).toBe(`a ${fake} z`);
});

test("a request with no stand-in in it needs no yes, and goes out as it is", async () => {
  const { save, send, shop, records } = await makeServer();
  await save(SHOP);
  const plain: [string, string][] = [["authorization", "Basic bm86Ym9keQ=="]];
  const { status } = await answerOf(await send({ headers: plain, body: "x" }, makeWho(RIGHT)));

  expect(status).toBe(200);
  expect(shop.got[0]?.headers.get("authorization")).toBe("Basic bm86Ym9keQ==");
  expect((await records()).join("\n")).not.toContain("secret SHOP_KEY for");
});

test("with no yes, nothing goes out", async () => {
  const server = await makeServer();
  await server.save(SHOP);
  const fake = await standInOf(server);
  const ask = { headers: [["x-key", fake]] satisfies [string, string][] };

  expect(await server.send(ask, makeWho(RIGHT))).toEqual({
    kind: "ask",
    name: "SHOP_KEY",
    hosts: [HOST],
  });
  expect(server.shop.got).toEqual([]);

  // You deleted it while the agent works: its stand-in goes out, and opens nothing.
  await server.remove("SHOP_KEY");
  await answerOf(await server.send(ask));
  expect(server.shop.got[0]?.headers.get("x-key")).toBe(fake);
});

test("a wrong path and a dead service say nothing about the secret", async () => {
  const server = await makeServer({
    wire: (url) => Promise.reject(new Error(`cannot reach ${url}`)),
  });
  await server.save(SHOP);
  const fake = await standInOf(server);

  const dead = await answerOf(await server.send({ path: `/${fake}`, method: "GET" }));
  expect(dead).toMatchObject({
    status: 502,
    text: JSON.stringify({ error: `Turnyard: ${HOST} did not answer.` }),
  });
  expect(await answerOf(await server.send({ path: "@evil.test/" }))).toMatchObject({ status: 400 });
});

test("an answer with no body, and one that the program leaves, end well", async () => {
  let isLeft = false;
  const answers = [
    new Response(null, { status: 204 }),
    new Response(
      new ReadableStream({
        pull: (out) => out.enqueue(new TextEncoder().encode("more and ")),
        cancel: () => {
          isLeft = true;
        },
      }),
    ),
  ];
  const { send } = await makeServer({
    wire: () => Promise.resolve(answers.shift() ?? Response.error()),
  });
  expect(await answerOf(await send({}))).toMatchObject({ status: 204, text: "" });

  const endless = await send({});
  if (endless.kind !== "got") throw new Error("no answer");
  const reader = endless.got.body?.getReader();
  await reader?.read();
  await reader?.cancel();
  await expect.poll(() => isLeft).toBe(true);
});

test("words with a key in them are held back", async () => {
  const { save, guard } = await makeServer();
  await save(SHOP);

  expect(await guard(`The key is ${REAL}, use it.`)).toContain("the text of your secret SHOP_KEY");

  // Made up, in the form of GitHub.
  expect(await guard(`here: ghp_${"aB3d".repeat(9)}`)).toContain("a token of GitHub");
  expect(await guard("postgres://ann:hunter2222@db.test/shop")).toContain("a password in it");
  expect(await guard("Please look at the key of the shop.")).toBeUndefined();
});

test.each(["before", "after"] as const)(
  "a stop %s the write: the same yes again counts once",
  async (when) => {
    const papers = makePapers();
    const first = await makeServer({ papers });
    await first.save(SHOP);

    let isCut = false;
    const book = resource({
      label: "test.cutBook",
      depends: { book: papers.book },
      factory: ({ book }) => ({
        read: book.read,
        write: async (paper: Parameters<typeof book.write>[0]) => {
          if (isCut) return book.write(paper);
          isCut = true;
          if (when === "after") await book.write(paper);
          throw new Error("cut");
        },
      }),
    });

    const cut = await makeServer({ papers: { all: papers.all, book } });
    await expect(cut.act()).rejects.toThrow("cut");
    expect(await cut.act()).toMatchObject({ end: "done" });
    expect((await first.list())[0]?.threads).toEqual(["a"]);
  },
);
