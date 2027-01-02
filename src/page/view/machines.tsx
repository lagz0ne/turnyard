import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import type { YardView } from "@/page/contract";
import { yard } from "@/page/yard";

import { Time, Why } from "./parts";

// The machines and the accounts: what works there, and the switch for each.

type Host = YardView["hosts"][number];
type What = { kind: "all" | "machine" | "account"; name: string; paused: boolean };

/** Pauses new work, or lets it go on. */
function Switch({ kind, name, paused }: What) {
  const turn = useRun(yard.turn);
  return (
    <>
      <button
        type="button"
        disabled={turn.isPending}
        aria-label={`${paused ? "Resume" : "Pause"} ${name || "all new work"}`}
        onClick={() => turn.run({ input: { kind, name, on: !paused } })}
      >
        {paused ? "Resume" : "Pause"}
      </button>
      <Why error={turn.error} />
    </>
  );
}

function Facts({ facts }: { facts: Host["facts"] }) {
  return (
    <dl>
      {facts.map(({ name, ok, text }) => (
        <div key={name} className={ok ? undefined : "bad"}>
          <dt>{name}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What it does now, in some words. */
function State({ host: { off, old, paused, most, has } }: { host: Host }) {
  const busy = paused ? "paused" : `${has.length} of ${most} busy`;
  const away = old ? "too old" : "off";
  return <span className={off || paused ? "bad" : undefined}>{off ? away : busy}</span>;
}

function Machine({ host }: { host: Host }) {
  const { name, old, paused, looked, facts } = host;
  const missing = facts.filter(({ ok }) => !ok);
  return (
    <section aria-label={name}>
      <div className="switch">
        <b>{name}</b>
        <State host={host} />
        <Switch kind="machine" name={name} paused={paused} />
      </div>
      {old ? <small>Update Turnyard on this machine. Until then it gets no work.</small> : null}
      {missing.length ? <Facts facts={missing} /> : null}
      {looked === undefined ? null : (
        <details>
          <summary>
            {facts.length - missing.length} of {facts.length} parts work <Time at={looked} />
          </summary>
          <Facts facts={facts.filter(({ ok }) => ok)} />
        </details>
      )}
    </section>
  );
}

export function Hosts({ hosts }: { hosts: readonly Host[] }) {
  return (
    <>
      {hosts.map((host) => (
        <Machine key={host.name} host={host} />
      ))}
    </>
  );
}

export function Accounts({ accounts }: { accounts: YardView["accounts"] }) {
  return (
    <>
      {accounts.map(({ name, paused }) => (
        <section key={name} aria-label={name}>
          <div className="switch">
            <b>{name}</b>
            <span className={paused ? "bad" : undefined}>{paused ? "paused" : ""}</span>
            <Switch kind="account" name={name} paused={paused} />
          </div>
        </section>
      ))}
    </>
  );
}

/** All that the server says about them. */
function Yard({ view }: { view: YardView }) {
  const see = useRun(yard.see);
  const { paused, hosts, accounts } = view;
  return (
    <>
      <section aria-label="All new work">
        <div className="switch">
          <b>All new work</b>
          <span className={paused ? "bad" : undefined}>{paused ? "paused" : "starts"}</span>
          <Switch kind="all" name="" paused={paused} />
        </div>
        <small>A pause stops new work only. What works now goes on to its end.</small>
      </section>
      <h2>Machines</h2>
      <Hosts hosts={hosts} />
      <button
        className="quiet"
        type="button"
        disabled={see.isPending}
        onClick={() => see.run({ input: { look: true } })}
      >
        {see.isPending ? "Each machine looks at itself" : "Look again now"}
      </button>
      <Why error={see.error} />
      <h2>Accounts</h2>
      <Accounts accounts={accounts} />
    </>
  );
}

export function Machines() {
  const view = useData(yard.view);
  return (
    <>
      <header>
        <Link to="/" aria-label="All threads">
          <ArrowLeft aria-hidden="true" />
        </Link>
        <h1>Machines and accounts</h1>
      </header>
      <main className="yard">
        {view ? <Yard view={view} /> : <p className="empty">It asks the server.</p>}
      </main>
    </>
  );
}
