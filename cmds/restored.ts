import { join } from "node:path";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";

import { restore } from "@/restore";
import { acts } from "@/restore/acts";
import { lock } from "@/stores/lock";
import { openStores } from "@/stores/open";

import { envShape } from "./env";

// `turnyard restored`: you put a backup back, and no server runs. This makes the rest fit to it.

await run(async ({ env, stdout, exit, signal }) => {
  const given = envShape.parse(env);
  const home = given.TURNYARD_HOME;
  const locked = createScope({ signal, capsules: [lock({ file: join(home, "lock.db") })] });
  await locked.ready;

  const { store, book, notes, stores } = await createScope({ signal }).run(openStores, {
    input: {
      home,
      postgres: given.TURNYARD_POSTGRES,
      nats: given.TURNYARD_NATS,
      files: given.TURNYARD_FILES,
      seal: given.TURNYARD_SEAL,
      s3: {
        endpoint: given.S3_ENDPOINT,
        region: given.S3_REGION,
        accessKeyId: given.S3_ACCESS_KEY_ID,
        secretAccessKey: given.S3_SECRET_ACCESS_KEY,
      },
    },
    signal,
  });
  const noted = acts({ objects: notes, temp: join(home, "temp") });
  const fits = restore({
    again: store.again,
    threads: store.threads,
    book,
    acts: noted.all,
    drop: noted.drop,
  });
  const scope = createScope({ signal, capsules: [...stores, noted, fits] });
  await scope.ready;
  const { newest, asks, gone } = await scope.run(fits.fit, { signal });

  const last =
    newest === undefined
      ? "It is empty"
      : `Its last line is from ${new Date(newest).toISOString()}`;
  stdout.write(
    [
      `The backup is ready. ${last}.`,
      "Start the server now. For 3 minutes it starts no work: an old agent can still run.",
      "Sign in again on each phone, and join again with each machine.",
      ...asks.map(
        (thread) => `"${thread}" has a question for you: a call went out after the backup.`,
      ),
      ...gone.map(
        ({ thread, call }) =>
          `"${call}" went out after the backup, and its thread "${thread}" is gone.`,
      ),
      "",
    ].join("\n"),
  );
  await scope.close();
  exit(0);
  return locked;
});
