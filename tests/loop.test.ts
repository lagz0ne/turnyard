import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  client,
  methods,
  ndJsonStream,
  type NewSessionRequest,
  PROTOCOL_VERSION,
  type SessionUpdate,
  type ToolCallContent,
} from "@agentclientprotocol/sdk";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";

import type { Coder } from "@/host/accounts";
import { loop } from "@/loop";

import { type Answer, makeMind } from "./mind";
import { makeTracker } from "./tracker";

// Our own small agent, with a model that gives the answers of a list, and a client of the official
// package for ACP.

const closers: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).toReversed()) await close();
});

const file = (input: unknown) => ({ name: "str_replace_based_edit_tool", input });

const bash = (command: string) => ({ name: "bash", input: { command } });

const makeFolder = () => mkdtemp(join(tmpdir(), "turnyard-loop-"));

type Options = {
  readonly work?: string;
  readonly dir?: string;
  readonly patience?: number;
  /** Whose kind of model calls it makes. */
  readonly calls?: Coder;
  readonly context?: number;
  readonly skills?: string[];
};

/** The agent and who talks with it. `says` is all that it said. */
const begin = async (answers: readonly (Answer | Response)[], options: Options = {}) => {
  const work = options.work ?? (await makeFolder());
  const dir = options.dir ?? (await makeFolder());
  const { calls = "claude", context } = options;
  const mind = makeMind(answers, calls);
  const tracker = makeTracker({ key: "pass" });
  const wire = Object.assign(
    (...[to, more]: Parameters<typeof fetch>) => {
      const ask = new Request(to, more);
      return new URL(ask.url).pathname === "/mcp" ? tracker.wire(ask) : mind.answer(ask);
    },
    { preconnect: fetch.preconnect },
  );
  const own = loop({
    version: "1.2.3",
    work,
    dir,
    patience: options.patience ?? 20_000,
    provider: { url: "http://gate", key: "pass", calls },
    model: calls === "claude" ? "claude-opus-5-6" : "deep/seek",
    context,
    skills: options.skills,
    wire,
  });
  const scope = createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), own],
  });
  closers.push(() => scope.close());

  const there = new TransformStream<Uint8Array, Uint8Array>();
  const back = new TransformStream<Uint8Array, Uint8Array>();
  const ended = scope.run(own.speak, {
    input: { line: ndJsonStream(back.writable, there.readable) },
  });
  const says: SessionUpdate[] = [];
  const line = client({ name: "test" })
    .onNotification(methods.client.session.update, ({ params }) => void says.push(params.update))
    .connect(ndJsonStream(there.writable, back.readable));
  closers.push(async () => {
    line.close();
    await there.writable.close().catch(() => undefined);
    await ended;
  });

  const given: NewSessionRequest = {
    cwd: work,
    mcpServers: [
      {
        type: "http" as const,
        name: "turnyard",
        url: "http://gate/mcp",
        headers: [{ name: "Authorization", value: "Bearer pass" }],
      },
    ],
    systemPrompt: {
      mode: "append" as const,
      content: [{ type: "text" as const, text: "You work on the tasks of a queue." }],
    },
  };
  const call = line.agent;
  const hello = await call.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
  });
  return {
    work,
    dir,
    mind,
    tracker,
    says,
    hello,
    call,
    open: async () => {
      const { sessionId } = await call.request(methods.agent.session.new, given);
      return sessionId;
    },
    load: (sessionId: string) => call.request(methods.agent.session.load, { ...given, sessionId }),
    prompt: (sessionId: string, ...texts: string[]) =>
      call.request(methods.agent.session.prompt, {
        sessionId,
        prompt: texts.map((text) => ({ type: "text" as const, text })),
      }),
  };
};

const textOf = (content: ToolCallContent | undefined) => {
  if (content?.type === "diff") return `${content.oldText} > ${content.newText}`;
  const inner = content?.type === "content" ? content.content : undefined;
  return inner?.type === "text" ? inner.text : "";
};

/** The messages of the agent. */
const idsIn = (says: readonly SessionUpdate[]) =>
  says.flatMap((one) => (one.sessionUpdate === "agent_message_chunk" ? [one.messageId] : []));

