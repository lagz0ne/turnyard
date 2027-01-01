import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { serve } from "@tinkered/bun";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";
import { z } from "zod/mini";

import { LARGEST } from "@/host/copies";
import { api, pickId } from "@/page/contract";
import { blocks, growing, link, picked } from "@/page/hand";
import { flat, piecesOf, taskOf } from "@/parts";
import type { Part } from "@/parts/shape";
import { questionText } from "@/surfaces/bridge/words";
import { files } from "@/surfaces/files";
import type { Need } from "@/surfaces/programs";
import type { Thread } from "@/thread/shapes";

import { makeHouse } from "./house";
import { enter, makePhone, makeShelf } from "./phone";

// What an agent draws in its words, and the files that it names.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const open = async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  closers.push(() => scope.close());
  return scope;
};

const CHOICE = '```choice\n{"ask": "Which next?", "of": ["Search", "Login"]}\n```';

const FORM =
  '```form\n{"ask": "A shop", "fields": [{"name": "Name"}, {"name": "Size", "of": ["S", "M"]}, {"name": "Note", "maybe": true}]}\n```';

test("words are cut at the parts that are right and complete", async () => {
  const scope = await open();
  const cut = (text: string) => scope.run(piecesOf, { input: { text } });

  expect(cut("Only words")).toEqual([{ kind: "words", text: "Only words" }]);
  expect(cut("")).toEqual([]);
  expect(cut(`One\n\n${CHOICE}\n\n${FORM}\nEnd`)).toMatchObject([
    { kind: "words", text: "One\n\n" },
    { kind: "choice", at: 0, ask: "Which next?", of: ["Search", "Login"] },
    { kind: "form", at: 1, ask: "A shop", fields: [{ name: "Name" }, {}, { maybe: true }] },
    { kind: "words", text: "End" },
  ]);

  // It still grows.
  expect(cut('One\n```choice\n{"ask": "Wh')).toEqual([
    { kind: "words", text: "One\n" },
    { kind: "open", name: "choice" },
  ]);
  // This is no part: other code, a part inside of other code, and one that is not right.
  for (const text of [
    "```ts\nconst a = 1;\n```",
    `\`\`\`\`md\n${CHOICE}\n\`\`\`\``,
    "```choice\nno json\n```",
    '```choice\n{"ask": "Which?", "of": []}\n```',
    '```form\n{"ask": "What?"}\n```',
  ]) {
    expect(cut(text)).toEqual([{ kind: "words", text }]);
  }
});

test("a place that cannot draw shows a part as text", async () => {
  const scope = await open();
  const show = (text: string) => scope.run(flat, { input: { text } });

  expect(show("Only\nwords ")).toBe("Only\nwords ");
  expect(show(`One\n${CHOICE}\n`)).toBe("One\n\nWhich next?\n- Search\n- Login");
  expect(show(FORM)).toBe("A shop\n- Name\n- Size: S, M\n- Note");
  expect(show("One\n```form\n{")).toBe("One\n\n...");
});

test("only what a part offers becomes a task", async () => {
  const scope = await open();
  const say = (part: Part, ...values: string[]) => scope.run(taskOf, { input: { part, values } });
  const choice = { kind: "choice", at: 0, ask: "Which?", of: ["A", "B"] } as const;
  const fields = [{ name: "Name" }, { name: "Size", of: ["S"] }, { name: "Note", maybe: true }];
  const form = { kind: "form", at: 0, ask: "A shop", fields } as const;

  expect(say({ ...choice, of: ["A", "B"] }, "B")).toEqual({ kind: "task", text: "Which?\nB" });
  expect(say({ ...choice, of: ["A", "B"] }, "C")).toEqual({ kind: "wrong" });
  expect(say({ ...choice, of: ["A", "B"] }, "A", "B")).toEqual({ kind: "wrong" });
  expect(say(form, " Ann ", "S", "")).toEqual({
    kind: "task",
    text: "A shop\nName: Ann\nSize: S\nNote: (nothing)",
  });
  expect(say(form, "", "S", "x")).toEqual({ kind: "wrong" });
  expect(say(form, "Ann", "XL", "x")).toEqual({ kind: "wrong" });
});

