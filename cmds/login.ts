import { join } from "node:path";
import { parseArgs } from "node:util";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import packages from "root/bun.lock" with { type: "text" };

import { codexPlan } from "@/agents/codex/plan";
import { codexProgram } from "@/agents/codex/program";
import { npm } from "@/agents/npm";
import { accounts } from "@/host/accounts";
import { seal } from "@/seal";
import { ownSeal } from "@/seal/own";
import { paste } from "@/surfaces/paste";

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
  const { TURNYARD_HOME: home, TURNYARD_SEAL: given } = envShape.parse(env);
  const closer = seal({
    secret: await createScope({ signal }).run(ownSeal, { input: { home, given } }),
  });
  const parts = npm({ lock: packages, wire: fetch });
  const from = { parts: parts.find, get: parts.get, there: parts.isThere };
  const program = codexProgram({ dir: join(home, "codex"), source: SOURCE, ...from });
  const plans = codexPlan({ program: program.load, env });
  const signIns = accounts({
    dir: join(home, "accounts"),
    close: closer.close,
    open: closer.open,
    enter: plans.enter,
    pass: plans.pass,
  });
  const scope = createScope({ signal, capsules: [closer, parts, program, plans, signIns, paste] });

  const what = proxy
    ? "the key of your proxy"
    : "an API key of Anthropic or OpenAI, or the token of `claude setup-token`";
  const keyboard = process.stdin.isTTY;
  const asked = { what, from: process.stdin, to: stdout, keyboard };
  const token = await scope.run(paste.take, { input: asked, signal });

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
