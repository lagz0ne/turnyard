import { Database } from "bun:sqlite";

import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { lineShape, threadShape } from "@/thread/shapes";

import { type Commit, type Limits, type List, type Load, type Queue, rowShape } from "./slots";
import type { Threads, Timers } from "./slots";

// The slots in one SQLite file, for one server. `live` is not here: nobody keeps it.

const file = tag<string>({ label: "sqlite.file" });

const db = resource({
  label: "sqlite.db",
  depends: { file },
  factory: ({ file }, { defer }) => {
    const db = new Database(file, { create: true, strict: true });
    defer(() => db.close());

    // FULL: a push is written down, on the disk, before it happens. Also when the power goes.
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA synchronous = FULL");
    db.run("PRAGMA busy_timeout = 5000");
    return db;
  },
});

const stateRow = z.nullable(z.object({ state: z.string() }));
const bodyRow = z.object({ n: z.number(), at: z.number(), body: z.string() });
const postRow = z.object({ id: z.string(), rev: z.number() });

const idRow = z.object({ id: z.string() });

const threads = resource({
  label: "sqlite.threads",
  depends: { db },
  factory: ({ db }): Threads => {
    // `tell`: the last step that the others must hear about. `told`: the last one that they heard.
    db.run(`CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, rev INTEGER NOT NULL,
      state TEXT NOT NULL, busy INTEGER NOT NULL, tell INTEGER NOT NULL, told INTEGER NOT NULL)`);
    db.run("CREATE INDEX IF NOT EXISTS outbox ON threads (id) WHERE tell > told");
    db.run(`CREATE TABLE IF NOT EXISTS lines (thread TEXT NOT NULL, n INTEGER NOT NULL,
      at INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (thread, n)) WITHOUT ROWID`);
    db.run(`CREATE TABLE IF NOT EXISTS tasks (thread TEXT NOT NULL, id TEXT NOT NULL,
      PRIMARY KEY (thread, id)) WITHOUT ROWID`);
    const load = db.query("SELECT state FROM threads WHERE id = ?");
    const has = db.query("SELECT 1 FROM tasks WHERE thread = $id AND id = $task");
    const first = db.query(`INSERT INTO threads VALUES ($id, $rev, $state, $busy, $tell, 0)
      ON CONFLICT DO NOTHING`);
    const next = db.query(`UPDATE threads SET rev = $rev, state = $state, busy = $busy,
      tell = max(tell, $tell) WHERE id = $id AND rev = $rev - 1`);
    const line = db.query("INSERT INTO lines VALUES ($id, $n, $at, $body)");
    const known = db.query("INSERT INTO tasks VALUES ($id, $task)");
    const noLines = db.query("DELETE FROM lines WHERE thread = ?");
    const noTasks = db.query("DELETE FROM tasks WHERE thread = ?");
    const read = db.query(`SELECT n, at, body FROM lines WHERE thread = $id AND n > $after
      ORDER BY n LIMIT $most`);
    const outbox = db.query("SELECT id, tell AS rev FROM threads WHERE tell > told LIMIT ?");
    const busy = db.query(`SELECT id FROM threads WHERE busy
      AND ($all OR json_extract(state, '$.lease.host') IS NULL)`);
    const sent = db.query("UPDATE threads SET told = max(told, $rev) WHERE id = $id");

    const commit = db.transaction(({ thread, lines, tell, busy, task, wipe }: Commit) => {
      const { id, rev } = thread;
      const state = JSON.stringify(thread);
      const row = { id, rev, state, busy: Number(busy), tell: tell ? rev : 0 };
      if (!(rev === 1 ? first : next).run(row).changes) return false;

      if (wipe) {
        noLines.run(id);
        noTasks.run(id);
      }
      for (const { n, at, body } of lines) line.run({ id, n, at, body: JSON.stringify(body) });
      if (task !== undefined) known.run({ id, task });
      return true;
    });

    return {
      load: async (id) => {
        const row = stateRow.parse(load.get(id));
        return row ? threadShape.parse(JSON.parse(row.state)) : undefined;
      },
      has: async (at) => has.get(at) !== null,
      commit: async (change) => commit.immediate(change),
      read: async (at) =>
        read.all(at).map((each) => {
          const row = bodyRow.parse(each);
          return lineShape.parse({ ...row, body: JSON.parse(row.body) });
        }),
      outbox: async (most) => outbox.all(most).map((each) => postRow.parse(each)),
      sent: async (post) => {
        sent.run(post);
      },
      busy: async (which) =>
        busy.all({ all: Number(which === "all") }).map((each) => idRow.parse(each).id),
    };
  },
});

