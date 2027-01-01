import { join } from "node:path";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";

import { copy } from "@/stores/copy";
import { lock } from "@/stores/lock";
import { papers } from "@/stores/papers";
import { postgres } from "@/stores/postgres";
import { sqlite } from "@/stores/sqlite";

import { envShape } from "./env";

// `turnyard copy`: brings the threads of this folder into Postgres, before the first start with it.

await run(async ({ env, stdout, stderr, exit, signal }) => {
  const { TURNYARD_HOME: home, TURNYARD_POSTGRES: url } = envShape.parse(env);
  if (url === undefined) {
    stderr.write("Say where: TURNYARD_POSTGRES=postgres://… turnyard copy\n");
    exit(2);
    return createScope({ signal });
  }

  const from = sqlite({ file: join(home, "turnyard.db") });
  const own = papers({ dir: home });
  const to = postgres({ url });
  const all = copy({ everything: from.everything, book: own.book, fill: to.fill });
  // The lock: a server that runs would write more after the copy.
  const scope = createScope({
    signal,
    capsules: [lock({ file: join(home, "lock.db") }), from, own, to, all],
  });
  await scope.ready;
  await scope.run(to.prepare);

  if (await scope.run(all.all, { signal })) {
    stdout.write("All is in Postgres now. The folder is as it was.\n");
    exit(0);
  } else {
    stderr.write("There are threads in this Postgres already. Nothing changed.\n");
    exit(1);
  }
  return scope;
});
