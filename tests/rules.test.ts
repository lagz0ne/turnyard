import { exits } from "@tinkered/cli/test";
import { capsule, createScope } from "@tinkered/core";
import { afterEach, expect, test } from "vite-plus/test";

import { decide } from "@/thread/decide";
import { EFFECT, LEASE, RETRY, WAITING } from "@/thread/numbers";
import type { Input, InputOf, Rule, Task, Thread, Word } from "@/thread/shapes";

import { makeRights } from "./rights";

// The rules of one thread, one by one. `model/rules.ts` runs the same operation in each order.

const closers: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const rules = capsule({ label: "test.rules", exports: { decide } });

/** One thread, with a time that the test moves. */
const makeThread = async (more: Partial<InputOf<"send">> = {}) => {
  const own = rules();
  const scope = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), own],
  }).ready;
  closers.push(() => scope.close());
  let thread: Thread | undefined;
  let now = 1000;
  let wrote = 0;

  const say = (input: Input) => {
    const said = scope.run(own.decide, { input: { id: "a", thread, input, now } });
    if (said.kind === "step") thread = said.thread;
    return said;
  };
  const send = (id: string, task: Partial<Task> = {}, had = false) =>
    say({
      kind: "send",
      task: { id, by: "ann", text: `do ${id}`, how: "next", at: now, ...task },
      had,
      project: "home",
      agent: "script",
      role: makeRights(),
      ...more,
    });
  const write = (word: Word, rule: Rule = "yes") => {
    wrote += 1;
    return say({ kind: "write", lease: thread?.lease.n ?? 0, n: wrote, word, rule });
  };
  const take = (host = "box") => {
    wrote = 0;
    return say({ kind: "take", host });
  };
  const answer = (value: string, question = thread?.question?.id ?? "") =>
    say({ kind: "answer", question, value, by: "ann" });
  return {
    say,
    send,
    write,
    take,
    answer,
    wait: (ms: number) => {
      now += ms;
    },
    state: () => thread,
    waiting: () => thread?.waiting.map((task) => task.id),
  };
};

const push = { kind: "want", call: { name: "push", input: "main" } } as const;

test("a task that comes twice is one task, and a list has an end", async () => {
  const { say, send, waiting } = await makeThread();
  expect(say({ kind: "stop" })).toEqual({ kind: "no", why: 'There is no thread "a".' });

  for (let i = 0; i < WAITING; i += 1) send(`t${i}`);
  expect(send("t0", {}, true)).toEqual({ kind: "same" });
  expect(send("more")).toMatchObject({ kind: "no", why: expect.stringContaining("the limit") });
  expect(waiting()).toHaveLength(WAITING);
});

test("a person changes the list while it waits", async () => {
  const { say, send, waiting } = await makeThread();
  for (const id of ["t1", "t2", "t3"]) send(id);
  expect(say({ kind: "move", task: "t3", before: "t1" }).kind).toBe("step");
  expect(waiting()).toEqual(["t3", "t1", "t2"]);
  expect(say({ kind: "move", task: "t2" }).kind).toBe("same");
  expect(say({ kind: "move", task: "t2", before: "no" }).kind).toBe("no");
  expect(say({ kind: "edit", task: "t2", text: "new" }).kind).toBe("step");
  expect(say({ kind: "edit", task: "t2", text: "new" }).kind).toBe("same");
  expect(say({ kind: "edit", task: "no", text: "new" }).kind).toBe("no");

  expect(say({ kind: "drop", task: "t1" })).toMatchObject({
    lines: [{ n: 1, body: { kind: "close", task: "t1", end: "dropped" } }],
  });
  expect(say({ kind: "drop", task: "t1" }).kind).toBe("no");
  expect(waiting()).toEqual(["t3", "t2"]);
});

test("a thread from a backup that no machine had, and with no calls after it, stays as it is", async () => {
  const { say, send, take, state } = await makeThread();
  send("t1");
  expect(say({ kind: "lost", calls: [] })).toEqual({ kind: "same" });

  take();
  expect(say({ kind: "lost", calls: [] }).kind).toBe("step");
  expect(state()?.lease.host).toBeUndefined();
});

test("your stop counts more than what an agent plans itself", async () => {
  const { say, send, state } = await makeThread();
  send("t1");
  say({ kind: "stop" });
  const stopped = state()?.paused;
  send("t2", { by: "a", other: true, notBefore: 9000 });
  expect([stopped, state()?.paused]).toEqual([true, true]);

  send("t3");
  expect(state()?.paused).toBe(false);
});

