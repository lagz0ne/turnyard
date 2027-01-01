import { capsule, operation, resource, tag } from "@tinkered/core";
import { SQL } from "bun";
import { z } from "zod/mini";

import { lineShape, type Thread, threadShape } from "@/thread/shapes";

import {
  type Book,
  type Limits,
  type List,
  type Load,
  type Queue,
  rowShape,
  type Threads,
  type Timers,
} from "./slots";

// The slots in Postgres, for many servers. `live` is not here: nobody keeps it.
//
// What a thread says is kept as JSON text and not as `jsonb`, which refuses some characters.

const url = tag<string>({ label: "postgres.url" });
/** How many connections one server has. */
const most = tag<number>({ label: "postgres.most", default: 10 });

const tables = [
  // `tell`: the last step that the others must hear about. `told`: the last one that they heard.
  `CREATE TABLE IF NOT EXISTS turnyard.threads (id text PRIMARY KEY, rev int NOT NULL,
    state text NOT NULL, busy boolean NOT NULL, tell int NOT NULL, told int NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS outbox ON turnyard.threads (id) WHERE tell > told",
  "CREATE INDEX IF NOT EXISTS busy ON turnyard.threads (id) WHERE busy",
  `CREATE TABLE IF NOT EXISTS turnyard.lines (thread text, n int, at bigint NOT NULL,
    body text NOT NULL, PRIMARY KEY (thread, n))`,
  "CREATE TABLE IF NOT EXISTS turnyard.tasks (thread text, id text, PRIMARY KEY (thread, id))",
  `CREATE TABLE IF NOT EXISTS turnyard.wanted (thread text PRIMARY KEY, since bigint NOT NULL,
    lane text NOT NULL, n bigint GENERATED ALWAYS AS IDENTITY)`,
  "CREATE INDEX IF NOT EXISTS lanes ON turnyard.wanted (lane, since, n)",
  "CREATE TABLE IF NOT EXISTS turnyard.timers (thread text PRIMARY KEY, at bigint NOT NULL)",
  "CREATE INDEX IF NOT EXISTS soon ON turnyard.timers (at)",
  `CREATE TABLE IF NOT EXISTS turnyard.places (name text, who text, until bigint NOT NULL,
    PRIMARY KEY (name, who))`,
  `CREATE TABLE IF NOT EXISTS turnyard.list (id text PRIMARY KEY, rev int NOT NULL,
    project text NOT NULL, at bigint NOT NULL, shows text NOT NULL)`,
  "CREATE TABLE IF NOT EXISTS turnyard.papers (name text PRIMARY KEY, says text NOT NULL)",
  "CREATE INDEX IF NOT EXISTS newest ON turnyard.list (at DESC)",
];

const db = resource({
  label: "postgres.db",
  depends: { url: url.required, most },
  factory: ({ url, most }, { defer }) => {
    // It connects with the first call.
    const db = new SQL({ url, max: most, connectionTimeout: 10, idleTimeout: 60 });
    defer(() => db.close({ timeout: 5 }));
    return db;
  },
});

/** Makes the tables. The start file runs it before the first call. Two servers can do it at the same
 * time. */
const prepare = operation({
  label: "postgres.prepare",
  depends: { db },
  run: ({ db }) =>
    db.begin(async (one) => {
      await one`SELECT pg_advisory_xact_lock(7201)`;
      await one`CREATE SCHEMA IF NOT EXISTS turnyard`;
      for (const table of tables) await one.unsafe(table);
    }),
});

const stateRows = z.array(z.object({ state: z.nullable(z.string()) }));

const bodyRows = z.array(
  z.object({ n: z.number(), at: z.coerce.number<string>(), body: z.string() }),
);

const postRows = z.array(z.object({ id: z.string(), rev: z.number() }));

const threadRows = z.array(z.object({ thread: z.string() }));

const placeRows = z.array(z.object({ who: z.string(), until: z.coerce.number<string>() }));

/** So many threads are ready in the memory of a server. */
const READY = 5000;

/** The threads that this server read or wrote last, as they were. Postgres says each time if that is
 * still so: then it does not send the thread again, and nobody has to read its JSON. */
const ready = resource({
  label: "postgres.ready",
  factory: () => {
    const all = new Map<string, Thread>();
    return {
      get: (id: string) => all.get(id),
      put: (thread: Thread) => {
        all.delete(thread.id);
        all.set(thread.id, thread);
        const [oldest] = all.keys();
        if (all.size > READY && oldest !== undefined) all.delete(oldest);
      },
    };
  },
});

const threads = resource({
  label: "postgres.threads",
  depends: { db, ready },
  factory: ({ db, ready }): Threads => ({
    load: async (id) => {
      const had = ready.get(id);
      const [row] = stateRows.parse(
        await db`SELECT CASE WHEN rev = ${had?.rev ?? 0} THEN NULL ELSE state END AS state
          FROM turnyard.threads WHERE id = ${id}`,
      );
      if (!row) return undefined;
      if (row.state === null) return had;

      const thread = threadShape.parse(JSON.parse(row.state));
      ready.put(thread);
      return thread;
    },
    has: async ({ id, task }) => {
      const rows = await db`SELECT 1 FROM turnyard.tasks WHERE thread = ${id} AND id = ${task}`;
      return rows.length > 0;
    },
    commit: async ({ thread, lines, tell, busy, task, wipe = false }) => {
      const { id, rev } = thread;
      const state = JSON.stringify(thread);
      const told = tell ? rev : 0;
      const step =
        rev === 1
          ? db`INSERT INTO turnyard.threads VALUES (${id}, 1, ${state}, ${busy}, ${told}, 0)
              ON CONFLICT DO NOTHING RETURNING id`
          : db`UPDATE turnyard.threads SET rev = ${rev}, state = ${state}, busy = ${busy},
              tell = greatest(tell, ${told}) WHERE id = ${id} AND rev = ${rev - 1} RETURNING id`;
      const said = JSON.stringify(
        lines.map(({ n, at, body }) => ({ n, at, body: JSON.stringify(body) })),
      );

      // One statement, so it is all of it or nothing, with one call.
      const rows = await db`WITH step AS (${step}),
        said AS (INSERT INTO turnyard.lines SELECT step.id, one.n, one.at, one.body
          FROM step, json_to_recordset(${said}::text::json) AS one (n int, at bigint, body text)),
        known AS (INSERT INTO turnyard.tasks SELECT step.id, ${task ?? null}::text FROM step
          WHERE ${task !== undefined}),
        no_lines AS (DELETE FROM turnyard.lines WHERE ${wipe} AND thread IN (SELECT id FROM step)),
        no_tasks AS (DELETE FROM turnyard.tasks WHERE ${wipe} AND thread IN (SELECT id FROM step))
        SELECT id FROM step`;
      if (!rows.length) return false;

      ready.put(thread);
      return true;
    },
    read: async ({ id, after, most }) => {
      const rows = await db`SELECT n, at, body FROM turnyard.lines
        WHERE thread = ${id} AND n > ${after} ORDER BY n LIMIT ${most}`;
      return bodyRows
        .parse(rows)
        .map((row) => lineShape.parse({ ...row, body: JSON.parse(row.body) }));
    },
    outbox: async (most) =>
      postRows.parse(
        await db`SELECT id, tell AS rev FROM turnyard.threads WHERE tell > told
          ORDER BY id LIMIT ${most}`,
      ),
    sent: async ({ id, rev }) => {
      await db`UPDATE turnyard.threads SET told = ${rev} WHERE id = ${id} AND told < ${rev}`;
    },
    busy: async (which) => {
      const rows = await db`SELECT id FROM turnyard.threads WHERE busy
        AND (${which === "all"} OR state::json->'lease'->>'host' IS NULL)`;
      return z
        .array(z.object({ id: z.string() }))
        .parse(rows)
        .map(({ id }) => id);
    },
  }),
});

const queue = resource({
  label: "postgres.queue",
  depends: { db },
  factory: ({ db }): Queue => ({
    push: async ({ thread, since, lane }) => {
      await db`INSERT INTO turnyard.wanted (thread, since, lane) VALUES (${thread}, ${since}, ${lane})
        ON CONFLICT (thread) DO UPDATE SET since = excluded.since, lane = excluded.lane`;
    },
    take: async (lanes) => {
      // Each taker passes over the one that another taker has in its hand.
      const rows = await db`DELETE FROM turnyard.wanted WHERE thread =
        (SELECT thread FROM turnyard.wanted
          WHERE lane IN (SELECT json_array_elements_text(${JSON.stringify(lanes)}::text::json))
          ORDER BY since, n LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING thread`;
      return threadRows.parse(rows)[0]?.thread;
    },
  }),
});

const timers = resource({
  label: "postgres.timers",
  depends: { db },
  factory: ({ db }): Timers => ({
    set: async ({ thread, at }) => {
      if (at === undefined) await db`DELETE FROM turnyard.timers WHERE thread = ${thread}`;
      else {
        await db`INSERT INTO turnyard.timers VALUES (${thread}, ${at})
          ON CONFLICT (thread) DO UPDATE SET at = excluded.at`;
      }
    },
    due: async (now) => {
      const rows = await db`DELETE FROM turnyard.timers WHERE at <= ${now} RETURNING thread`;
      return threadRows.parse(rows).map((row) => row.thread);
    },
    next: async () => {
      const rows = await db`SELECT at FROM turnyard.timers ORDER BY at LIMIT 1`;
      return z.array(z.object({ at: z.coerce.number<string>() })).parse(rows)[0]?.at;
    },
  }),
});

const limits = resource({
  label: "postgres.limits",
  depends: { db },
  factory: ({ db }, { clock }): Limits => ({
    take: ({ name, who, until, most }) =>
      db.begin(async (one) => {
        // One taker of this name after the other, or two could take the last place.
        await one`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 7202))`;
        const now = clock.currentTimeMillis();
        await one`DELETE FROM turnyard.places WHERE name = ${name} AND until <= ${now}`;
        const rows = await one`INSERT INTO turnyard.places
          SELECT ${name}::text, ${who}::text, ${until}::bigint WHERE ${most}::float8 >
            (SELECT count(*) FROM turnyard.places WHERE name = ${name} AND who <> ${who})
          ON CONFLICT (name, who) DO UPDATE SET until = excluded.until RETURNING who`;
        return rows.length > 0;
      }),
    give: async ({ name, who }) => {
      await db`DELETE FROM turnyard.places WHERE name = ${name} AND who = ${who}`;
    },
    who: async (name) =>
      placeRows.parse(
        await db`SELECT who, until FROM turnyard.places
          WHERE name = ${name} AND until > ${clock.currentTimeMillis()}`,
      ),
  }),
});

const showsRows = z.array(z.object({ shows: z.string() }));

const list = resource({
  label: "postgres.list",
  depends: { db },
  factory: ({ db }): List => ({
    put: async (row) => {
      const { id, rev, project, at } = row;
      await db`INSERT INTO turnyard.list VALUES
        (${id}, ${rev}, ${project}, ${at}, ${JSON.stringify(row)}) ON CONFLICT (id) DO UPDATE SET
        rev = excluded.rev, project = excluded.project, at = excluded.at, shows = excluded.shows
        WHERE turnyard.list.rev <= excluded.rev`;
    },
    find: async ({ project, id }) => {
      const rows =
        id === undefined
          ? await db`SELECT shows FROM turnyard.list
              WHERE ${project ?? null}::text IS NULL OR project = ${project ?? null}::text
              ORDER BY at DESC`
          : await db`SELECT shows FROM turnyard.list WHERE id = ${id}`;
      const all = showsRows.parse(rows).map(({ shows }) => rowShape.parse(JSON.parse(shows)));
      return all.filter(({ state }) => state !== "gone");
    },
    gone: async () => {
      const rows = await db`SELECT shows FROM turnyard.list WHERE shows::json->>'state' = 'gone'`;
      return showsRows.parse(rows).map(({ shows }) => rowShape.parse(JSON.parse(shows)));
    },
  }),
});

const book = resource({
  label: "postgres.book",
  depends: { db },
  factory: ({ db }): Book => ({
    read: async (name) => {
      const rows = await db`SELECT says FROM turnyard.papers WHERE name = ${name}`;
      return z.array(z.object({ says: z.string() })).parse(rows)[0]?.says;
    },
    write: async ({ name, was, text }) => {
      const rows =
        was === undefined
          ? await db`INSERT INTO turnyard.papers VALUES (${name}, ${text})
              ON CONFLICT DO NOTHING RETURNING name`
          : await db`UPDATE turnyard.papers SET says = ${text}
              WHERE name = ${name} AND says = ${was} RETURNING name`;
      return rows.length > 0;
    },
  }),
});

const columns = {
  threads: "id, rev, state, busy, tell, told",
  lines: "thread, n, at, body",
  tasks: "thread, id",
  wanted: "thread, since, lane",
  timers: "thread, at",
  list: "id, rev, project, at, shows",
  papers: "name, says",
} as const;

/** Takes all of another store, or nothing. False: there are threads here already. */
const fill = operation({
  label: "postgres.fill",
  input: z.object({ loads: z.custom<AsyncIterable<Load>>() }),
  depends: { db },
  run: ({ db }, { input: { loads } }) =>
    db.begin(async (one) => {
      await one`LOCK TABLE turnyard.threads IN EXCLUSIVE MODE`;
      const there = await one`SELECT 1 FROM turnyard.threads LIMIT 1`;
      if (there.length) return false;

      for await (const { table, rows } of loads) {
        const names = columns[table];
        await one.unsafe(
          `INSERT INTO turnyard.${table} (${names}) SELECT ${names}
            FROM json_populate_recordset(null::turnyard.${table}, $1::text::json)
            ON CONFLICT DO NOTHING`,
          [JSON.stringify(rows)],
        );
      }
      return true;
    }),
});

const newestRows = z.array(z.object({ at: z.nullable(z.coerce.number<string>()) }));

const again = operation({
  label: "postgres.again",
  depends: { db },
  run: ({ db }) =>
    db.begin(async (one) => {
      await one`TRUNCATE turnyard.wanted, turnyard.timers, turnyard.places, turnyard.list`;
      await one`UPDATE turnyard.threads SET told = 0`;
      const [newest] = newestRows.parse(await one`SELECT max(at) AS at FROM turnyard.lines`);
      return newest?.at ?? undefined;
    }),
});

export const postgres = capsule({
  label: "postgres",
  config: { url: url.required, most },
  exports: { prepare, fill, threads, queue, timers, limits, list, book, again },
});