const threadRow = z.object({ thread: z.string() });

const queue = resource({
  label: "sqlite.queue",
  depends: { db },
  factory: ({ db }): Queue => {
    // The one from before had no lanes. The threads fill this one again.
    db.run("DROP TABLE IF EXISTS queue");
    db.run(`CREATE TABLE IF NOT EXISTS wanted (thread TEXT PRIMARY KEY, since INTEGER NOT NULL,
      lane TEXT NOT NULL)`);
    const push = db.query(`INSERT INTO wanted VALUES ($thread, $since, $lane)
      ON CONFLICT DO UPDATE SET since = $since, lane = $lane`);
    const take = db.query(`DELETE FROM wanted WHERE thread =
      (SELECT thread FROM wanted WHERE lane IN (SELECT value FROM json_each(?))
      ORDER BY since, rowid LIMIT 1) RETURNING thread`);

    return {
      push: async (item) => {
        push.run(item);
      },
      take: async (lanes) => z.nullable(threadRow).parse(take.get(JSON.stringify(lanes)))?.thread,
    };
  },
});

const timers = resource({
  label: "sqlite.timers",
  depends: { db },
  factory: ({ db }): Timers => {
    db.run("CREATE TABLE IF NOT EXISTS timers (thread TEXT PRIMARY KEY, at INTEGER NOT NULL)");
    const set = db.query(`INSERT INTO timers VALUES ($thread, $at)
      ON CONFLICT DO UPDATE SET at = $at`);
    const drop = db.query("DELETE FROM timers WHERE thread = ?");
    const due = db.query("DELETE FROM timers WHERE at <= ? RETURNING thread");
    const next = db.query("SELECT min(at) AS at FROM timers");

    return {
      set: async ({ thread, at }) => {
        if (at === undefined) drop.run(thread);
        else set.run({ thread, at });
      },
      due: async (now) => due.all(now).map((each) => threadRow.parse(each).thread),
      next: async () => z.object({ at: z.nullable(z.number()) }).parse(next.get()).at ?? undefined,
    };
  },
});

const placeRow = z.object({ who: z.string(), until: z.number() });

const limits = resource({
  label: "sqlite.limits",
  depends: { db },
  factory: ({ db }, { clock }): Limits => {
    db.run(`CREATE TABLE IF NOT EXISTS places (name TEXT NOT NULL, who TEXT NOT NULL,
      until INTEGER NOT NULL, PRIMARY KEY (name, who)) WITHOUT ROWID`);
    const old = db.query("DELETE FROM places WHERE name = $name AND until <= $now");
    const others = db.query("SELECT who, until FROM places WHERE name = $name AND who <> $who");
    const keep = db.query(`INSERT INTO places VALUES ($name, $who, $until)
      ON CONFLICT DO UPDATE SET until = $until`);
    const give = db.query("DELETE FROM places WHERE name = $name AND who = $who");
    const all = db.query("SELECT who, until FROM places WHERE name = $name AND until > $now");

    const take = db.transaction((at: Parameters<Limits["take"]>[0]) => {
      const { name, who, until, most } = at;
      old.run({ name, now: clock.currentTimeMillis() });
      if (others.all({ name, who }).length >= most) return false;

      keep.run({ name, who, until });
      return true;
    });

    return {
      take: async (at) => take.immediate(at),
      give: async (at) => {
        give.run(at);
      },
      who: async (name) =>
        all.all({ name, now: clock.currentTimeMillis() }).map((each) => placeRow.parse(each)),
    };
  },
});