test('"now" goes to the agent that works, and a dropped one gives it no words', async () => {
  const { say, send, take, write, waiting } = await makeThread();
  send("t1");
  take();
  send("t2");
  send("t3", { how: "now" });
  send("t4", { how: "now" });
  expect(waiting()).toEqual(["t3", "t4", "t2"]);

  expect(write({ kind: "took", task: "t3" })).toMatchObject({
    lines: [{ body: { kind: "task", task: { id: "t3" } } }],
  });
  say({ kind: "drop", task: "t4" });
  expect(write({ kind: "took", task: "t4" })).toMatchObject({ kind: "step", lines: [] });
  expect(waiting()).toEqual(["t2"]);
});

test("only the host that has the thread can write, and each word counts once", async () => {
  const { say, send, take, write, wait, state } = await makeThread();
  send("t1");
  expect(take().kind).toBe("step");
  expect(take()).toMatchObject({ kind: "no", why: "It does not want a host now." });
  expect(write({ kind: "text", text: "one" }).kind).toBe("step");

  const word = { kind: "text", text: "one" } as const;
  expect(say({ kind: "write", lease: 1, n: 1, word, rule: "yes" }).kind).toBe("same");
  expect(say({ kind: "write", lease: 1, n: 3, word, rule: "yes" }).kind).toBe("no");
  expect(say({ kind: "write", lease: 0, n: 2, word, rule: "yes" }).kind).toBe("no");
  expect(say({ kind: "beat", lease: 1 })).toMatchObject({ kind: "step", tell: false });

  wait(LEASE);
  expect(say({ kind: "beat", lease: 1 }).kind).toBe("no");
  expect(say({ kind: "look" })).toMatchObject({ lines: [{ body: { kind: "fault", tries: 1 } }] });
  expect(say({ kind: "look" }).kind).toBe("same");
  expect(say({ kind: "stopped", lease: 1 }).kind).toBe("same");
  expect(state()?.lease.host).toBeUndefined();
});

/** A thread whose session can be full. */
const makeLong = async () => {
  const role = makeRights({ maxContext: 5000, handoff: { limit: 900, maxTotal: 1 } });
  const all = await makeThread({ role });
  return {
    ...all,
    /** A machine takes it, its session gets full, and its agent hands the task on. */
    handOn: () => {
      all.take();
      all.write({ kind: "full", size: 5000 });
      expect(all.write({ kind: "handoff", next: "Go on." }).kind).toBe("step");
      all.write({ kind: "end", text: "" });
      return all.state();
    },
  };
};

test("only a full session can hand its task on", async () => {
  const { send, take, write, handOn } = await makeLong();
  send("t1");
  take();
  expect(write({ kind: "handoff", next: "Go on." })).toEqual({
    kind: "no",
    why: "Its session is not full.",
  });

  expect(handOn()).toMatchObject({ turn: { task: { id: "t1" }, handoffs: 1 } });
});

test("your answer and your newer message start the count of fresh sessions again", async () => {
  const { send, answer, wait, handOn, state } = await makeLong();
  const handoffs = () => state()?.turn?.handoffs;
  send("t1");
  handOn();
  expect(handOn()?.question?.about).toBe("tries");
  answer("try again");
  expect(handoffs()).toBeUndefined();

  handOn();
  // The agent of another thread, or this one itself, is no person.
  send("t2", { by: "b", other: true });
  expect(handoffs()).toBe(1);
  wait(10);
  send("t3");
  expect(handoffs()).toBeUndefined();
});

test("a thread stays on the machine that took it first", async () => {
  const { say, send, take, state } = await makeThread();
  send("t1");
  expect(state()?.home).toBeUndefined();

  take();
  expect(state()?.home).toBe("box");

  say({ kind: "stopped", lease: 1 });
  expect(say({ kind: "take", host: "ship" })).toEqual({ kind: "no", why: "Its place is box." });
  expect(take()).toMatchObject({ kind: "step", thread: { home: "box", lease: { n: 2 } } });
});

