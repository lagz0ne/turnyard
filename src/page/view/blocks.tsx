import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import { board, type RowView } from "@/page/contract";
import { hand } from "@/page/hand";
import { moved } from "@/page/rack";
import { filled, type Filled, type Group, placeOf } from "@/page/screens";
import { yard } from "@/page/yard";

import { Accounts, Hosts } from "./machines";
import { Time, Why } from "./parts";
import { Needy } from "./records";
import { Start } from "./start";

// The blocks of a screen, from the file of the screens. What stands above them is not in that file.

export const names: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex" };

function Row({ row, lines }: { row: RowView; lines: 1 | 2 }) {
  const isOver = (useData(moved)?.[row.project]?.epoch ?? 0) > row.epoch;
  const note = [row.id, names[row.agent] ?? row.agent, ...(isOver ? ["ended"] : [])].join(" · ");
  return (
    <li>
      <Link to="/t/$thread" params={{ thread: row.id }} data-lines={lines}>
        <b>{row.title}</b>
        <Time at={row.at} />
        {lines === 2 ? <small>{row.ask ?? note}</small> : null}
      </Link>
    </li>
  );
}

function Rows({ rows, lines }: { rows: readonly RowView[]; lines: 1 | 2 }) {
  return (
    <ul>
      {rows.map((row) => (
        <Row key={row.id} row={row} lines={lines} />
      ))}
    </ul>
  );
}

function Threads({ group, lines }: { group: Group; lines: 1 | 2 }) {
  const { name, rows, folded } = group;
  const head = (
    <h2>
      {names[name] ?? name} <span>{rows.length}</span>
    </h2>
  );
  return (
    <section aria-label={name} data-state={name}>
      {folded ? (
        <details>
          <summary>{head}</summary>
          <Rows rows={rows} lines={lines} />
        </details>
      ) : (
        <>
          {head}
          <Rows rows={rows} lines={lines} />
        </>
      )}
    </section>
  );
}

/** A tap starts its task. You see the whole task before. */
function Press({ block }: { block: Extract<Filled, { kind: "button" }> }) {
  const { name, project, task } = block;
  const press = useRun(hand.press);
  const go = useNavigate();
  return (
    <div className="press">
      <button
        type="button"
        disabled={press.isPending}
        onClick={async () => {
          const got = await press
            .runAsync({ input: { name, project, task } })
            .catch(() => undefined);
          if (got?.kind !== "done" || !got.thread) return;
          await go({ to: "/t/$thread", params: { thread: got.thread } });
        }}
      >
        {name}
      </button>
      <small>
        {project}: {task}
      </small>
      <Why said={press.data} error={press.error} />
    </div>
  );
}

/** One link. What this server does not have is not there. */
function To({ name }: { name: string }) {
  const issues = useData(board.issues);
  const chats = useData(board.chats);
  switch (name) {
    case "machines":
      return (
        <Link to="/machines" className="yards">
          Machines and accounts
        </Link>
      );
    case "presets":
      return (
        <Link to="/p" className="yards">
          Presets
        </Link>
      );
    case "issues":
      return issues ? (
        <form action="/github/tasks">
          <button className="quiet">Tasks from GitHub issues</button>
        </form>
      ) : null;
    case "slack":
      return chats ? (
        <form action="/slack">
          <button className="quiet">Tasks from Slack</button>
        </form>
      ) : null;
    default:
      return (
        <Link to="/s/$screen" params={{ screen: name }} className="yards">
          {name}
        </Link>
      );
  }
}

/** The machines, or the accounts. */
function Yard({ kind }: { kind: "machines" | "accounts" }) {
  const view = useData(yard.view);
  if (!view) return <p className="empty">It asks the server.</p>;
  return (
    <div className="yards-in">
      {kind === "machines" ? <Hosts hosts={view.hosts} /> : <Accounts accounts={view.accounts} />}
    </div>
  );
}

function Block({ block }: { block: Filled }) {
  switch (block.kind) {
    case "threads":
      return block.groups.map((group) => (
        <Threads key={group.name} group={group} lines={block.lines} />
      ));
    case "counts":
      return (
        <dl className="counts">
          {block.counts.map(({ name, count }) => (
            <div key={name} data-state={count ? name : undefined}>
              <dt>{name}</dt>
              <dd>{count}</dd>
            </div>
          ))}
        </dl>
      );
    case "button":
      return <Press block={block} />;
    case "text":
      return <p className="plain">{block.text}</p>;
    case "links":
      return block.to.map((name) => <To key={name} name={name} />);
    case "machines":
    case "accounts":
      return <Yard kind={block.kind} />;
    case "new-task":
      // It stands at the top or at the bottom of the screen.
      return null;
  }
}

/** What is wrong with Turnyard itself, and what you can do. */
function Alarms() {
  const all = useData(board.alarms) ?? [];
  return (
    <>
      {all.map(({ id, title, text, threads }) => (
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
  if (!all.length) return null;
  return (
    <Link to="/machines" className="yards bad">
      Paused: {all.map((name) => name || "all new work").join(", ")}
    </Link>
  );
}

/** What no file of screens can take away: what is wrong, what is paused, and who waits for you. */
function Always({ hidden }: { hidden: readonly RowView[] }) {
  return (
    <div className="always">
      <Alarms />
      <Paused />
      <Needy />
      {hidden.length ? (
        <Threads group={{ name: "needs you", rows: hidden, folded: false }} lines={2} />
      ) : null}
    </div>
  );
}

function Blocks({ blocks }: { blocks: readonly Filled[] }) {
  return (
    <>
      {blocks.map((block, at) => (
        // The place of a block is its name: the file has no other one.
        <Block key={`${at} ${block.kind}`} block={block} />
      ))}
    </>
  );
}

/** One screen. What needs you, and what is wrong, always stands at its top. */
export function Screen({ name }: { name: string }) {
  const now = useData(filled({ screen: name }));
  if (!now) return <main className="list" />;
  const { blocks, hidden, isThere, count } = now;
  return (
    <main className="list">
      <Always hidden={hidden} />
      {isThere ? null : <p className="empty">There is no screen "{name}".</p>}
      <Blocks blocks={blocks} />
      {isThere && count === 0 ? <p className="empty">Nothing here. Write the first task.</p> : null}
    </main>
  );
}

/** A screen that is not the first one. */
export function Other({ name }: { name: string }) {
  const place = useData(placeOf({ screen: name }));
  return (
    <>
      <header>
        <Link to="/" aria-label="All threads">
          <ArrowLeft aria-hidden="true" />
        </Link>
        <h1>{name}</h1>
      </header>
      {place === "top" ? <Start /> : null}
      <Screen name={name} />
      {place === "bottom" ? <Start /> : null}
    </>
  );
}
