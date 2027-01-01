import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";

import { accounts } from "@/host/accounts";

import { envShape } from "./env";

// `turnyard login <account>`: takes an API key or the token of a plan, and keeps it here.

await run(async ({ env, args, stdout, stderr, exit, signal }) => {
  const [, name = ""] = args;
  const mine = accounts({ dir: join(envShape.parse(env).TURNYARD_HOME, "accounts") });
  const scope = createScope({ signal, capsules: [mine] });

  let token: string;
  if (process.stdin.isTTY) {
    stdout.write("Paste an API key, or the token of `claude setup-token`. You will not see it.\n");
    // The screen does not get what you type.
    const output = new Writable({ write: (_, __, done) => done() });
    const line = createInterface({ input: process.stdin, output, terminal: true });
    token = await line.question("", { signal });
    line.close();
  } else token = await text(process.stdin);

  const saved = await scope.run(mine.save, { input: { name, token }, signal });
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
      stderr.write("This is no API key, and no token of `claude setup-token`.\n");
      exit(2);
      break;
  }
  return scope;
});