/** The system prompt of a call. */
const system = (text: unknown) => [{ type: "text", text }];

/** What came of each call, in order. */
const gaveIn = (says: readonly SessionUpdate[]) =>
  says.flatMap((one) => {
    if (one.sessionUpdate !== "tool_call_update") return [];
    return [`${one.status} ${textOf(one.content?.[0])}`];
  });

/** Plays these calls, one answer for each, and gives what came of them. */
const doAll = async (calls: readonly { name: string; input: unknown }[], options?: Options) => {
  const answers = [...calls.map((one) => ({ blocks: [one] })), { blocks: [{ text: "Done." }] }];
  const it = await begin(answers, options);
  const over = await it.prompt(await it.open(), "Go");
  expect(over).toEqual({ stopReason: "end_turn" });
  return { ...it, gave: gaveIn(it.says) };
};

test("it says who it is, and does a task with its tools", async () => {
  const it = await begin([
    { blocks: [{ thought: "I look first" }, { text: "I run it." }, bash("echo hi > a.txt")] },
    { blocks: [{ text: "It is there." }] },
  ]);
  expect(it.hello.agentInfo).toMatchObject({ name: "turnyard-loop", version: "1.2.3" });

  const id = await it.open();
  expect(await it.prompt(id, "Make a.txt")).toEqual({ stopReason: "end_turn" });

  expect(await readFile(join(it.work, "a.txt"), "utf8")).toBe("hi\n");
  const [first, second] = idsIn(it.says);
  expect(first).not.toBe(second);
  expect(it.says).toMatchObject([
    { sessionUpdate: "agent_thought_chunk", content: { text: "I look first" } },
    { sessionUpdate: "agent_message_chunk", messageId: first, content: { text: "I run it." } },
    { sessionUpdate: "usage_update", used: 3210 },
    { sessionUpdate: "tool_call", kind: "execute", title: "echo hi > a.txt" },
    { sessionUpdate: "tool_call_update", status: "completed" },
    { sessionUpdate: "agent_message_chunk", messageId: second, content: { text: "It is there." } },
    { sessionUpdate: "usage_update", used: 3210 },
  ]);
  // The model gets its own words back as they were, with the thought.
  expect(it.mind.asked[1]).toMatchObject({
    model: "claude-opus-5-6",
    messages: [
      { role: "user", content: [{ type: "text", text: "Make a.txt" }] },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "I look first", signature: "c2lnbmVk" },
          { type: "text", text: "I run it." },
          { type: "tool_use", name: "bash", input: { command: "echo hi > a.txt" } },
        ],
      },
      { role: "user", content: [{ type: "tool_result", content: "(no words)" }] },
    ],
  });
  expect(it.mind.heads[0]?.get("authorization")).toBe("Bearer pass");
});

test("its system prompt has the words of Turnyard, the rules and the skills of the project", async () => {
  const work = await makeFolder();
  const skill = async (folder: string, text: string) => {
    await mkdir(join(work, folder), { recursive: true });
    await writeFile(join(work, folder, "SKILL.md"), text);
  };
  await writeFile(join(work, "AGENTS.md"), "Use tabs.\n");
  await skill(".agents/skills/release", "---\nname: release\ndescription: For a release.\n---\n");
  await skill(".claude/skills/release", "---\nname: release\ndescription: The same.\n---\n");
  await skill(".claude/skills/empty", "no head\n");
  const it = await begin([{ blocks: [{ text: "Yes." }] }], { work });

  await it.prompt(await it.open(), "Hi");

  const [asked] = it.mind.asked;
  expect(asked).toMatchObject({
    system: system(expect.stringContaining("You work on the tasks of a queue.")),
    cache_control: { type: "ephemeral", ttl: "1h" },
  });
  expect(asked).toMatchObject({
    system: system(expect.stringContaining("in AGENTS.md:\n\nUse tabs.")),
  });
  expect(asked).toMatchObject({
    system: system(
      expect.stringMatching(/- release \(\.agents\/skills\/release\/SKILL\.md\): For a release\.$/),
    ),
  });

  // Its role names the skills that it is told about.
  const less = await begin([{ blocks: [{ text: "Yes." }] }], { work, skills: ["other"] });
  await less.prompt(await less.open(), "Hi");
  expect(JSON.stringify(less.mind.asked[0])).not.toContain("For a release.");
});

