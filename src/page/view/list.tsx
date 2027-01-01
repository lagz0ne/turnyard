import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";

import { projects } from "@/page/contract";
import type { RowView } from "@/page/contract";
import { groups, hand } from "@/page/hand";

import { Time, Why, Write } from "./parts";

// The first screen: what needs you comes first.

function Row({ row }: { row: RowView }) {
  return (
    <li>
      <Link to="/t/$thread" params={{ thread: row.id }}>
        <b>{row.title}</b>
        {row.ask ? <em>{row.ask}</em> : null}
        <small>
          {row.id} · {row.agent} · <Time at={row.at} />
        </small>
      </Link>
    </li>
  );
}

/** A new thread. */
function Start() {
  const names = useData(projects);
  const send = useRun(hand.send);
  const go = useNavigate();
  return (
    <form
      className="write"
      onSubmit={async (event) => {
        event.preventDefault();
        const project = new FormData(event.currentTarget).get("project");
        const got = await send
          .runAsync({
            input: { for: "", project: typeof project === "string" ? project : undefined },
          })
          .catch(() => undefined);
        if (got?.kind !== "done" || !got.thread) return;
        await go({ to: "/t/$thread", params: { thread: got.thread } });
      }}
    >
      <Why said={send.data} error={send.error} />
      <Write to="" label="What do you want done?" busy={send.isPending}>
        <div className="row">
          {names.length > 1 ? (
            <select name="project" aria-label="Project">
              {names.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          ) : (
            <span>{names[0]}</span>
          )}
          <button className="main" disabled={send.isPending}>
            Start
          </button>
        </div>
      </Write>
    </form>
  );
}

export function List() {
  const all = useData(groups);
  return (
    <>
      <header>
        <h1>Turnyard</h1>
      </header>
      <main className="list">
        {all?.length === 0 ? <p className="empty">Nothing here. Write the first task.</p> : null}
        {all?.map(({ name, rows }) => (
          <section key={name} aria-label={name} data-state={name}>
            <h2>
              {name} <span>{rows.length}</span>
            </h2>
            <ul>
              {rows.map((row) => (
                <Row key={row.id} row={row} />
              ))}
            </ul>
          </section>
        ))}
      </main>
      <Start />
    </>
  );
}