test("a new thread can name its machine, and an old one is on the server", async () => {
  const { say, take, state } = await makeThread();
  const task = { id: "t1", by: "ann", text: "do it", how: "next", at: 1000 } as const;
  const about = { kind: "send", had: false, project: "home", agent: "script" } as const;
  say({ ...about, task, home: "ship" });
  expect(take()).toEqual({ kind: "no", why: "Its place is ship." });
  expect(say({ kind: "take", host: "ship" })).toMatchObject({ kind: "step" });

  // A thread from before machines had names.
  const old = state();
  if (!old) throw new Error("There is no thread.");
  const own = rules();
  const scope = await createScope({ capsules: [own] }).ready;
  closers.push(() => scope.close());
  const said = scope.run(own.decide, {
    input: {
      id: "a",
      thread: { ...old, home: undefined, lease: { n: 3, until: 0, wrote: 0 } },
      input: { kind: "take", host: "ship" },
      now: 2000,
    },
  });
  expect(said).toEqual({ kind: "no", why: "Its place is here." });
});

test("a turn that fails waits longer each time, and then it asks", async () => {
  const { send, take, write, wait, answer, state } = await makeThread();
  send("t1");

  for (let tries = 1; tries < 5; tries += 1) {
    take();
    write({ kind: "fault", why: "No model." });
    expect(take().kind).toBe("no");
    wait(RETRY * 2 ** (tries - 1));
  }

  take();
  expect(write({ kind: "fault", why: "No model." })).toMatchObject({
    lines: [{ body: { kind: "fault", tries: 5 } }, { body: { kind: "question" } }],
  });
  expect(answer("later")).toMatchObject({ kind: "no", why: "Pick one of: try again, skip" });
  expect(answer("1").kind).toBe("step");
  expect(state()?.turn?.tries).toBe(0);
});

test("a question has one answer", async () => {
  const { say, send, take, write, answer, state } = await makeThread();
  send("t1");
  take();

  expect(write({ kind: "ask", ask: "Which?", choices: ["red", "blue"] }).kind).toBe("step");
  const { id = "" } = state()?.question ?? {};
  expect(answer("2")).toMatchObject({ lines: [{ body: { kind: "answer", value: "blue" } }] });
  expect(answer("2", id).kind).toBe("same");
  expect(answer("1", id)).toMatchObject({ kind: "no", why: "It has an answer already: 2" });
  expect(answer("1", "q99")).toMatchObject({ kind: "no", why: "The question q99 is not open." });
  expect(say({ kind: "go" }).kind).toBe("same");
});

test("a push is written down first, and it is never repeated without a yes", async () => {
  const { say, send, take, write, wait, answer } = await makeThread();
  send("t1");
  take();

  expect(write(push)).toMatchObject({
    lines: [{ body: { kind: "wanted" } }],
    act: { id: "e2", name: "push", input: "main" },
  });
  expect(write(push)).toMatchObject({ kind: "no", why: "One call at a time." });
  say({ kind: "stopped", lease: 1 });
  expect(take().kind).toBe("no");

  wait(EFFECT);
  expect(say({ kind: "look" })).toMatchObject({
    lines: [{ body: { question: { about: "happened" } } }],
  });
  expect(answer("run it again")).toMatchObject({ act: { id: "e5" } });
  expect(say({ kind: "outcome", effect: "e2", end: "done", text: "" }).kind).toBe("same");
  expect(say({ kind: "outcome", effect: "e5", end: "done", text: "" }).kind).toBe("step");
});

test("a role that may write has no changes to answer for", async () => {
  const { send, take, write } = await makeThread();
  send("t1");
  take();

  expect(write({ kind: "changed", files: ["a.txt"] })).toEqual({
    kind: "no",
    why: "It may have these files.",
  });
});

test("your rule can refuse a push, or ask you", async () => {
  const { say, send, take, write, answer, state } = await makeThread();
  send("t1");
  take();

  expect(write(push, "no")).toMatchObject({ lines: [{ body: { end: "refused" } }] });
  expect(write(push, "ask").kind).toBe("step");
  // The agent still waits for its tool. So nobody else gets the thread yet.
  expect(state()?.lease.host).toBe("box");
  expect(say({ kind: "stopped", lease: 1 }).kind).toBe("step");
  expect(answer("no")).toMatchObject({
    lines: [{ body: { value: "no" } }, { body: { kind: "outcome", end: "refused" } }],
  });
});

test("a refused push names the roles that may push", async () => {
  const may = { files: "write", push: true } as const;
  const no = { files: "read", push: false } as const;
  const say = async (team: Record<string, typeof may | typeof no>) => {
    const { send, take, write } = await makeThread({ role: makeRights({ tools: [], team }) });
    send("t1");
    take();
    const said = write(push);
    return said.kind === "step" && said.lines[0]?.body.kind === "outcome"
      ? said.lines[0].body.text
      : "";
  };
  expect(await say({ lead: no, ship: may, build: may })).toContain(
    'Only "ship" and "build" may push.',
  );
  expect(await say({ lead: no })).toContain("No role of it may push.");
});

