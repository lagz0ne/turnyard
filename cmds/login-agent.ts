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

import { envShape, SOURCE } from "./env";

// `turnyard login <account> --agent claude|codex`: a proxy that is here already pays for the calls of
// this agent from now on. It keeps its key, so nobody has to give it again.

await run(async ({ env, args, stdout, stderr, exit, signal }) => {
  const options = { agent: { type: "string" } } as const;
  const { values, positionals } = parseArgs({ args: [...args], options, allowPositionals: true });
  const [, name = ""] = positionals;
  const { agent = "" } = values;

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
  const scope = createScope({ signal, capsules: [closer, parts, program, plans, signIns] });

  const { kind } = await scope.run(signIns.change, { input: { name, agent }, signal });
  const said = {
    saved: `"${name}" pays for the calls of ${agent} now.\n`,
    "bad agent": "An account pays for the calls of claude or codex.\n",
    "no proxy": `"${name}" is no proxy on this machine. Only a proxy can pay for both.\n`,
  }[kind];
  (kind === "saved" ? stdout : stderr).write(said);
  exit(kind === "saved" ? 0 : 2);
  return scope;
});