test("a part on the page works once, and the other places show it as text", async () => {
  const house = await makeHouse({ pace: 20 });
  closers.push(house.close);
  const { out } = await house.line(["phone", "my", "phone", "--json"]);
  const { cookie } = await enter(house.url, JSON.parse(out).link);
  const { scope, close } = await makePhone({ url: house.url, cookie, shelf: makeShelf() });
  closers.push(close);

  const hold = <T>(read: { get: () => T; watch: (hear: () => void) => () => void }) => {
    const end = read.watch(() => undefined);
    closers.push(async () => end());
    return () => read.get();
  };
  const all = hold(scope.resolve(blocks({ thread: "a", page: 0 })));
  const grows = hold(scope.resolve(growing({ thread: "a" })));
  const used = hold(scope.resolve(picked({ thread: "a", page: 0 })));
  const reach = hold(scope.resolve(link));
  const drawn = () => all().flatMap((one) => (one.kind === "line" && one.drawn) || []);

  // The script says words back that it does not know.
  const sent = await house.line(["send", "a", `Draw\n${CHOICE}`, "--wait"]);
  expect(sent.out).toContain("You said: Draw\n\nWhich next?\n- Search\n- Login");
  // Its words, and the end of the task.
  await expect.poll(drawn).toHaveLength(2);
  expect(grows().drawn.pieces).toEqual([]);

  const [{ pieces, line = 0, save } = { pieces: [] }] = drawn();
  expect(pieces.map(({ kind }) => kind)).toEqual(["words", "choice"]);
  // Its task ended, and nothing changed: the newest save has the files.
  expect(save).toBe("");

  const pick = (at: number, value: string, from = line) =>
    scope.run(api["thread.pick"], { input: { thread: "a", line: from, at, values: [value] } });
  expect(await pick(1, "Search")).toMatchObject({ kind: "no" });
  expect(await pick(0, "Search", 1)).toMatchObject({ kind: "no" });
  expect(await pick(0, "Other")).toEqual({ kind: "no", why: "Fill in each field." });
  expect(await pick(0, "Login")).toEqual({ kind: "done" });
  expect(await pick(0, "Search")).toEqual({ kind: "no", why: "You used this already." });

  await expect.poll(() => used().get(pickId.parse({ line, at: 0 }))).toBe("Which next?\nLogin");
  expect(reach()).toBe("up");
  await expect
    .poll(async () => (await house.line(["read", "a"])).out)
    .toContain("You said: Which next?\nLogin");

  const form = '```form\n{"ask": "A shop", "fields": [{"name": "Name"}]}\n```';
  await house.line(["send", "a", `Draw\n${form}`, "--wait"]);
  const withForm = () =>
    drawn().find(({ line, pieces }) => line && pieces.some(({ kind }) => kind === "form"));
  await expect.poll(withForm).toBeDefined();
  expect(await pick(0, "Ann", withForm()?.line)).toEqual({ kind: "done" });
  await expect
    .poll(async () => (await house.line(["read", "a"])).out)
    .toContain("You said: A shop\nName: Ann");
});

test("a question on an issue keeps its words", async () => {
  const scope = await open();
  const question = { about: "agent", id: "q", ask: "Which?", choices: ["A"] } as const;
  const input = { question: { ...question, choices: ["A"] } };
  expect(scope.run(questionText, { input })).toContain("1. A");
});

const makeThread = (saved?: string): Thread => ({
  id: "a",
  rev: 1,
  title: "A",
  project: "home",
  agent: "script",
  waiting: [],
  last: 1,
  paused: false,
  lease: { n: 0, until: 0, wrote: 0 },
  saved,
});