test("stop ends the turn, and the list waits for go", async () => {
  const { say, send, take, write, state } = await makeThread();
  send("t1");
  send("t2");
  take();
  write(push);

  expect(say({ kind: "stop" })).toMatchObject({
    lines: [{ body: { end: "stopped", text: expect.stringContaining("was on its way") } }],
  });
  expect(say({ kind: "stop" }).kind).toBe("same");
  expect(say({ kind: "beat", lease: 1 }).kind).toBe("no");
  say({ kind: "stopped", lease: 1 });
  expect(take().kind).toBe("no");
  expect(say({ kind: "go" }).kind).toBe("step");
  expect(take()).toMatchObject({ lines: [{ body: { task: { id: "t2" } } }] });
  write({ kind: "end", text: "Done." });
  expect(state()).toMatchObject({ turn: undefined, waiting: [] });
});

test("a backup is named once, when it starts to pay", async () => {
  const { say, send, write, take, state } = await makeThread();
  const run = { kind: "run", agent: "claude", version: "1", model: "m", trace: "t" } as const;
  const instead = { account: "work", why: "ended" } as const;
  send("t1");
  take();
  const first = write({ ...run, account: "own", instead });
  expect(first).toMatchObject({ lines: [{ body: { account: "own", instead } }] });
  expect(state()).toMatchObject({ payer: "own" });
  const second = write({ ...run, account: "own", instead });
  expect(second).toMatchObject({ lines: [{ body: { account: "own", instead: undefined } }] });

  // You choose another one: the next try does not wait any more.
  write({ kind: "fault", why: "full", again: 3_600_000 });
  expect(state()?.notBefore).toBeDefined();
  expect(say({ kind: "use", account: "home" })).toMatchObject({ kind: "step", lines: [] });
  expect(state()).toMatchObject({ account: "home", notBefore: undefined });
  expect(say({ kind: "use", account: "home" })).toEqual({ kind: "same" });
});

test("another machine gets it with its next run, from its last save", async () => {
  const { say, send, write, take, answer, state } = await makeThread();
  send("t1");
  // No machine had it, so it only gets another place.
  expect(say({ kind: "on", host: "ship" })).toMatchObject({ thread: { home: "ship" }, lines: [] });
  expect(take()).toEqual({ kind: "no", why: "Its place is ship." });
  say({ kind: "on", host: "box" });
  expect(take()).toMatchObject({ lines: [{ body: { kind: "task" } }] });
  write({ kind: "session", session: "s1" });
  write({ kind: "saved", commit: "c1", left: [] });

  // The run that works now stays where it is.
  expect(say({ kind: "on", host: "ship" })).toMatchObject({ thread: { home: "box", to: "ship" } });
  expect(say({ kind: "on", host: "ship" })).toEqual({ kind: "same" });
  write({ kind: "unsaved", why: "no room" });
  write({ kind: "ask", ask: "Which?", choices: ["a", "b"] });
  answer("a");
  expect(take()).toEqual({ kind: "no", why: "Its place is ship." });
  const moved = take("ship");
  expect(moved).toMatchObject({
    lines: [{ body: { kind: "moved", from: "box", to: "ship", lost: true } }],
    thread: { home: "ship", moved: { n: 1, save: "c1" }, turn: { task: { id: "t1" } } },
  });
  expect(state()?.session).toBeUndefined();
  expect(state()?.unsaved).toBeUndefined();
  expect(state()?.to).toBeUndefined();

  // You change your mind before it goes.
  say({ kind: "on", host: "box" });
  expect(say({ kind: "on", host: "ship" })).toMatchObject({ thread: { to: undefined } });
  write({ kind: "end", text: "Done." });

  // With a new task, the move comes before it.
  say({ kind: "on", host: "box" });
  send("t2");
  const back = take();
  expect(back).toMatchObject({
    lines: [{ body: { kind: "moved", to: "box", lost: false } }, { n: 10, body: { kind: "task" } }],
    thread: { moved: { n: 2, save: "c1" }, turn: { from: 10 } },
  });
});

