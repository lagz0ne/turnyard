import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { z } from "zod/mini";

import { board, proofShape, type RowView } from "@/page/contract";
import { groups, hand } from "@/page/hand";
import { moved } from "@/page/rack";
import { told } from "@/page/told";

import { Files, Go, Logo, Time, When, Why, Write } from "./parts";

// The first screen: what needs you comes first.

const names: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex" };

function Row({ row }: { row: RowView }) {
  const isOver = (useData(moved)?.[row.project]?.epoch ?? 0) > row.epoch;
  const note = [row.id, names[row.agent] ?? row.agent, ...(isOver ? ["ended"] : [])].join(" · ");
  return (
    <li>
      <Link to="/t/$thread" params={{ thread: row.id }}>
        <b>{row.title}</b>
        <Time at={row.at} />
        <small>{row.ask ?? note}</small>
      </Link>
    </li>
  );
}

/** A new thread. */
export function Start() {
  const starts = useData(board.starts) ?? [];
  const following = useData(board.following) ?? [];
  const ready = following.filter(({ preset }) => preset !== undefined);
  const waits = following.filter(({ preset }) => preset === undefined);

  // First each project as its preset says, and then with another agent.
  const here = new Set(ready.map(({ project }) => project));
  const ways = [
    ...ready.map(({ project, preset }) => ({
      start: { project, agent: undefined },
      name: `${project} · ${preset}`,
    })),
    ...starts
      .filter(({ project }) => here.has(project))
      .map(({ project, agent }) => ({
        start: { project, agent },
        name: `${project} · ${names[agent] ?? agent}`,
      })),
  ];
  const send = useRun(hand.send);
  const go = useNavigate();
  return (
    <form
      className="write"
      onSubmit={async (event) => {
        event.preventDefault();
        const picked = new FormData(event.currentTarget);
        const start = ways[Number(picked.get("start"))]?.start;

        const check = proofShape.safeParse(picked.get("check")).data;
        const got = await send
          .runAsync({ input: { for: "", start: start && { ...start, check } } })
          .catch(() => undefined);
        if (got?.kind !== "done" || !got.thread) return;
        await go({ to: "/t/$thread", params: { thread: got.thread } });
      }}
    >
      <Why said={send.data} error={send.error} />
      {waits.length > 0 && (
        <p className="quiet">
          No preset yet, so nothing starts there: {waits.map(({ project }) => project).join(", ")}.{" "}
          <Link to="/p">Select one</Link>
        </p>
      )}
      <Write to="" label="What do you want done?" busy={send.isPending}>
        <input
          name="check"
          className="check"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="A command that proves it"
          placeholder="Done when this passes: bun test search"
        />
        <div className="row">
          <span className="picks">
            {ready.length > 0 && (
              <select name="start" aria-label="Project and agent">
                {ways.map(({ name }, i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </span>
          <Files to="" />
          <When to="" />
          <Go name="Start" disabled={send.isPending || !ready.length} />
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

/** You connect your Slack. */
function Chats() {
  return useData(board.chats) ? (
    <form action="/slack">
      <button className="quiet">Tasks from Slack</button>
    </form>
  ) : null;
}

/** What is wrong with Turnyard itself, and what you can do. */
function Alarms() {
  return (
    <>
      {(useData(board.alarms) ?? []).map(({ id, title, text, threads }) => (
        <section key={id} className="alarm" aria-label={title}>
          <b>{title}</b>
          <p>{text}</p>
          <p>
            {threads.map((thread) => (
              <Link key={thread} to="/t/$thread" params={{ thread }}>
                {thread}
              </Link>
            ))}
          </p>
        </section>
      ))}
    </>
  );
}

/** You paused something. It stays here until it goes on, so that you do not forget it. */
function Paused() {
  const all = useData(board.paused) ?? [];
  const names = all.map((name) => name || "all new work").join(", ");
  return (
    <Link to="/machines" className={names ? "yards bad" : "yards"}>
      {names ? `Paused: ${names}` : "Machines and accounts"}
    </Link>
  );
}

export function List() {
  const all = useData(groups);
  return (
    <>
      <header>
        <Logo />
        <Tell />
      </header>
      <main className="list">
        <Alarms />
        <Paused />
        <Link to="/p" className="yards">
          Presets
        </Link>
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
        <Chats />
      </main>
    </>
  );
}
