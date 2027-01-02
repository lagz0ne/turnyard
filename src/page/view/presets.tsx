import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import { board, type Following } from "@/page/contract";
import { rack } from "@/page/rack";
import { ARCHIVE, type Plan } from "@/presets/shapes";

import { Why } from "./parts";

// The presets: how agents work, and what they may do. All of it stands in the text.

/** Where the memories of each place go. Those with no place of the same name need one from you. */
function Places({ plan }: { plan: Plan }) {
  const { memory, places, look } = plan;
  if (!memory.length) return null;
  return (
    <>
      <p>What agents kept goes with it:</p>
      {memory.map(({ from, count, to }) => (
        <label key={from} className="goes">
          <span>
            {from} <small>{count}</small>
          </span>
          <select name={from} required defaultValue={to ?? ""}>
            <option value="" disabled>
              Choose a place
            </option>
            {[...places, ARCHIVE].map((place) => (
              <option key={place}>{place}</option>
            ))}
          </select>
        </label>
      ))}
      {look.length ? (
        <>
          <p>These name a role that is gone. Look if they are still right:</p>
          <ul>
            {look.map(({ id, text }) => (
              <li key={id}>{text}</li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

/** What a migration does, and the button that does it. */
function Steps({ plan }: { plan: Plan }) {
  const { project, from, to, ends, open, records } = plan;
  const migrate = useRun(rack.migrate);
  if (open.length || records.length) {
    return (
      <>
        <p>These must be over first:</p>
        <ul>
          {open.map(({ id, title, state }) => (
            <li key={id}>
              <Link to="/t/$thread" params={{ thread: id }}>
                {title}
              </Link>{" "}
              {state}
            </li>
          ))}
          {records.map(({ key, title, state }) => (
            <li key={key}>
              <Link to="/r">{title}</Link> {key} · {state}
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const all = new FormData(event.currentTarget);
        const moves = Object.fromEntries(
          plan.memory.map((one) => [one.from, String(all.get(one.from) ?? "")]),
        );
        migrate.run({ input: { project, from, preset: to, moves } });
      }}
    >
      <p>
        {project} moves from {from} to {to}. {ends === 1 ? "1 thread ends" : `${ends} threads end`}:
        you can still read there, and nobody can write. New threads follow {to}.
      </p>
      <Places plan={plan} />
      <button disabled={migrate.isPending}>
        Move {project} to {to}
      </button>
      <Why said={migrate.data} error={migrate.error} />
    </form>
  );
}

/** Another preset for the whole project. You see first what it does. */
function Migration({ project, preset }: { project: string; preset: string }) {
  const all = useData(board.presets) ?? [];
  const plan = useRun(rack.plan);
  const others = all.map(({ name, version }) => `${name}@${version}`);
  return (
    <details>
      <summary>Move it to another preset</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const picked = String(new FormData(event.currentTarget).get("preset") ?? "");
          plan.run({ input: { project, preset: picked } });
        }}
      >
        <div className="switch">
          <select name="preset" required aria-label={`New preset for ${project}`}>
            {others
              .filter((name) => name !== preset)
              .map((name) => (
                <option key={name}>{name}</option>
              ))}
          </select>
          <button disabled={plan.isPending}>Show the plan</button>
        </div>
      </form>
      <Why said={plan.data?.kind === "no" ? plan.data : undefined} error={plan.error} />
      {plan.data?.kind === "plan" ? <Steps key={plan.data.plan.to} plan={plan.data.plan} /> : null}
    </details>
  );
}

/** What a project follows. You select it once. */
function Project({ project, preset }: Following) {
  const all = useData(board.presets) ?? [];
  const select = useRun(rack.select);
  return (
    <section aria-label={`Project ${project}`}>
      {preset === undefined ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const picked = String(new FormData(event.currentTarget).get("preset") ?? "");
            select.run({ input: { project, preset: picked } });
          }}
        >
          <div className="switch">
            <b>{project}</b>
            <select name="preset" required defaultValue="" aria-label={`Preset for ${project}`}>
              <option value="" disabled>
                No preset yet
              </option>
              {all.map(({ name }) => (
                <option key={name}>{name}</option>
              ))}
            </select>
            <button disabled={select.isPending}>Select</button>
          </div>
          <Why said={select.data} error={select.error} />
        </form>
      ) : (
        <>
          <div className="switch">
            <b>{project}</b>
            <span>follows {preset}</span>
            <Link to="/project/$project" params={{ project }} aria-label={`Open ${project}`}>
              Open
            </Link>
          </div>
          <Migration key={preset} project={project} preset={preset} />
        </>
      )}
    </section>
  );
}

export function Presets() {
  const all = useData(board.presets) ?? [];
  const following = useData(board.following) ?? [];
  return (
    <>
      <header>
        <Link to="/" aria-label="All threads">
          <ArrowLeft aria-hidden="true" />
        </Link>
        <h1>Presets</h1>
      </header>
      <main className="yard">
        <p>
          A preset says how agents work and what they may do. Each project follows one version of
          one preset. With none, nothing starts there. All its work belongs to this version, so
          another one is a move of the whole project.
        </p>
        <h2>Projects</h2>
        {following.map((one) => (
          <Project key={one.project} {...one} />
        ))}
        <h2>Presets</h2>
        {all.map((one) => (
          <section key={one.name} aria-label={one.name}>
            <div className="switch">
              <b>{one.name}</b>
              <span>version {one.version}</span>
              <Link to="/p/$name" params={{ name: one.name }}>
                Open
              </Link>
            </div>
            <small>Roles: {one.roles.join(", ")}</small>
          </section>
        ))}
      </main>
    </>
  );
}

export function Preset({ name }: { name: string }) {
  const view = useData(rack.view);
  const save = useRun(rack.save);
  return (
    <>
      <header>
        <Link to="/p" aria-label="All presets">
          <ArrowLeft aria-hidden="true" />
        </Link>
        <h1>{name}</h1>
      </header>
      <main className="yard">
        {view ? (
          <form
            key={view.version}
            onSubmit={(event) => {
              event.preventDefault();
              const text = String(new FormData(event.currentTarget).get("text") ?? "");
              save.run({ input: { name, text } });
            }}
          >
            <textarea
              name="text"
              className="code"
              aria-label="The text of the preset"
              defaultValue={view.text}
              rows={30}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
            />
            <div className="switch">
              <span>version {view.version}</span>
              <button disabled={save.isPending}>Save as version {view.version + 1}</button>
            </div>
            <Why said={save.data} error={save.error} />
          </form>
        ) : (
          <p className="empty">It asks the server.</p>
        )}
      </main>
    </>
  );
}
