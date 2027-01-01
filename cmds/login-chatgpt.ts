import { join } from "node:path";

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

// `turnyard login <account> --chatgpt`: the official Codex signs in to your ChatGPT plan. You open an
// address on any device, and give the code that it shows here.

const notes = {
  saved: "",
  "bad name":
    "Give the account a name of letters and numbers: turnyard login <account> --chatgpt\n",
  "not in": "You are not signed in. Try it again.\n",
};

await run(async ({ env, args, stdout, stderr, exit, signal }) => {
  const { TURNYARD_HOME: home, TURNYARD_SEAL: given } = envShape.parse(env);
  const closer = seal({
    secret: await createScope({ signal }).run(ownSeal, { input: { home, given } }),
  });
  const name = args.slice(1).find((one) => !one.startsWith("-")) ?? "";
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

  const { kind } = await scope.run(signIns.enter, { input: { name }, signal });
  if (kind === "saved") stdout.write(`"${name}" is signed in on this machine.\n`);
  stderr.write(notes[kind]);
  exit(kind === "saved" ? 0 : 2);
  return scope;
});
