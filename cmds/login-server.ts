import { join } from "node:path";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";

import { keys } from "@/mediator/keys";
import { paste } from "@/surfaces/paste";

import { envShape } from "./env";

// `turnyard login <server> --server`: takes the key for an MCP server that `turnyard.json` names.

const notes = {
  saved: "",
  "bad name": "This is no name of a server.\n",
  "bad key": "This is no key.\n",
};

await run(async ({ env, args, stdout, stderr, exit, signal }) => {
  const { TURNYARD_HOME: home } = envShape.parse(env);
  const name = args.slice(1).find((one) => !one.startsWith("-")) ?? "";
  const sealed = keys({ dir: join(home, "servers") });
  const scope = createScope({ signal, capsules: [sealed, paste] });

  const what = `the key that ${name} gave you`;
  const keyboard = process.stdin.isTTY;
  const asked = { what, from: process.stdin, to: stdout, keyboard };
  const key = await scope.run(paste.take, { input: asked, signal });
  const { kind } = await scope.run(sealed.save, { input: { name, key }, signal });
  const good = kind === "saved";
  if (good) stdout.write(`Your agents can use ${name} with it, as turnyard.json allows.\n`);
  stderr.write(notes[kind]);
  exit(good ? 0 : 2);
  return scope;
});
