import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import { board, type Following } from "@/page/contract";
import { rack } from "@/page/rack";

import { Why } from "./parts";

// The presets: how agents work, and what they may do. All of it stands in the text.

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
        <div className="switch">
          <b>{project}</b>
          <span>follows {preset}</span>
        </div>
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
          one preset. With none, nothing starts there. You select it once, because all the work of
          the project belongs to it.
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