test("its shell stays for the next command, and says how each one ended", async () => {
  const { gave } = await doAll([
    bash("mkdir in && cd in && export A=1"),
    bash("echo $(basename $PWD) $A; false"),
    bash("sleep 30 & echo beside"),
    bash("cat"),
    bash("exit 3"),
    bash("basename $PWD | head -c 12; echo; echo ${A:-none}"),
    { name: "bash", input: { restart: true } },
    { name: "bash", input: { command: 1 } },
  ]);

  expect(gave.slice(0, 5)).toEqual([
    "completed (no words)",
    "failed in 1\n(It ended with 1.)",
    "completed beside",
    "completed (no words)",
    "failed (It ended the shell. The next command gets a new one.)",
  ]);
  expect(gave.slice(5, 7)).toEqual([
    "completed turnyard-loo\nnone",
    "completed The shell is a new one.",
  ]);
  expect(gave[7]).toMatch(/^failed /);
});

test("long words lose their middle, and a command that takes too long is stopped", async () => {
  const { gave, work } = await doAll(
    [bash("echo first; seq 1 9000; echo last"), bash("echo on; sleep 20; touch never")],
    { patience: 1000 },
  );

  expect(gave[0]).toMatch(/^completed first\n1\n/);
  expect(gave[0]).toMatch(/\(\d+ bytes are left out here\.\)/);
  expect(gave[0]).toMatch(/9000\nlast$/);
  expect(gave[1]).toContain("on\n(It took more than 1 seconds, so it was stopped.");
  expect(await readdir(work)).toEqual([]);
});

test("its file tool looks at files and folders, and changes them", async () => {
  const { gave, work, says } = await doAll([
    file({ command: "view", path: "." }),
    file({ command: "create", path: "in/a.txt", file_text: "one\ntwo\ntwo\nthree\n" }),
    file({ command: "view", path: "." }),
    file({ command: "view", path: "in/a.txt", view_range: [2, 3] }),
    file({ command: "view", path: "in/a.txt", view_range: [4, -1] }),
    file({ command: "str_replace", path: "in/a.txt", old_str: "one", new_str: "1" }),
    file({ command: "str_replace", path: "in/a.txt", old_str: "two", new_str: "2" }),
    file({ command: "str_replace", path: "in/a.txt", old_str: "ten" }),
    file({ command: "insert", path: "in/a.txt", insert_line: 0, insert_text: "zero\n" }),
    file({ command: "insert", path: "in/a.txt", insert_line: 9, insert_text: "no" }),
    file({ command: "view", path: "in/a.txt" }),
    file({ command: "view", path: "none" }),
    file({ command: "fly", path: "none" }),
  ]);

  expect(gave.slice(0, 11)).toEqual([
    "completed (empty)",
    "completed null > one\ntwo\ntwo\nthree\n",
    "completed in/",
    "completed 2\ttwo\n3\ttwo",
    "completed 4\tthree\n5\t",
    "completed one > 1",
    "failed The old text is there 2 times. It must be there once.",
    "failed The old text is not there. It must be there once.",
    "completed null > zero\n",
    "failed The file has 6 lines.",
    "completed 1\tzero\n2\t1\n3\ttwo\n4\ttwo\n5\tthree\n6\t",
  ]);
  expect(gave[11]).toMatch(/^failed .*ENOENT/);
  expect(gave[12]).toMatch(/^failed /);
  expect(await readFile(join(work, "in", "a.txt"), "utf8")).toBe("zero\n1\ntwo\ntwo\nthree\n");
  const calls = says.filter((one) => one.sessionUpdate === "tool_call");
  expect(calls[0]).toMatchObject({ kind: "read", title: "." });
  expect(calls[1]).toMatchObject({ kind: "edit", title: "in/a.txt" });
  expect(calls[12]).toMatchObject({ kind: "other", title: "str_replace_based_edit_tool" });
});

