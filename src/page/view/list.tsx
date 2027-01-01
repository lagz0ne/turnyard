import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";

import { board, type RowView } from "@/page/contract";
import { groups, hand } from "@/page/hand";
import { told } from "@/page/told";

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

const names: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex" };

/** A new thread. */
function Start() {
  const ways = (useData(board.starts) ?? []).map((start) => ({
    start,
    name: `${start.project} · ${names[start.agent] ?? start.agent}`,
  }));
  const send = useRun(hand.send);
  const go = useNavigate();
  return (
    <form
      className="write"
      onSubmit={async (event) => {
        event.preventDefault();
        const picked = Number(new FormData(event.currentTarget).get("start"));
        const got = await send
          .runAsync({ input: { for: "", start: ways[picked]?.start } })
          .catch(() => undefined);
        if (got?.kind !== "done" || !got.thread) return;
        await go({ to: "/t/$thread", params: { thread: got.thread } });
      }}
    >
      <Why said={send.data} error={send.error} />
      <Write to="" label="What do you want done?" busy={send.isPending}>
        <div className="row">
          {ways.length > 1 ? (
            <select name="start" aria-label="Project and agent">
              {ways.map(({ name }, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          ) : (
            <span>{ways[0]?.name}</span>
          )}
          <button className="main" disabled={send.isPending}>
            Start
          </button>
        </div>
      </Write>
    </form>
  );
}

/** Messages to this phone. Nothing here when this browser has none. */
function Tell() {
  const state = useData(told.state);
  const on = useRun(told.turnOn);
  const off = useRun(told.turnOff);

  if (state === "cannot") return null;
  if (state === "blocked") return <p>This browser blocks messages.</p>;
  return (
    <>
      <p>
        {state === "on" ? "Messages are on" : null}
        <button
          className="quiet"
          type="button"
          disabled={on.isPending || off.isPending}
          onClick={() => (state === "on" ? off : on).run()}
        >
          {state === "on" ? "Turn off" : "Tell me on this phone"}
        </button>
      </p>
      <Why said={on.data} error={on.error} />
    </>
  );
}

/** You pick the repositories at GitHub. */
function Issues() {
  return useData(board.issues) ? (
    <form action="/github/tasks">
      <button className="quiet">Tasks from GitHub issues</button>
    </form>
  ) : null;
}

export function List() {
  const all = useData(groups);
  return (
    <>
      <header>
        <h1>Turnyard</h1>
        <Tell />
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
        <Issues />
      </main>
      <Start />
    </>
  );
}
