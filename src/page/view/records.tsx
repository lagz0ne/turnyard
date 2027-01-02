import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

import type { By, Entry, Head, Make, Shown } from "@/entities/shapes";
import { board } from "@/page/contract";
import { hand } from "@/page/hand";
import { items } from "@/page/records";

import { Go, Time, Why, Words, Write } from "./parts";

// The records of your projects: what you and agents work on together. Each one has a state, and lines.

/** Who works on it, or why nobody does. */
function Note({ head }: { head: Head }) {
  const { need, project, key, state, works, waits } = head;
  if (need) return <small>{need}</small>;
  const now = works.length ? `${works.map(({ role }) => role).join(", ")} works on it` : "";
  const soon = waits.length ? `${waits.join(", ")} waits for a free place` : "";
  return <small>{[project, key, state, now, soon].filter(Boolean).join(" · ")}</small>;
}

function Row({ head }: { head: Head }) {
  const { title, changed, project, key } = head;
  const [entity = "", n = ""] = key.split("/");
  return (
    <li>
      <Link to="/r/$project/$entity/$n" params={{ project, entity, n }} data-lines={2}>
        <b>{title}</b>
        <Time at={changed} />
        <Note head={head} />
      </Link>
    </li>
  );
}

function Group({ name, heads }: { name: string; heads: readonly Head[] }) {
  if (!heads.length) return null;
  return (
    <section aria-label={name} data-state={name}>
      <h2>
        {name} <span>{heads.length}</span>
      </h2>
      <ul>
        {heads.map((head) => (
          <Row key={`${head.project} ${head.key}`} head={head} />
        ))}
      </ul>
    </section>
  );
}

/** The records that wait for you. They stand at the top of each screen with threads. */
export function Needy() {
  const all = useData(board.records) ?? [];
  return <Group name="needs you" heads={all.filter(({ need }) => need)} />;
}

/** The way to the records. Nothing here when no project has one. */
export function ToRecords() {
  const all = useData(board.records) ?? [];
  const makes = useData(board.makes) ?? [];
  const open = all.filter(({ isFinal }) => !isFinal).length;
  if (!all.length && !makes.length) return null;
  return <Link to="/r">Records{open ? ` · ${open} open` : ""}</Link>;
}

/** A tap writes the name of a role into your words: then it starts. */
function Names({ to, names }: { to: string; names: readonly string[] }) {
  const text = useData(hand.drafts.of({ for: to }))?.text ?? "";
  const change = useRun(hand.change);
  if (!names.length) return null;
  return (
    <p className="names">
      {names.map((name) => (
        <button
          key={name}
          type="button"
          className="quiet"
          onClick={() => {
            const more = `${text}${text && !/\s$/.test(text) ? " " : ""}@${name} `;

            change.run({ input: { for: to, text: more } });
          }}
        >
          @{name}
        </button>
      ))}
    </p>
  );
}

const NEW = "record";

