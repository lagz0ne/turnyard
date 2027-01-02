import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { begin, closeAll, git, makeRepo, slow } from "./coder";

// What the model gets, and what it costs: skills, the cache, a long context, a lost session.

afterEach(closeAll);

const allOf = (one: unknown) => JSON.stringify(one);

test("it has the skills of its project, and no others", slow, async () => {
  const repo = await makeRepo();
  await mkdir(join(repo, ".claude/skills/ship"), { recursive: true });
  const words = "---\nname: ship\ndescription: Ships it to the moon.\n---\nPress the red button.\n";
  await writeFile(join(repo, ".claude/skills/ship/SKILL.md"), words);
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "skill");
  const { model, send } = await begin({ repo });

  const { code, out } = await send("a", "skill ship; say Bye");

  expect(code).toBe(0);
  expect(out).toContain("Skill ");
  const [first] = model.asked;
  expect(allOf(first?.messages)).toContain("- ship: Ships it to the moon.");
  expect(allOf(first?.messages)).not.toContain("- simplify:");
  expect(model.heard()).toContain("Press the red button.");
});

test("the text of its role is in the system prompt of each session", slow, async () => {
  const { model, house, send } = await begin({ follows: "project-chat" });
  const heard = () => allOf(model.asked.at(-1)?.system);

  expect(await house.line(["send", "a", "script: say One", "--wait"])).toMatchObject({ code: 0 });
  expect(heard()).toContain("You are the project chat.");
  await rm(join(house.home, "agents/a/.claude/projects"), { recursive: true });
  expect(await send("a", "say Two")).toMatchObject({ code: 0 });
  expect(model.heard()).toContain("your session is lost");
  expect(heard()).toContain("You are the project chat.");

  // A branch has the same role, and a thread with another role knows nothing of it.
  const made = await house.line(["branch", "a", "b", "script: say Three", "--wait"]);
  expect(made.code).toBe(0);
  expect(heard()).toContain("You are the project chat.");
  await house.line(["send", "c", "say Four", "--role", "worker", "--wait"]);
  expect(heard()).not.toContain("You are the project chat.");
});

test("a run shows its tokens, with those of its helpers", slow, async () => {
  const { send } = await begin();

  const one = await send("a", "say Bye");
  expect(one.out).toContain("(tokens: 210 new, 3000 from the cache, 40 written, context 3210)");

  // The helper makes two calls, and so does the agent.
  const more = await send("b", "helper Look | run ls, say Found; say Bye");
  expect(more.out).toContain("(tokens: 840 new, 12000 from the cache, 160 written, context 3210)");
});

test("the cache waits one hour for an answer, also with an API key", slow, async () => {
  const { model, send } = await begin({ token: "sk-ant-api03-false" });
  await send("a", "say Bye");

  const marks = allOf(model.asked.at(-1)?.messages).match(/"cache_control":\{[^}]*\}/g);
  expect(marks).toEqual(['"cache_control":{"type":"ephemeral","ttl":"1h"}']);
});

test("the thread says when a summary takes the place of old words", slow, async () => {
  const { house, send } = await begin();
  await send("a", "say Bye");

  const { code, out } = await house.line(["send", "a", "/compact", "--wait"]);

  expect(code).toBe(0);
  expect(out).toContain("(its context got too long: it goes on with a summary)");
  expect(await send("a", "say Again")).toMatchObject({ code: 0 });
});

test("when its session is lost, the agent gets the text of the thread", slow, async () => {
  const { model, house, send, answer } = await begin();
  const first = await send("a", "run touch one; ask Which? | red | blue; say The sky is red");
  expect(first.out).toMatch(/\(starts, with our words [0-9a-f]{8}\)/);
  await rm(join(house.home, "agents/a/.claude/projects"), { recursive: true });

  // It is lost while a question waits. The agent asks again, and the thread has the answer.
  expect(await answer("a", "blue")).toMatchObject({ code: 0 });
  expect(model.heard()).toContain("You ran Bash: touch one");
  expect(model.heard()).toContain("You asked: Which?\n\nPerson: blue");

  // And again between two tasks.
  await rm(join(house.home, "agents/a/.claude/projects"), { recursive: true });
  expect(await send("a", "say Bye")).toMatchObject({ code: 0 });
  expect(model.heard()).toContain("your session is lost");
  expect(model.heard()).toContain("You: The sky is red");

  // With its session, it needs none of this.
  const { out } = await send("a", "say Once more");
  expect(out).toContain("(starts)");
  expect(model.heard().split("your session is lost")).toHaveLength(2);
});

test("a session that broke before its first message starts again", slow, async () => {
  const { model, house, send } = await begin();
  await send("a", "say One");
  // The program makes the file first, and writes the messages a moment later.
  const all = join(house.home, "agents/a/.claude/projects");
  const names = await readdir(all, { recursive: true });
  const file = join(all, names.find((name) => name.endsWith(".jsonl")) ?? "");
  const text = await readFile(file, "utf8");
  await writeFile(file, text.slice(0, text.indexOf('{"parentUuid"')));

  const { code, out } = await send("a", "say Two");

  expect(code).toBe(0);
  expect(out).toContain("- done. Two");
  expect(out).not.toContain("(try");
  expect(model.heard()).toContain("You: One");
});

test("a branch gets the text of its origin when that session is lost", slow, async () => {
  const { model, house, send } = await begin();
  await send("a", "say One");
  await send("a", "say Two");
  const { out } = await house.line(["read", "a"]);
  expect(out).toContain("- done. Two");
  await rm(join(house.home, "agents/a/.claude/projects"), { recursive: true });

  const made = await house.line(["branch", "a", "b", "script: say Three", "--wait"]);

  expect(made.out).toContain("- done. Three");
  expect(model.heard()).toContain("You: Two");
});