test("a large file comes in parts", async () => {
  const work = await makeFolder();
  await writeFile(join(work, "large"), "x".repeat(70_000));

  const { gave } = await doAll([file({ command: "view", path: "large" })], { work });

  expect(gave[0]).toMatch(/\(The rest is left out\. Ask for a range\.\)$/);
  expect(gave[0]?.length).toBeLessThan(61_000);
});

test("it uses the tools of Turnyard", async () => {
  const { gave, tracker, mind, says } = await doAll([
    { name: "turnyard_add", input: { title: "The page is slow" } },
    { name: "turnyard_add", input: { title: "" } },
    { name: "turnyard_none", input: {} },
  ]);

  expect(gave).toEqual([
    "completed Added: The page is slow",
    "failed It needs a title.",
    'failed There is no tool "turnyard_none".',
  ]);
  expect(tracker.issues).toContain("The page is slow");
  expect(mind.asked[0]).toMatchObject({
    tools: expect.arrayContaining([
      expect.objectContaining({ name: "turnyard_add", description: "Adds an issue." }),
    ]),
  });
  expect(says.find((one) => one.sessionUpdate === "tool_call")).toMatchObject({
    kind: "other",
    title: "turnyard_add",
    rawInput: { title: "The page is slow" },
  });
});

test("a new program goes on with the session, also after a cut in the middle of a call", async () => {
  const before = await begin([{ blocks: [{ text: "First." }] }, { blocks: [bash("sleep 20")] }]);
  const id = await before.open();
  await before.prompt(id, "One", "(turnyard: 1)");
  void before.prompt(id, "Two").catch(() => undefined);
  await expect.poll(() => before.says.at(-1)).toMatchObject({ sessionUpdate: "tool_call" });
  // The program stopped while it wrote a line.
  const story = join(before.dir, `${id}.jsonl`);
  await writeFile(story, '{"role":"us', { flag: "a" });

  const after = await begin([{ blocks: [{ text: "Third." }] }], {
    dir: before.dir,
    work: before.work,
  });
  await after.load(id);
  expect(after.says).toMatchObject(
    ["One", "(turnyard: 1)", "Two"].map((text) => ({
      sessionUpdate: "user_message_chunk",
      content: { text },
    })),
  );
  expect(await after.prompt(id, "Three")).toEqual({ stopReason: "end_turn" });

  expect(after.mind.asked[0]).toMatchObject({
    system: system(expect.stringContaining("You work on the tasks of a queue.")),
    messages: [
      { role: "user" },
      { role: "assistant", content: [{ text: "First." }] },
      { role: "user" },
      { role: "assistant", content: [{ type: "tool_use" }] },
      { role: "user", content: [{ type: "tool_result", is_error: true }, { text: "Three" }] },
    ],
  });
  const lines = (await readFile(story, "utf8")).trimEnd().split("\n");
  expect(lines).toHaveLength(11);
  for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
});

test("it does not know a session that is not there", async () => {
  const it = await begin([]);

  await expect(it.load("none")).rejects.toThrow("not found");
  await expect(it.prompt("none", "Hi")).rejects.toThrow("not found");
});

test("a stop ends the turn and its command, and the next turn goes on", async () => {
  const it = await begin([
    { blocks: [bash("sleep 1 && touch never")] },
    { blocks: [{ text: "Yes." }] },
  ]);
  const id = await it.open();
  const works = it.prompt(id, "Go");
  await expect.poll(() => it.says.at(-1)).toMatchObject({ sessionUpdate: "tool_call" });

  await it.call.notify(methods.agent.session.cancel, { sessionId: id });

  expect(await works).toEqual({ stopReason: "cancelled" });
  expect(await it.prompt(id, "Are you there?")).toEqual({ stopReason: "end_turn" });
  await Bun.sleep(1100);
  expect(await readdir(it.work)).toEqual([]);
});

