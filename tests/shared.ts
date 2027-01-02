import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { call as run, start } from "./program";
import { makeWire, startBuckets, startNats, startPostgres } from "./stands";

// The program file with Postgres and NATS: `bun tests/shared.ts dist/turnyard`. It starts with the file
// of its folder, goes over to Postgres, and dies in the middle of its work. Then there are two of them.

const home = await mkdtemp(join(tmpdir(), "turnyard-shared-"));

const must = (is: boolean, what: string) => {
  if (!is) throw new Error(`Postgres and NATS do not work: ${what}.`);
};

const base = { TURNYARD_PORT: "4751", TURNYARD_AGENT: "script" };

const post = startNats();
const [stand, buckets] = await Promise.all([startPostgres(), startBuckets()]);
const both = { TURNYARD_POSTGRES: await stand.fresh(), TURNYARD_NATS: post.url };

const at = (more: Record<string, string>) => ({ ...base, TURNYARD_HOME: home, ...more });
const call = (args: string[], more: Record<string, string> = {}) => run(at(more), ...args);
const serve = (more: Record<string, string> = {}) => start(at(more), "serve");

const rows = async (thread: string, more: Record<string, string> = {}) =>
  (await call(["read", thread], more)).out.split("\n").map((row) => row.trim());

/** Two servers on one database, which goes away for some seconds. Then one server dies. */
const two = async () => {
  const address = new URL(both.TURNYARD_POSTGRES);
  const wire = makeWire(address.host);
  address.host = await wire.address;
  const { endpoint, bucket, accessKeyId, secretAccessKey } = await buckets.fresh();
  const shared = {
    ...both,
    TURNYARD_POSTGRES: address.href,
    TURNYARD_FILES: `s3://${bucket}`,
    S3_ENDPOINT: endpoint,
    S3_ACCESS_KEY_ID: accessKeyId,
    S3_SECRET_ACCESS_KEY: secretAccessKey,
  };
  const other = await mkdtemp(join(tmpdir(), "turnyard-shared-two-"));
  const second = {
    ...shared,
    TURNYARD_HOME: other,
    TURNYARD_PORT: "4752",
    TURNYARD_NAME: "two",
  };
  const projects = { home: { machines: ["here", "two"], accounts: ["work"] } };
  for (const dir of [home, other]) {
    await writeFile(join(dir, "turnyard.json"), JSON.stringify({ projects }));
  }

  const first = await serve(shared);
  const last = await serve(second);
  await call(["project", "home", "--preset", "chat"]);
  await call(["send", "m", "say uno; wait 3s; say due", "--on", "two"]);
  await call(["send", "h", "say hier; wait 3s; say still", "--on", "here"]);
  await Bun.sleep(700);
  wire.cut();
  await Bun.sleep(3000);
  wire.mend();
  must(
    (await call(["send", "m", "say tre", "--wait"])).code === 0,
    "work after the database was away",
  );
  must((await call(["send", "h", "say end", "--wait"], second)).code === 0, "work on both servers");
  for (const [thread, words] of [
    ["m", ["uno", "due", "tre"]],
    ["h", ["hier", "still", "end"]],
  ] as const) {
    const all = await rows(thread, second);
    for (const word of words) {
      must(all.filter((row) => row === word).length === 1, `"${word}" is there once`);
    }
  }

  await call(["send", "h", "say last; wait 60s"]);
  await Bun.sleep(500);
  await first.stop("SIGKILL");
  must(
    (await call(["send", "n", "say alone", "--wait", "--on", "two"], second)).code === 0,
    "one is enough",
  );
  must((await rows("h", second)).includes("last"), "the words of a dead server");
  await last.stop();
  wire.end();
};

/** How a backup is made, and how it comes back. */
type Backup = {
  readonly at: Record<string, string>;
  /** The server does not run now. */
  readonly make: () => Promise<void>;
  /** It answers where the data is from now on. */
  readonly bring: () => Promise<Record<string, string>>;
};

