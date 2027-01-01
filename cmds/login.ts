import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import packages from "root/bun.lock" with { type: "text" };

import { codexPlan } from "@/agents/codex/plan";
import { codexProgram } from "@/agents/codex/program";
import { npm } from "@/agents/npm";
import { accounts } from "@/host/accounts";

import { envShape, SOURCE } from "./env";

// `turnyard login <account>`: takes an API key or the token of a plan, and keeps it here. With
// `--proxy <address> [--as <name>] [--agent codex]` it takes the key of your proxy, which has the real sign-in.

await run(async ({ env, args, stdout, stderr, exit, signal }) => {
  const options = {
    proxy: { type: "string" },
    as: { type: "string" },
    agent: { type: "string" },
  } as const;
  const { values, positionals } = parseArgs({ args: [...args], options, allowPositionals: true });

  const [, name = ""] = positionals;
  const { proxy: url, as, agent } = values;
  const proxy = url === undefined ? undefined : { url, as, agent };
  const { TURNYARD_HOME: home } = envShape.parse(env);
  const parts = npm({ lock: packages, wire: fetch });
  const from = { parts: parts.find, get: parts.get, there: parts.isThere };
  const program = codexProgram({ dir: join(home, "codex"), source: SOURCE, ...from });
  const plans = codexPlan({ program: program.load, env });
  const signIns = accounts({
    dir: join(home, "accounts"),
    enter: plans.enter,
    pass: plans.pass,
  });
  const scope = createScope({ signal, capsules: [parts, program, plans, signIns] });

  let token: string;
  if (process.stdin.isTTY) {
    const what = proxy
      ? "the key of your proxy"
      : "an API key of Anthropic or OpenAI, or the token of `claude setup-token`";
    stdout.write(`Paste ${what}. You will not see it.\n`);

    // The screen does not get what you type.
    const output = new Writable({ write: (_, __, done) => done() });
    const line = createInterface({ input: process.stdin, output, terminal: true });
    token = await line.question("", { signal });
    line.close();
  } else token = await text(process.stdin);

  const saved = await scope.run(signIns.save, { input: { name, token, proxy }, signal });
  switch (saved.kind) {
    case "saved":
      stdout.write(`"${name}" is signed in on this machine.\n`);
      exit(0);
      break;
    case "bad name":
      stderr.write("Give the account a name of letters and numbers: turnyard login <account>\n");
      exit(2);
      break;
    case "bad token":
      stderr.write(
        proxy
          ? "This is no address of a proxy, no name, no agent or no key of it.\n"
          : "This is no API key, and no token of `claude setup-token`.\n",
      );
      exit(2);
      break;
  }
  return scope;
});
