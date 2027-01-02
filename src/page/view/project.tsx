import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import { rack } from "@/page/rack";
import type { MemoryShown } from "@/presets/shapes";

import { Time, Why } from "./parts";

// One project: what you wrote for each agent there, and what agents keep for the later ones.

/** One memory. Its words go only when you say it twice. */
function Memory({ project, memory }: { project: string; memory: MemoryShown }) {
  const { id, text, at, thread, state } = memory;
  const forget = useRun(rack.forgetMemory);
  return (
    <li className={state === "active" ? undefined : "old"}>
      <p>{text}</p>
      <div className="from">
        <span>{id}</span>
        <Time at={at} />
        <Link to="/t/$thread" params={{ thread }}>
          {thread}
        </Link>
        {state === "active" ? null : <span>{state}</span>}
        <details>
          <summary>Delete</summary>
          <button
            type="button"
            disabled={forget.isPending}
            onClick={() => forget.run({ input: { project, id } })}
          >
            Delete memory {id} for good
          </button>
        </details>
      </div>
      <Why said={forget.data} error={forget.error} />
    </li>
  );
}

function Memories({ project, kept }: { project: string; kept: readonly MemoryShown[] }) {
  const all = kept.filter(({ state }) => state !== "forgotten");
  const places = [...Map.groupBy(all, ({ place }) => place)];
  const active = all.filter(({ state }) => state === "active").length;
  return (
    <>
      <h2>Memories</h2>
      <p>
        {all.length
          ? `Agents kept these for later ones. ${active} of ${all.length} count now. Only you can delete one.`
          : "Agents kept nothing here yet. The preset says which banks there are, and who may write."}
      </p>
      {places.map(([place, ones]) => (
        <section key={place} aria-label={place}>
          <b>{place}</b>
          <ul className="kept">
            {ones.toReversed().map((memory) => (
              <Memory key={memory.id} project={project} memory={memory} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

export function Project({ name }: { name: string }) {
  const view = useData(rack.project);
  const instruct = useRun(rack.instruct);
  return (
    <>
      <header>
        <Link to="/p" aria-label="All projects">
          <ArrowLeft aria-hidden="true" />
        </Link>
        <h1>{name}</h1>
      </header>
      <main className="yard">
        {view ? (
          <>
            <h2>Instructions</h2>
            <p>
              Each agent of this project reads this text after the one of its role. A thread keeps
              the version that it started with.
            </p>
            <form
              key={view.version}
              onSubmit={(event) => {
                event.preventDefault();
                const text = String(new FormData(event.currentTarget).get("text") ?? "");
                instruct.run({ input: { project: name, text } });
              }}
            >
              <textarea
                name="text"
                className="told"
                aria-label="Instructions for each agent of the project"
                placeholder="Such as: the tests run with bun run check."
                defaultValue={view.text}
                rows={8}
              />
              <div className="switch">
                <span>{view.version ? `version ${view.version}` : "none yet"}</span>
                <button disabled={instruct.isPending}>Save as version {view.version + 1}</button>
              </div>
              <Why said={instruct.data} error={instruct.error} />
            </form>
            <Memories project={name} kept={view.memories} />
          </>
        ) : (
          <p className="empty">It asks the server.</p>
        )}
      </main>
    </>
  );
}
