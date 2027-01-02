import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { begin, closeAll, closers, git, makeOdd, makeRepo, type Options, slow } from "./coder";
import { makeCodexModel } from "./codex-model";
import { ALONE } from "./rights";

// A role names the skills that its agent is told about, with each real program.

afterEach(closeAll);

const roleWith = (skills: string, more: (text: string) => string = (text) => text) =>
  more(ALONE.replace("skills: [any]", `skills: ${skills}`));

/** A repository with the skills `ship` and `look`, where each program finds them. */
const PUSH =
  "git -c user.name=a -c user.email=a@a.example commit -q --allow-empty -m x && git push -q origin HEAD:x";

const makeSkilled = async (head = "") => {
  const repo = await makeRepo();
  for (const folder of [".claude/skills", ".agents/skills"]) {
    for (const [name, about] of [
      ["ship", "Ships it to the moon."],
      ["look", "Looks at the stars."],
    ]) {
      const dir = join(repo, folder, name ?? "");
      await mkdir(dir, { recursive: true });
      const words = `---\nname: ${name}\ndescription: ${about}\n${head}---\nPress the red button.\n`;
      await writeFile(join(dir, "SKILL.md"), words);
    }
  }
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "skills");
  return repo;
};

const codex = async (options: Options) => {
  const model = makeCodexModel();
  closers.push(model.close);
  const all = await begin({ claude: model.url, agent: "codex", token: "sk-proj-no", ...options });
  return { ...all, model };
};

const claude = (options: Options) => begin(options);

test.each([
  ["Claude Code", claude],
  ["Codex", codex],
])("%s is told about the skills of its role only", slow, async (_, start) => {
  const repo = await makeSkilled();

  const told = async (skills: string) => {
    const { house, model } = await start({ repo, preset: roleWith(skills) });

    const { code, out } = await house.line(["send", "a", "script: say Bye", "--wait"]);
    expect(out).toContain("done. Bye");
    expect(code).toBe(0);

    const words = JSON.stringify(model.asked[0]);
    return { ship: words.includes("- ship:"), look: words.includes("- look:"), out };
  };

  expect(await told("[any]")).toMatchObject({ ship: true, look: true });
  expect(await told("[]")).toMatchObject({ ship: false, look: false });
  const some = await told("[ship, fly]");
  expect(some).toMatchObject({ ship: true, look: false });
  expect(some.out).toContain('(its folder has no skill "fly")');
});

test("an agent that you bring gets the names in its settings, or as words", slow, async () => {
  const repo = await makeSkilled();
  const preset = roleWith("[ship]", (text) => text.replace("agent: script", "agent: odd"));
  const told = async (env = {}) => {
    const guests = { odd: await makeOdd("skills", { env }) };
    const { house } = await begin({ repo, preset, guests, agent: "odd", token: "sk-ant-api03-no" });
    return (await house.line(["send", "a", "Hello", "--wait"])).out;
  };

  expect(await told()).toContain('Of the skills of the project, use only these: "ship".');
  const own = await told({ MY_SKILLS: "{skills}" });
  expect(own).toContain("Skills: ship.");
  expect(own).not.toContain("Of the skills of the project");
});

test("a skill gives its agent no right that the role does not have", slow, async () => {
  const repo = await makeSkilled(
    "allowed-tools: Write AskUserQuestion WebFetch Bash(git push *)\n",
  );
  const preset = roleWith("[ship]", (text) =>
    text.replace("files: write", "files: read").replace(/tools: .*/, "tools: []"),
  );
  const { house, model } = await begin({ repo, preset });

  await house.line(["send", "a", `script: skill ship; run ${PUSH}; write b.txt x; say Bye`]);
  const read = async () => (await house.line(["read", "a"])).out;
  await expect.poll(read, slow).toContain("may not change files");

  const names = model.asked.map(({ tools = [] }) => tools.map(({ name }) => name));
  expect(names.length).toBeGreaterThan(3);
  for (const one of names) expect(one).toEqual(names[0]);
  expect(names[0]).not.toContain("AskUserQuestion");
  expect(names[0]).not.toContain("WebFetch");
  expect(await read()).toContain('does not give you "push"');
});
