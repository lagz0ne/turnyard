import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, expect, test } from "vite-plus/test";

import { begin, closeAll, git, makeRepo, slow } from "./coder";

// A real `git push` in a container: it comes to our gate, and goes out once, after you said yes.

afterEach(closeAll);

const makeOrigin = async () => {
  const repo = await makeRepo();
  const origin = `${repo}.git`;
  git(repo, "branch", "-M", "main");
  git(repo, "clone", "--quiet", "--bare", repo, origin);
  return {
    origin,
    log: (branch: string) => git(origin, "log", "--format=%s", branch).trim().split("\n"),
    /** Someone else pushes. */
    other: async (name: string) => {
      await writeFile(join(repo, name), name);
      git(repo, "add", "-A");
      git(repo, "commit", "--quiet", "-m", name);
      git(repo, "push", "--quiet", origin, "HEAD:main");
    },
  };
};

const commit = (name: string) =>
  `run echo ${name} > ${name} && git add -A && git -c user.name=a -c user.email=a@a commit -qm ${name}`;

test("a push waits for your yes, holds no program, and goes out once", slow, async () => {
  const { origin, log } = await makeOrigin();
  const { model, send, answer } = await begin({ repo: origin, rule: "ask" });

  const asked = await send("a", `${commit("two")}; run git push 2>&1; run git push 2>&1; say Bye`);
  expect(asked.code).toBe(10);
  expect(asked.out).toContain('? May it "git push main"? 1 commit: two');
  expect(log("main")).toEqual(["one"]);

  const { code, out } = await answer("a", "yes");
  expect(code).toBe(0);
  expect(out).toMatch(/done\. "main" is at [0-9a-f]{8} in the repository\./);
  expect(log("main")).toEqual(["two", "one"]);
  // The new program knows it, and the second push has nothing to do.
  expect(model.heard()).toContain('About your "git push main": It is done.');
  expect(out).toContain("Everything up-to-date");
});

test("with no, nothing goes out, and the agent knows it", slow, async () => {
  const { origin, log } = await makeOrigin();
  const { model, send, answer } = await begin({ repo: origin, rule: "ask" });
  await send("a", `${commit("two")}; run git push 2>&1; say Bye`);

  const { code, out } = await answer("a", "no");
  expect(code).toBe(0);
  expect(out).toContain("refused.");
  expect(model.heard()).toContain('About your "git push main": The person said no.');
  expect(log("main")).toEqual(["one"]);
});

test("with a yes for the project, the agent hears what came of each branch", slow, async () => {
  const { origin, log } = await makeOrigin();
  const { send } = await begin({ repo: origin, rule: "yes" });

  const { out } = await send(
    "a",
    `${commit("two")}; run git push origin HEAD:main HEAD:try 2>&1; run git tag v1 && git push origin v1 2>&1; run git push origin :try 2>&1; say Bye`,
  );
  expect(out).toContain("HEAD -> try");
  expect(log("main")).toEqual(["two", "one"]);
  expect(log("try")).toEqual(["two", "one"]);
  expect(out).toContain("Only a branch can go out from here.");
  expect(out).toContain("deletion prohibited");
  expect(git(origin, "tag")).toBe("");
});

test(
  "work of someone else comes in with a fetch, and a push cannot write over it",
  slow,
  async () => {
    const { origin, log, other } = await makeOrigin();
    const { send } = await begin({ repo: origin, rule: "yes" });
    await send("a", `${commit("two")}; say Bye`);
    await other("three");

    const { out } = await send(
      "a",
      "run git push 2>&1; run git push --force 2>&1; run git -c user.name=a -c user.email=a@a pull --quiet --rebase 2>&1 && git push 2>&1; say Bye",
    );
    expect(out).toContain("! [rejected]        main -> main (non-fast-forward)");
    expect(out).toContain("! [remote rejected] main -> main (non-fast-forward)");
    expect(log("main")).toEqual(["two", "three", "one"]);
  },
);

test("when the repository refuses or is away, the agent hears it", slow, async () => {
  const { origin, log } = await makeOrigin();
  const hook = join(origin, "hooks", "pre-receive");
  await writeFile(hook, "#!/bin/sh\necho This branch is closed. >&2\nexit 1\n", { mode: 0o755 });
  const { send } = await begin({ repo: origin, rule: "yes" });

  const closed = await send("a", `${commit("two")}; run git push 2>&1; say Bye`);
  expect(closed.out).toContain("This branch is closed.");
  expect(closed.out).toContain("failed.");
  expect(log("main")).toEqual(["one"]);

  await rename(origin, `${origin}.away`);
  const { code, out } = await send("a", "run git push 2>&1; say Bye");
  expect(code).toBe(0);
  expect(out).toMatch(/returned error: 502|does not appear to be a git repository/);
});

test("a folder with no repository has no remote", slow, async () => {
  const { send } = await begin({ rule: "yes" });
  const { out } = await send(
    "a",
    'run curl -s -H "Authorization: Bearer $CLAUDE_CODE_OAUTH_TOKEN" "$ANTHROPIC_BASE_URL/git/info/refs?service=git-receive-pack"; run git push 2>&1; say Bye',
  );
  expect(out).toContain("No configured push destination");
});

test("a check sees what the task pushed", slow, async () => {
  const { origin, log } = await makeOrigin();
  const { send } = await begin({ repo: origin, rule: "yes" });

  const check = "git fetch --quiet origin && git log --format=%s origin/main | grep -qx two";
  const { code, out } = await send(
    "a",
    `${commit("two")}; run git push 2>&1; say Bye`,
    "--check",
    check,
  );

  expect(log("main")).toEqual(["two", "one"]);
  expect(out).not.toContain("still fails");
  expect(code).toBe(0);
});

test(
  "a plain command sees the repository of now, and says so when it does not answer",
  slow,
  async () => {
    const { origin, other } = await makeOrigin();
    const { house } = await begin({ repo: origin, rule: "yes" });
    const words = "git fetch --quiet origin && git log -1 --format=%s origin/main";
    const run = (...more: string[]) =>
      house.line(["send", "a", words, "--agent", "command", "--wait", ...more]);
    expect((await run()).out).toContain("```\none\n```");

    await other("two");
    expect((await run()).out).toContain("```\ntwo\n```");

    await rename(origin, `${origin}.away`);
    const { out } = await run();
    expect(out).toContain("(The repository did not answer, so origin can be too old.)\ntwo");
  },
);