test("a thread goes only when it rests, and its name stays", async () => {
  const { say, send, write, take, state } = await makeThread();
  const gone = { kind: "delete", saves: ["f1"] } as const;
  send("t1");
  expect(say(gone)).toEqual({ kind: "no", why: '"a" has tasks. Stop it first.' });
  take();
  expect(say(gone)).toEqual({ kind: "no", why: '"a" works now. Stop it first.' });
  write(give("all"));
  write({ kind: "end", text: "Later." });
  say({ kind: "stopped", lease: 1 });
  expect(say(gone)).toEqual({ kind: "no", why: 'Other threads still work for "a".' });
  for (const child of ["a.1", "a.2"]) say(ended(child));
  say({ kind: "stop" });

  // What waits in a stopped thread goes too.
  expect(say(gone)).toMatchObject({ kind: "step", lines: [], tell: true, wipe: true });
  expect(state()).toMatchObject({ title: "", waiting: [], gone: { saves: ["f1"] } });
  expect(say(gone)).toEqual({ kind: "same" });
  for (const input of [{ kind: "look" }, { kind: "go" }] as const) {
    expect(say(input)).toEqual({
      kind: "no",
      why: '"a" is deleted. Give a new thread another name.',
    });
  }
});

test("a thread stays while the one that gave it work waits for the result", async () => {
  const { say, send, take, write } = await makeThread();
  const order = { thread: "p", task: "p e1", depth: 1 };

  say({
    kind: "send",
    task: { id: "p e1", by: "p", text: "x", how: "next", at: 1 },
    had: false,
    project: "home",
    agent: "script",
    order,
  });
  take();
  write({ kind: "end", text: "Done." });
  say({ kind: "stopped", lease: 1 });
  const gone = { kind: "delete", saves: [] } as const;
  expect(say(gone)).toEqual({ kind: "no", why: '"p" still waits for the result of "a".' });
  say({ kind: "told", task: "p e1" });
  expect(say(gone)).toMatchObject({ kind: "step" });
  expect(send("t2").kind).toBe("no");
});

const give = (back: "all" | "each" | "no"): Word => {
  const tasks = ["x", "y"].map((text) => ({
    text,
    role: "agent",
    delivery: "queued" as const,
    kinds: ["new" as const],
  }));
  return { kind: "want", call: { name: "delegate", input: "2 tasks", share: { tasks, back } } };
};

const ended = (child: string, task = "a e2") =>
  ({ kind: "back", child, task, end: { how: "done", text: `From ${child}.` } }) as const;

test("a word between threads can come twice, and counts once", async () => {
  const { say, send, take, write, state, waiting } = await makeThread();
  send("t1");
  take();
  write(give("all"));
  expect(say({ kind: "made", child: "a.1", task: "a e2" }).kind).toBe("step");
  expect(say({ kind: "made", child: "a.1", task: "a e2" })).toEqual({ kind: "same" });
  write({ kind: "end", text: "Started." });

  expect(say(ended("a.2")).kind).toBe("step");
  expect(say(ended("a.2"))).toEqual({ kind: "same" });
  expect(waiting()).toEqual([]);
  expect(state()?.groups).toHaveLength(1);
  say(ended("a.1"));
  expect(say(ended("a.1"))).toEqual({ kind: "same" });
  expect(waiting()).toEqual([expect.stringMatching(/^t1 e/)]);
  // Nobody started this thread.
  expect(say({ kind: "recall", task: "b e3" })).toEqual({ kind: "same" });
  expect(say({ kind: "told", task: "b e3" })).toEqual({ kind: "same" });
});

test("results come one by one, or not at all", async () => {
  const each = await makeThread();
  each.send("t1");
  each.take();
  each.write(give("each"));
  each.say(ended("a.2"));
  each.say(ended("a.1"));
  expect(each.waiting()).toEqual(["t1 e2 a.2", "t1 e2 a.1"]);

  const none = await makeThread();
  none.send("t1");
  none.take();
  none.write(give("no"));
  none.say(ended("a.2"));
  none.say(ended("a.1"));
  expect(none.waiting()).toEqual([]);
  expect(none.state()?.groups).toBeUndefined();
});

test("with no save of its files, it starts no threads", async () => {
  const { send, take, write } = await makeThread();
  send("t1");
  take();
  write({ kind: "unsaved", why: "The disk is full." });
  expect(write(give("all"))).toMatchObject({
    lines: [{ body: { end: "refused", text: expect.stringContaining("could not be saved") } }],
  });
});