/** A new record. */
function Create({ makes }: { makes: readonly Make[] }) {
  const draft = useData(hand.drafts.of({ for: NEW }));
  const picked = useData(hand.drafts.of({ for: "record of" }))?.text ?? "";
  const change = useRun(hand.change);
  const write = useRun(items.write);
  const go = useNavigate();
  const choices = makes.map((make) => {
    const { project, entity, transition } = make;
    // The transition is in the name only when there is a choice.
    const same = makes.filter((one) => one.project === project && one.entity === entity);
    const name = [project, entity, ...(same.length > 1 ? [transition] : [])].join(" · ");
    return { make, name, id: `${project} ${entity} ${transition}` };
  });
  const now = choices.find(({ id }) => id === picked) ?? choices[0];
  if (!now) return null;

  const create = async (form: HTMLFormElement | null, anyway: boolean) => {
    if (!form) return;
    const { project, entity, transition } = now.make;
    const title = String(new FormData(form).get("title") ?? "").trim();
    const does = { kind: "create", entity, transition, title, text: draft?.text ?? "" } as const;
    const got = await write
      .runAsync({ input: { project, key: "", write: does, anyway } })
      .catch(() => undefined);
    if (got?.kind !== "done") return;

    const [, n = ""] = got.key.split("/");
    await go({ to: "/r/$project/$entity/$n", params: { project, entity, n } });
  };

  return (
    <form
      className="write"
      onSubmit={(event) => {
        event.preventDefault();
        void create(event.currentTarget, false);
      }}
    >
      <Why said={write.data} error={write.error} anyway={(form) => void create(form, true)} />
      <Names to={NEW} names={now.make.names} />
      <Write
        to={NEW}
        label="The first line. Name a role, and it starts"
        busy={write.isPending}
        first={
          <input
            name="title"
            className="title"
            required
            maxLength={200}
            aria-label="Title"
            placeholder="Title"
          />
        }
      >
        <div className="row">
          <span className="picks">
            <select
              aria-label="Project and kind"
              value={now.id}
              onChange={({ target }) =>
                change.run({ input: { for: "record of", text: target.value } })
              }
            >
              {choices.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </span>
          <Go name="Create" disabled={write.isPending} />
        </div>
      </Write>
    </form>
  );
}

/** All records: what needs you first, then the open ones, then the newest that are done. */
export function Records() {
  const all = useData(board.records) ?? [];
  const makes = useData(board.makes) ?? [];
  return (
    <>
      <header>
        <Link to="/" aria-label="All threads">
          <ArrowLeft aria-hidden="true" />
        </Link>
        <h1>Records</h1>
      </header>
      <main className="list">
        {all.length ? null : (
          <p className="empty">
            {makes.length
              ? "No records yet. Create one below."
              : "No preset of your projects has records. A preset says what a record is, under entities."}
          </p>
        )}
        <Group name="needs you" heads={all.filter(({ need }) => need)} />
        <Group name="open" heads={all.filter(({ need, isFinal }) => !need && !isFinal)} />
        <Group name="done" heads={all.filter(({ isFinal }) => isFinal)} />
      </main>
      <Create makes={makes} />
    </>
  );
}

function Writer({ by }: { by: By }) {
  switch (by.kind) {
    case "person":
      return <b>{by.name}</b>;
    case "agent":
      return (
        <Link to="/t/$thread" params={{ thread: by.thread }}>
          {by.role}
        </Link>
      );
    case "turnyard":
      return <b>Turnyard</b>;
  }
}

/** One line. Nobody changes it any more. */
function Line({ entry: { at, by, transition, to, text } }: { entry: Entry }) {
  return (
    <div className="entry" data-by={by.kind}>
      <p>
        <Writer by={by} />
        <Time at={at} whole />
        {transition === undefined ? null : (
          <span>{transition === to ? to : `${transition}: now ${to}`}</span>
        )}
      </p>
      {text.trim() ? <Words text={text} /> : null}
    </div>
  );
}

/** Who works on it now, or why you must look. */
function Now({ record }: { record: Shown }) {
  const { need, works, waits } = record;
  if (need) return <p className="bad">{need}</p>;
  return (
    <>
      {works.map(({ role, thread }) => (
        <p key={role} className="now">
          <i />
          <span>
            {thread === undefined ? (
              `${role} starts soon`
            ) : (
              <Link to="/t/$thread" params={{ thread }}>
                {role} works on it
              </Link>
            )}
          </span>
        </p>
      ))}
      {waits.length ? <p className="note">{waits.join(", ")} waits for a free place.</p> : null}
    </>
  );
}

/** You write a line, or change the state. Your words go with both. */
function Change({ record }: { record: Shown }) {
  const { project, key, state, ways, names } = record;
  const to = `record ${project} ${key}`;
  const text = useData(hand.drafts.of({ for: to }))?.text.trim() ?? "";
  const write = useRun(items.write);
  const last = write.variables?.input?.write;

  const comment = (anyway: boolean) => {
    const does = { kind: "comment", record: key, text } as const;
    write.run({ input: { project, key, write: does, anyway } });
  };
  const move = (transition: string) => {
    const does = { kind: "transition", record: key, transition, saw: state, text } as const;
    write.run({ input: { project, key, write: does, anyway: false } });
  };

  return (
    <form
      className="write"
      onSubmit={(event) => {
        event.preventDefault();
        if (text) comment(false);
      }}
    >
      <Why
        said={write.data}
        error={write.error}
        anyway={() => last && write.run({ input: { project, key, write: last, anyway: true } })}
      />
      <Names to={to} names={names} />
      <Write to={to} label="Write a line" busy={write.isPending}>
        <div className="row">
          <span className="picks">
            {ways.map(({ name, to }) => (
              <button
                key={name}
                type="button"
                title={`Then it is ${to}`}
                disabled={write.isPending}
                onClick={() => move(name)}
              >
                {name}
              </button>
            ))}
          </span>
          <Go name="Comment" disabled={write.isPending || !text} />
        </div>
      </Write>
    </form>
  );
}

function Top({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <header>
      <Link to="/r" aria-label="All records">
        <ArrowLeft aria-hidden="true" />
      </Link>
      <h1>{name}</h1>
      {children}
    </header>
  );
}

/** One record. */
export function Record({ name }: { name: string }) {
  const record = useData(items.view);
  if (record === null || record === "gone") {
    return (
      <>
        <Top name={name} />
        <main>
          <p className="empty">{record ? `There is no record ${name}.` : "It asks the server."}</p>
        </main>
      </>
    );
  }

  return (
    <>
      <Top name={record.title}>
        <p data-state={record.need ? "needs you" : undefined}>{record.state}</p>
      </Top>
      <main>
        <div className="entries">
          <p className="note">
            {record.project} · {record.key}
          </p>
          {record.entries.map((entry) => (
            <Line key={entry.n} entry={entry} />
          ))}
          <Now record={record} />
        </div>
      </main>
      {record.isOld ? null : <Change record={record} />}
    </>
  );
}
