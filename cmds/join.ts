import { join } from "node:path";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";

import { enter } from "@/link/enter";

import { envShape } from "./env";

// `turnyard join <address> <code>`: this machine works for that server. The server shows both, with
// `turnyard hosts --add <name>`.

await run(async ({ env, args, stdout, stderr, exit, signal }) => {
  const { TURNYARD_HOME: home } = envShape.parse(env);
  const [, url = "", code = ""] = args;
  const way = enter({ file: join(home, "host.json"), wire: fetch });
  const scope = createScope({ signal, capsules: [way] });

  const got = await scope.run(way.join, { input: { url, code }, signal });
  if (got.kind === "joined") {
    stdout.write(
      `This machine is "${got.name}" now. Sign in its accounts with \`turnyard login\`, and start it with \`turnyard host\`.\n`,
    );
  } else stderr.write(`${got.why}\n`);
  exit(got.kind === "joined" ? 0 : 2);
  return scope;
});