test("a task with a check ends only after its check passed", async () => {
  const { send, take, write } = await makeThread();
  const ran = { kind: "checked", run: "bun test", text: "" } as const;
  send("t1", { check: { run: "bun test" } });
  take();

  // Before the work it must fail.
  expect(write({ ...ran, passed: false }).kind).toBe("step");
  expect(write({ kind: "end", text: "done" })).toEqual({
    kind: "no",
    why: "Its check did not pass.",
  });
});

test("with checkBefore any, a check that passes already starts the work, and proves nothing", async () => {
  const { send, take, write, state } = await makeThread({
    role: makeRights({ checkBefore: "any" }),
  });
  send("t1", { check: { run: "test -e a" } });
  take();

  const checked = { kind: "checked", run: "test -e a", passed: true, text: "" } as const;
  expect(write(checked)).toMatchObject({ lines: [{ body: { when: "before", passed: true } }] });
  expect(write({ kind: "end", text: "done" })).toEqual({
    kind: "no",
    why: "Its check did not pass.",
  });
  expect(state()?.turn?.check).toBe("failed");
});

const MINUTE = 60_000;

/** A task of the thread "q", which may be at work for ten minutes. */
const makeTimed = async (old = false) => {
  const thread = await makeThread({
    order: { thread: "q", task: "t1", depth: 1, timeout: "10m", old },
  });
  return {
    ...thread,
    order: () => thread.state()?.orders?.[0],
    look: () => thread.say({ kind: "look" }),
  };
};

test("only the time at work counts, and not the wait for a person", async () => {
  const { say, send, take, write, answer, wait, look, order, state } = await makeTimed();
  send("t1");
  wait(20 * MINUTE);
  take();
  wait(2 * MINUTE);
  write({ kind: "ask", ask: "Which one?", choices: [] });
  expect(order()).toMatchObject({ spent: 2 * MINUTE, since: undefined });

  wait(60 * MINUTE);
  answer("the red one");
  take();
  wait(2 * MINUTE);
  say({ kind: "beat", lease: state()?.lease.n ?? 0 });
  expect(look()).toEqual({ kind: "same" });
  expect(order()?.end).toBeUndefined();
});

test("when the time is over, the agent stops, its files are saved, and its giver gets what is there", async () => {
  const { say, send, take, write, wait, look, order, state } = await makeTimed();
  send("t1");
  take();
  write({ kind: "text", text: "Half of it is done." });
  for (let i = 0; i < 5; i += 1) {
    wait(2 * MINUTE);
    say({ kind: "beat", lease: 1 });
  }
  expect(look()).toMatchObject({ kind: "step", lines: [] });
  // Its host still works on the stop.
  expect(look()).toEqual({ kind: "same" });
  expect(write({ kind: "text", text: "more" })).toMatchObject({ kind: "no" });
  expect(take("other")).toMatchObject({ kind: "no" });

  const saved = { commit: "c1", left: [] };
  expect(say({ kind: "stopped", lease: 1, saved })).toMatchObject({
    lines: [
      { body: { kind: "saved" } },
      { body: { kind: "close", task: "t1", end: "timeout", text: expect.stringContaining("10m") } },
    ],
  });
  expect(order()?.end).toMatchObject({
    how: "timeout",
    text: "Its time is over: 10m of work.\n\nHalf of it is done.",
    save: "c1",
  });
  expect(state()).toMatchObject({ turn: undefined, paused: false });
});

test("a host that is gone does not keep work whose time is over", async () => {
  const { say, send, take, wait, look, order } = await makeTimed();
  send("t1");
  take();
  for (let i = 0; i < 5; i += 1) {
    wait(2 * MINUTE);
    say({ kind: "beat", lease: 1 });
  }

  look();
  wait(LEASE);
  expect(look()).toMatchObject({ lines: [{ body: { kind: "close", end: "timeout" } }] });
  expect(order()?.end).toMatchObject({ how: "timeout", text: "Its time is over: 10m of work." });
});

test("a result of a check counts only for a task that has one", async () => {
  const { send, take, write } = await makeThread();
  send("t1");
  take();

  expect(write({ kind: "checked", run: "bun test", text: "", passed: true })).toEqual({
    kind: "no",
    why: "This task has no check now.",
  });
});

test("a fault that another try cannot change asks at once", async () => {
  const { send, take, write, state } = await makeThread();
  send("t1");
  take();
  write({ kind: "fault", why: "It ended with 1: false", asks: true });
  expect(state()?.question).toMatchObject({
    about: "tries",
    ask: "It ended with 1: false",
    choices: ["try again", "skip"],
  });
});