/** A backup comes back, and a push went out after it. */
const tryRestore = async ({ at, make, bring }: Backup) => {
  const before = await serve(at);
  await call(["project", "home", "--preset", "chat"], at);
  must((await call(["send", "r", "--wait", "say one"], at)).code === 0, "a task before the backup");
  await before.stop();
  await make();

  const after = await serve(at);
  await call(["send", "r", "push main", "--wait"], at);
  must((await call(["answer", "r", "yes", "--wait"], at)).code === 0, "a push after the backup");
  must((await call(["restored"], at)).code !== 0, "no restore while the server runs");
  await after.stop("SIGKILL");

  const now = await bring();
  const said = await call(["restored"], now);
  must(said.code === 0 && said.out.includes('"r" has a question'), "the command after a backup");

  const back = await serve(now);
  const { out } = await call(["read", "r"], now);
  must(out.includes("one") && out.includes("Did it happen?"), "the question about the push");
  must((await call(["answer", "r", "it happened"], now)).code === 0, "its answer");
  await back.stop();
};

/** The one file, copied as a file. */
const oneFile = async (): Promise<Backup> => {
  const own = await mkdtemp(join(tmpdir(), "turnyard-shared-restore-"));
  const at = { TURNYARD_HOME: own, TURNYARD_PORT: "4755" };
  const data = join(own, "turnyard.db");
  return {
    at,
    make: () => copyFile(data, join(own, "backup")),
    bring: async () => {
      for (const more of ["-wal", "-shm"]) await rm(`${data}${more}`, { force: true });
      await copyFile(join(own, "backup"), data);
      return at;
    },
  };
};

/** A database, with the tools of Postgres. It comes back in a new one. */
const oneDatabase = async (): Promise<Backup> => {
  const own = await mkdtemp(join(tmpdir(), "turnyard-shared-restore-"));
  const old = await stand.fresh();
  const at = { TURNYARD_HOME: own, TURNYARD_PORT: "4756", TURNYARD_POSTGRES: old };
  return {
    at,
    make: () => stand.dump(old),
    bring: async () => {
      const fresh = await stand.fresh();
      await stand.bring(fresh);
      return { ...at, TURNYARD_POSTGRES: fresh };
    },
  };
};

try {
  await Promise.all([oneFile().then(tryRestore), oneDatabase().then(tryRestore)]);
  const old = await serve();
  await call(["project", "home", "--preset", "chat"]);
  must((await call(["send", "a", "--wait", "say one"])).code === 0, "a task with no Postgres");
  const asks = await call(["send", "b", "--wait", "ask Which one? | blue | red; say Fine"]);
  must(asks.code === 10, "a question with no Postgres");
  must((await call(["copy"], both)).code !== 0, "no copy while the server runs");
  await old.stop();

  must((await call(["copy"])).code === 2, "a copy needs an address");
  must((await call(["copy"], both)).code === 0, "the copy");
  must((await call(["copy"], both)).code === 1, "a second copy changes nothing");

  const first = await serve(both);
  must((await rows("a")).includes("one"), "the old words are there");
  must((await call(["answer", "b", "blue", "--wait"])).out.includes("Fine"), "the old question");

  const other = await mkdtemp(join(tmpdir(), "turnyard-shared-other-"));
  const second = await call(["serve"], { ...both, TURNYARD_HOME: other, TURNYARD_PORT: "4752" });
  must(
    second.code !== 0 && second.note.includes("with another folder"),
    "one folder for one store",
  );

  await call(["send", "a", "say two; wait 2s; say three"]);
  await Bun.sleep(1000);
  await first.stop("SIGKILL");

  const third = await serve(both);
  const last = await call(["send", "a", "--wait", "say four"]);
  must(last.code === 0 && last.out.includes("four"), "it goes on after a hard stop");
  const all = await rows("a");
  for (const word of ["one", "two", "three", "four"]) {
    must(all.filter((row) => row === word).length === 1, `"${word}" is there once`);
  }
  await third.stop();
  must((await readdir(home)).includes("turnyard.db"), "the old file stays");

  await two();
} finally {
  buckets.end();
  post.end();
  await stand.end();
}