test("it says why the model did not end its answer", async () => {
  const error = { type: "error", error: { type: "authentication_error", message: "Ended." } };
  const it = await begin([
    { blocks: [{ text: "A long" }], why: "max_tokens" },
    { blocks: [bash("touch half")], why: "max_tokens" },
    { blocks: [], why: "refusal" },
    Response.json(error, { status: 401 }),
    { blocks: [{ summary: "They want a.txt." }, { text: "I go on." }] },
    { blocks: [{ text: "Yes." }] },
  ]);
  const id = await it.open();

  expect(await it.prompt(id, "One")).toEqual({ stopReason: "max_tokens" });
  expect(await it.prompt(id, "Two")).toEqual({ stopReason: "max_tokens" });
  expect(await it.prompt(id, "Three")).toEqual({ stopReason: "refusal" });
  await expect(it.prompt(id, "Four")).rejects.toThrow("Ended.");
  expect(await it.prompt(id, "Five")).toEqual({ stopReason: "end_turn" });

  // A call that was cut did not run, and nobody keeps it.
  expect(await readdir(it.work)).toEqual([]);
  expect(JSON.stringify(it.mind.asked.at(-1))).not.toContain("touch half");
  // Only the model reads its summary.
  expect(it.says.slice(-3)).toMatchObject([
    { sessionUpdate: "compaction_update", status: "completed" },
    { sessionUpdate: "agent_message_chunk", content: { text: "I go on." } },
    { sessionUpdate: "usage_update" },
  ]);

  await it.prompt(id, "Six");
  expect(it.mind.asked.at(-1)).toMatchObject({
    context_management: { edits: [{ type: "compact_20260112" }] },
    messages: expect.arrayContaining([
      {
        role: "assistant",
        content: [
          { type: "compaction", content: "They want a.txt." },
          expect.objectContaining({ type: "text", text: "I go on." }),
        ],
      },
    ]),
  });
});

// Most other models have the form of calls that OpenAI made.

const others = { calls: "codex", context: 20_000 } as const;

test("a model of another maker does a task, and reads its own thoughts again", async () => {
  const it = await begin(
    [
      { blocks: [{ thought: "I look first" }, { text: "I run it." }, bash("echo hi > a.txt")] },
      { blocks: [file({ command: "view", path: "a.txt" })] },
      { blocks: [{ text: "It is there." }] },
    ],
    others,
  );

  expect(await it.prompt(await it.open(), "Make a.txt")).toEqual({ stopReason: "end_turn" });

  expect(gaveIn(it.says)).toEqual(["completed (no words)", "completed 1\thi\n2\t"]);
  expect(it.says.slice(0, 3)).toMatchObject([
    { sessionUpdate: "agent_thought_chunk", content: { text: "I look first" } },
    { sessionUpdate: "agent_message_chunk", content: { text: "I run it." } },
    { sessionUpdate: "usage_update", used: 100, size: 20_000 },
  ]);
  expect(it.mind.paths[0]).toBe("/v1/chat/completions");
  expect(it.mind.heads[0]?.get("authorization")).toBe("Bearer pass");
  expect(it.mind.asked[1]).toMatchObject({
    model: "deep/seek",
    max_tokens: 5000,
    tools: expect.arrayContaining([
      { type: "function", function: expect.objectContaining({ name: "bash" }) },
      { type: "function", function: expect.objectContaining({ name: "turnyard_add" }) },
    ]),
    messages: [
      { role: "system", content: expect.stringContaining("You work on the tasks of a queue.") },
      { role: "user", content: "Make a.txt" },
      {
        role: "assistant",
        content: "I run it.",
        reasoning_content: "I look first",
        tool_calls: [{ function: { name: "bash", arguments: '{"command":"echo hi > a.txt"}' } }],
      },
      { role: "tool", content: "(no words)" },
    ],
  });
  expect(JSON.stringify(it.mind.asked[1])).not.toMatch(
    /cache_control|bash_2025|context_management/,
  );
});

