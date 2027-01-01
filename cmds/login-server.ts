import { join } from "node:path";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";

import { keys } from "@/mediator/keys";
import { seal } from "@/seal";
import { ownSeal } from "@/seal/own";
import { paste } from "@/surfaces/paste";

import { envShape } from "./env";

// `turnyard login <server> --server`: takes the key for an MCP server that `turnyard.json` names.

const notes = {
  saved: "",
  "bad name": "This is no name of a server.\n",
  "bad key": "This is no key.\n",
};

await run(async ({ env, args, stdout, stderr, exit, signal }) => {
  const { TURNYARD_HOME: home, TURNYARD_SEAL: given } = envShape.parse(env);
  const closer = seal({
    secret: await createScope({ signal }).run(ownSeal, { input: { home, given } }),
  });
  const name = args.slice(1).find((one) => !one.startsWith("-")) ?? "";
  const sealed = keys({ dir: join(home, "servers"), close: closer.close, open: closer.open });
  const scope = createScope({ signal, capsules: [closer, sealed, paste] });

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
