import { afterEach, expect, test } from "vite-plus/test";

import { begin, closeAll, closers, makeLoop, makeOdd, makeRepo, type Options, slow } from "./coder";
import { makeCodexModel } from "./codex-model";
import { ALONE, LONG } from "./rights";

// A session that gets full, with each real program: it hears so in its turn, hands its task on, and a
// fresh session reads the note.

afterEach(closeAll);

const codex = async (options: Options) => {
  const model = makeCodexModel();
  closers.push(model.close);
  const all = await begin({ claude: model.url, agent: "codex", token: "sk-proj-no", ...options });
  return { ...all, model };
};

const claude = async (options: Options) => begin({ repo: await makeRepo(), ...options });

const loop = async (options: Options) =>
  begin({ agent: "loop", loop: await makeLoop(), token: "sk-ant-api03-no", ...options });

test.each([
  ["Claude Code", claude],
  ["Codex", codex],
  ["Our own agent", loop],
])("%s hands its task on, and a fresh session does the rest", slow, async (_, start) => {
  const { house, model } = await start({ preset: LONG });

  const { code, out } = await house.line([
    "send",
    "a",
    "script: run touch one; fill touch two; run touch three; handoff run ls, say All is there; say Later",
    "--wait",
  ]);

  expect(out).toContain("done. All is there");
  expect(code).toBe(0);
  const asked = model.asked.map((one) => JSON.stringify(one));
  const isTold = (one: string) => one.includes("Your session is nearly full.");
  const first = asked.findIndex(isTold);
  expect(first).toBeGreaterThan(0);

  const fresh = asked.findIndex((one) => one.includes("The next step, as you wrote it down"));
  expect(fresh).toBeGreaterThan(first);
  expect(asked[fresh]).toContain("touch two (1×, last: ok)");
  expect(asked[fresh]).toContain(String.raw`The files that changed:\n- one\n- three\n- two\n`);
  expect(asked[fresh]).not.toContain("Your session is nearly full.");
  expect(out.split("Bash touch two")).toHaveLength(2);
});

test("an agent that you bring gets the number in its settings", slow, async () => {
  const guests = { odd: await makeOdd("skills", { env: { MY_SKILLS: "{maxContext}" } }) };
  const own = ALONE.replace("agent: script", "agent: odd").replace(
    "maxContext: none",
    "maxContext: 70000",
  );
  const { house } = await begin({ preset: own, guests, agent: "odd", token: "sk-ant-api03-no" });

  expect((await house.line(["send", "a", "Hello", "--wait"])).out).toContain("Skills: 70000.");
});