const list = resource({
  label: "sqlite.list",
  depends: { db },
  factory: ({ db }): List => {
    db.run(`CREATE TABLE IF NOT EXISTS list (id TEXT PRIMARY KEY, rev INTEGER NOT NULL,
      title TEXT NOT NULL, project TEXT NOT NULL, agent TEXT NOT NULL, state TEXT NOT NULL,
      at INTEGER NOT NULL)`);
    // An older file has no such columns.
    const had = db.query("SELECT 1 FROM pragma_table_info('list') WHERE name = $name");
    const newer = [
      ["role", "TEXT NOT NULL DEFAULT ''"],
      ["epoch", "INTEGER NOT NULL DEFAULT 0"],
    ] as const;
    for (const [name, kind] of newer) {
      if (!had.get({ name })) db.run(`ALTER TABLE list ADD COLUMN ${name} ${kind}`);
    }

    const put =
      db.query(`INSERT INTO list (id, rev, title, project, agent, role, epoch, state, at) VALUES
      ($id, $rev, $title, $project, $agent, $role, $epoch, $state, $at) ON CONFLICT DO UPDATE SET
      rev = $rev, title = $title, project = $project, agent = $agent, role = $role, epoch = $epoch,
      state = $state, at = $at WHERE rev <= $rev`);
    const find = db.query(`SELECT * FROM list WHERE ($project IS NULL OR project = $project)
      AND ($id IS NULL OR id = $id) AND state <> 'gone' ORDER BY at DESC`);
    const gone = db.query("SELECT * FROM list WHERE state = 'gone'");

    return {
      put: async (row) => {
        put.run(row);
      },
      find: async ({ project, id }) =>
        find.all({ project: project ?? null, id: id ?? null }).map((each) => rowShape.parse(each)),
      gone: async () => gone.all().map((each) => rowShape.parse(each)),
    };
  },
});

const newestRow = z.object({ at: z.nullable(z.number()) });

/** How many rows a copy carries at once. */
const LOAD = 500;

/** All that is in the file, for another store. */
const everything = operation({
  label: "sqlite.everything",
  // They make the tables.
  depends: { db, threads, queue, timers, list },
  run: function* ({ db }): Generator<Load, void> {
    const shows =
      "json_object('id', id, 'rev', rev, 'title', title, 'project', project, 'agent', agent, 'role', role, 'epoch', epoch, 'state', state, 'at', at)";
    const reads = [
      ["threads", "SELECT * FROM threads"],
      ["lines", "SELECT * FROM lines"],
      ["tasks", "SELECT * FROM tasks"],
      ["wanted", "SELECT * FROM wanted ORDER BY since, rowid"],
      ["timers", "SELECT * FROM timers"],
      ["list", `SELECT id, rev, project, at, ${shows} AS shows FROM list`],
    ] as const;
    for (const [table, read] of reads) {
      let rows: Record<string, unknown>[] = [];
      for (const row of db.query<Record<string, unknown>, []>(read).iterate()) {
        if (rows.push(row) < LOAD) continue;
        yield { table, rows };
        rows = [];
      }

      if (rows.length) yield { table, rows };
    }
  },
});

const again = operation({
  label: "sqlite.again",
  // They make the tables.
  depends: { db, threads, queue, timers, limits, list },
  run: async ({ db }) =>
    db
      .transaction(() => {
        for (const table of ["wanted", "timers", "places", "list"]) db.run(`DELETE FROM ${table}`);
        db.run("UPDATE threads SET told = 0");
        return newestRow.parse(db.query("SELECT max(at) AS at FROM lines").get()).at ?? undefined;
      })
      .immediate(),
});

export const sqlite = capsule({
  label: "sqlite",
  config: { file },
  exports: { threads, queue, timers, limits, list, everything, again },
});