test("a file comes from the save of its thread, and only for somebody who signed in", async () => {
  const dir = await mkdtemp(join(tmpdir(), "turnyard-files-"));
  closers.push(() => rm(dir, { recursive: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
    }).trim();
  git("init", "-q");
  const picture = new Uint8Array([137, 80, 78, 71, 0, 1, 2]);
  await writeFile(join(dir, "my chart.PNG"), picture);
  await writeFile(join(dir, "a.svg"), "<svg onload='x()'/>");
  await writeFile(join(dir, "a.bin"), new Uint8Array([0, 1]));
  git("add", ".");
  git("commit", "-qm", "one");
  const commit = git("rev-parse", "HEAD");

  const talks: string[] = [];
  const shown = files({
    trusted: operation({
      label: "test.trusted",
      input: z.object({ header: z.nullable(z.string()), need: z.custom<Need>() }),
      run: async (_, { input: { header } }) =>
        header === "Bearer key" ? ({ kind: "yes" } as const) : ({ kind: "no" } as const),
    }),
    add: operation({
      label: "test.add",
      input: z.object({
        project: z.string(),
        name: z.string(),
        body: z.instanceof(Uint8Array<ArrayBuffer>),
      }),
      run: async (_, { input: { project, name, body } }) => {
        const save = Buffer.from(project).toString("hex").padEnd(40, "0");
        return { name, save, size: body.byteLength };
      },
    }),
    known: operation({
      label: "test.known",
      input: z.object({ cookie: z.nullable(z.string()) }),
      run: async (_, { input: { cookie } }) => (cookie === "me" ? {} : undefined),
    }),
    state: operation({
      label: "test.state",
      input: z.object({ thread: z.string() }),
      run: async (_, { input: { thread } }) =>
        ({ a: makeThread(commit), new: makeThread() })[thread],
    }),
    project: operation({
      label: "test.project",
      input: z.object({ name: z.string() }),
      run: () => ({ repo: undefined }),
    }),
    store: operation({
      label: "test.store",
      input: z.object({ project: z.string(), repo: z.optional(z.string()) }),
      run: async () => dir,
    }),
    talk: operation({
      label: "test.talk",
      input: z.object({ project: z.string(), way: z.enum(["fetch", "push"]) }),
      run: async (_, { input: { way } }) => void talks.push(way),
    }),
  });
  const door = serve({ port: 0, hostname: "127.0.0.1", handlers: [shown], paths: ["/files"] });
  const seen = exits({ file: process.env.TINKER_EXITS });
  const scope = await createScope({ capsules: [seen, door, shown] }).ready;
  closers.push(() => scope.close());

  const url = scope.resolve(serve.url).get()?.href;
  const get = (query: Partial<Record<"thread" | "save" | "path", string>>, cookie = "me") =>
    fetch(new URL(`/files?${new URLSearchParams(JSON.parse(JSON.stringify(query)))}`, url), {
      headers: { cookie },
    });

  expect((await get({ thread: "a", path: "a.svg" }, "other")).status).toBe(401);

  const good = await get({ thread: "a", save: commit, path: "my chart.PNG" });
  expect(good.headers.get("content-type")).toBe("image/png");
  expect(good.headers.get("content-disposition")).toContain("inline; filename*=UTF-8''my%20chart");
  expect(good.headers.get("content-security-policy")).toContain("sandbox");
  expect(new Uint8Array(await good.arrayBuffer())).toEqual(picture);

  // The newest save, when nobody names one. A program in a picture is only text.
  const text = await get({ thread: "a", path: "a.svg" });
  expect(text.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(await text.text()).toContain("onload");
  const other = await get({ thread: "a", path: "a.bin" });
  expect(other.headers.get("content-disposition")).toContain("attachment");

  expect(talks).toEqual([]);
  for (const query of [
    { thread: "a", path: "none.txt" },
    { thread: "a", path: "../.git/config" },
    { thread: "a", save: "--help", path: "a.svg" },
    { thread: "a", save: "0".repeat(40), path: "a.svg" },
    { thread: "new", path: "a.svg" },
    { thread: "none", path: "a.svg" },
    { thread: "a", path: "" },
  ]) {
    expect((await get(query)).status).toBe(404);
  }
  expect(talks).toContain("fetch");

  const put = (query: string, body: BodyInit, headers: Record<string, string>) =>
    fetch(new URL(`/files?${query}`, url), { method: "POST", body, headers });
  const key = { authorization: "Bearer key" };
  expect((await put("name=a.txt", "one", {})).status).toBe(401);
  expect((await put("name=a.txt", "one", { authorization: "Bearer no" })).status).toBe(401);
  expect((await put("name=", "one", key)).status).toBe(400);
  expect((await put("name=a.txt", new Uint8Array(LARGEST + 1), key)).status).toBe(413);

  // A picture of a phone has some megabytes.
  const large = await put("name=a.jpg&project=shop", new Uint8Array(LARGEST), key);
  expect(await large.json()).toMatchObject({ name: "a.jpg", size: LARGEST });
  const added = await put("name=a.txt&project=shop", "one", { cookie: "me" });
  expect(await added.json()).toEqual({
    name: "a.txt",
    save: Buffer.from("shop").toString("hex").padEnd(40, "0"),
    size: 3,
  });
});
