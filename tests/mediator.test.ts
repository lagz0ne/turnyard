import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { afterEach, describe, expect, test } from "vite-plus/test";

import { keys } from "@/mediator/keys";
import { serversShape } from "@/mediator/shapes";
import { seal } from "@/seal";

import { begin as beginClaude, closeAll, closers, type Options, slow } from "./coder";
import { makeCodexModel } from "./codex-model";
import { makeHouse } from "./house";
import { TEAM } from "./rights";
import { makeTracker } from "./tracker";

// The MCP servers of other people, for the agents of a project.

afterEach(closeAll);

const servers = {
  tracker: {
    url: "https://tracker.example/mcp",
    projects: ["home"],
    tools: { find: "yes", add: "ask" },
  },
};

/** The role names the server. */
const preset = TEAM.replace("push]", "push, tracker]");

const beginCodex = async (options: Options) => {
  const model = makeCodexModel();
  closers.push(model.close);
  const more = { claude: model.url, agent: "codex", token: "sk-proj-false" };
  return { ...(await beginClaude({ ...more, ...options })), model };
};

/** Keeps the key as `turnyard login` does it, while the server runs. */
const signIn = async (home: string, key: string, name = "tracker") => {
  const closer = seal({ secret: "a seal for the tests, long enough" });
  const sealed = keys({ dir: join(home, "servers"), close: closer.close, open: closer.open });
  const capsules = [exits({ file: process.env.TINKER_EXITS }), closer, sealed];
  const scope = await createScope({ capsules }).ready;

  const saved = await scope.run(sealed.save, { input: { name, key } });
  await scope.close();
  return saved;
};

describe.each([
  ["claude", beginClaude],
  ["codex", beginCodex],
] as const)("%s", (_, begin) => {
  test("it uses another server, and you say yes where you want to", slow, async () => {
    const tracker = makeTracker({ key: "tracker-key" });
    const { model, house, send, answer } = await begin({ servers, preset, far: tracker.wire });
    await signIn(house.home, "tracker-key");

    const script = 'use tracker__find; use tracker__add {"title":"No tests"}; say All good';
    const asked = await send("a", script);
    expect(asked.code).toBe(10);
    expect(asked.out).toContain('? May it "tracker add {"title":"No tests"}"?');
    expect(tracker.issues).toEqual(["The search is slow"]);

    const done = await answer("a", "yes");
    expect(done.out).toContain("- done. All good");
    expect(tracker.issues).toEqual(["The search is slow", "No tests"]);

    const words = JSON.stringify(model.asked);
    expect(words).toContain("The search is slow");
    expect(words).toContain("Added: No tests");
    expect(words).not.toContain("tracker__clear");
    expect(words).not.toContain("tracker-key");
  });
});

test("you say no: nothing happens there", slow, async () => {
  const tracker = makeTracker();
  const { house, send, answer } = await beginClaude({ servers, preset, far: tracker.wire });
  await send("a", 'use tracker__add {"title":"x"}; say Fine');

  expect((await answer("a", "no")).out).toContain("- done. Fine");
  expect(tracker.issues).toHaveLength(1);
  expect((await house.line(["hosts", "--look"])).out).toMatch(
    /ok +server tracker +2 of its 3 tools/,
  );
});

const looked = async (options: Options) => {
  const house = await makeHouse(options);
  closers.push(house.close);
  return { house, look: async () => (await house.line(["hosts", "--look"])).out };
};

test("the look says what is wrong with a server", slow, async () => {
  const tracker = makeTracker({ key: "tracker-key" });
  const all = { ...servers.tracker, tools: { find: "yes", gone: "ask" } };
  const { house, look } = await looked({ servers: { tracker: all }, far: tracker.wire });

  expect(await look()).toContain("Run: turnyard login tracker --server");
  expect(await signIn(house.home, "two words")).toEqual({ kind: "bad key" });
  expect(await signIn(house.home, "tracker-key", "../x")).toEqual({ kind: "bad name" });
  expect(await signIn(house.home, "tracker-key")).toEqual({ kind: "saved" });
  expect(await look()).toContain("It has no gone. It has: find, add, clear.");
  tracker.state.trouble = "away";
  expect(await look()).toContain("tracker does not answer.");
});

test.each([
  ["plain HTTP to another machine", { url: "http://tracker.example/mcp" }],
  ["a tool with a rule that we do not know", { tools: { find: "maybe" } }],
  ["no project", { projects: [] }],
])("settings with %s are not good", (_, wrong) => {
  const all = { tracker: { ...servers.tracker, ...wrong } };
  expect(serversShape.safeParse(all).success).toBe(false);
});

test("a server on this machine needs no HTTPS, and no server has the name of our Git", () => {
  const here = { ...servers.tracker, url: "http://127.0.0.1:3845/mcp" };
  expect(serversShape.safeParse({ tracker: here }).success).toBe(true);
  expect(serversShape.safeParse({ git: here }).success).toBe(false);
});