test("a long session gets a summary, and a new program goes on with it", async () => {
  const before = await begin(
    [
      { blocks: [bash("echo one")], read: 15_000 },
      { blocks: [{ thought: "What matters" }, { text: "They want a.txt." }] },
      { blocks: [{ text: "Done." }], read: 14_500 },
    ],
    others,
  );
  const id = await before.open();
  await before.prompt(id, "Long words");

  const [, asked, next] = before.mind.asked;
  expect(asked).toMatchObject({ tool_choice: "none" });
  expect(JSON.stringify(asked)).toContain("Write only the summary.");
  expect(JSON.stringify(next)).toContain("A summary of this session so far:\\n\\nThey want a.txt.");
  expect(JSON.stringify(next)).not.toContain("Long words");
  expect(before.says).toContainEqual(
    expect.objectContaining({ sessionUpdate: "compaction_update", status: "completed" }),
  );
  expect(JSON.stringify(before.says)).not.toContain("They want a.txt.");

  // Its last answer was long again. So the next program starts with a summary, and the first one of
  // these is a half, so nothing takes the place of the session.
  const after = await begin(
    [
      { blocks: [{ text: "Hal" }], why: "max_tokens" },
      { blocks: [{ text: "Fine." }], read: 14_500 },
      { blocks: [{ text: "All is done." }] },
      { blocks: [{ text: "Good." }] },
    ],
    { ...others, dir: before.dir, work: before.work },
  );
  await after.load(id);
  expect(after.says).toMatchObject([{ content: { text: "Long words" } }]);
  await after.prompt(id, "Two");
  await after.prompt(id, "Three");

  const [, two, , three] = after.mind.asked;
  expect(JSON.stringify(two)).toContain("They want a.txt.");
  expect(two).toMatchObject({ messages: { length: 4 } });
  expect(three).toMatchObject({
    messages: [
      { role: "system" },
      { role: "user", content: expect.stringContaining("All is done.") },
      { role: "user", content: "Three" },
    ],
  });
});

test("it says what the provider of another model says, and a broken call is an error for the model", async () => {
  const lines = (...parts: unknown[]) =>
    new Response(parts.map((one) => `data: ${JSON.stringify(one)}\n\n`).join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  const half = { id: "c", choices: [{ index: 0, delta: { content: "I be" } }] };
  const it = await begin(
    [
      Response.json({ error: { message: "No such model." } }, { status: 404 }),
      lines(half, { error: { message: "It broke." } }),
      { blocks: [{ name: "bash", input: '{"command": "touch' }] },
      { blocks: [{ text: "Once more." }] },
      { blocks: [], why: "refusal" },
      { blocks: [bash("touch half")], why: "max_tokens" },
    ],
    others,
  );
  const id = await it.open();

  await expect(it.prompt(id, "One")).rejects.toThrow("No such model.");
  await expect(it.prompt(id, "Two")).rejects.toThrow("It broke.");
  expect(await it.prompt(id, "Three")).toEqual({ stopReason: "end_turn" });
  expect(gaveIn(it.says)).toEqual([expect.stringMatching(/^failed /)]);
  expect(await it.prompt(id, "Four")).toEqual({ stopReason: "refusal" });
  expect(await it.prompt(id, "Five")).toEqual({ stopReason: "max_tokens" });
  expect(await readdir(it.work)).toEqual([]);
});

test("a stop ends a call of another model in the middle", async () => {
  const gone = Promise.withResolvers<void>();
  const endless = new ReadableStream<Uint8Array>({
    start: (out) => {
      const part = { id: "c", choices: [{ index: 0, delta: { content: "I begin" } }] };
      out.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(part)}\n\n`));
    },
    cancel: () => gone.resolve(),
  });
  const headers = { "content-type": "text/event-stream" };
  const it = await begin(
    [new Response(endless, { headers }), { blocks: [{ text: "Yes." }] }],
    others,
  );
  const id = await it.open();
  const works = it.prompt(id, "Go");
  await expect.poll(() => it.says.at(-1)).toMatchObject({ content: { text: "I begin" } });

  await it.call.notify(methods.agent.session.cancel, { sessionId: id });

  expect(await works).toEqual({ stopReason: "cancelled" });
  await gone.promise;
  expect(await it.prompt(id, "Are you there?")).toEqual({ stopReason: "end_turn" });
});
