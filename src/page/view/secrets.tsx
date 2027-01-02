import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import { chest } from "@/page/chest";
import type { Listed } from "@/secrets/shapes";

import { Time, Why } from "./parts";

// Your secrets. Their texts go in here, and never come back.

/** A field that shows points. */
export function Closed({ label, required }: { label: string; required: boolean }) {
  return (
    <label>
      {label}
      <input name="text" type="password" autoComplete="off" required={required} />
    </label>
  );
}

/** Where a secret may go: its addresses, and the projects with agents that may use it. */
function Places({ of, projects }: { of?: Listed | undefined; projects: readonly string[] }) {
  return (
    <>
      <label>
        Addresses that it is for
        <input
          name="hosts"
          required
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="api.shop.example"
          defaultValue={of?.hosts.join(" ")}
        />
      </label>
      <fieldset>
        <legend>Projects that may use it</legend>
        {projects.map((name) => (
          <label key={name}>
            <input
              type="checkbox"
              name="projects"
              value={name}
              defaultChecked={of?.projects.includes(name)}
            />
            {name}
          </label>
        ))}
      </fieldset>
    </>
  );
}

/** A new secret, or a change of one. */
function Edit({ of, projects }: { of?: Listed; projects: readonly string[] }) {
  const save = useRun(chest.save);
  return (
    <form
      className="secret"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const given = new FormData(form);

        const input = {
          name: of?.name ?? String(given.get("name") ?? "").trim(),
          text: String(given.get("text") ?? ""),
          hosts: String(given.get("hosts") ?? ""),
          projects: given.getAll("projects").map(String),
        };
        const got = await save.runAsync({ input }).catch(() => undefined);
        if (got?.kind === "done") form.reset();
      }}
    >
      {of ? null : (
        <label>
          Name, as programs know it
          <input
            name="name"
            required
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            placeholder="SHOP_KEY"
          />
        </label>
      )}
      <Closed label={of ? "New text (empty: it stays)" : "The password or key"} required={!of} />
      <Places of={of} projects={projects} />
      <button disabled={save.isPending}>{of ? `Change ${of.name}` : "Keep it"}</button>
      <Why said={save.data} error={save.error} />
    </form>
  );
}

function One({ of, projects }: { of: Listed; projects: readonly string[] }) {
  const { name, hosts, threads, at, by } = of;
  const close = useRun(chest.close);
  const remove = useRun(chest.remove);
  return (
    <section aria-label={name}>
      <b className="name">{name}</b>
      <small>
        for {hosts.join(", ")} · in {of.projects.join(", ")} · by {by}, <Time at={at} />
      </small>
      {threads.length ? (
        <div className="ways">
          <span>You said yes to {threads.join(", ")}.</span>
          <button
            type="button"
            disabled={close.isPending}
            onClick={() => close.run({ input: { name } })}
          >
            Take it back
          </button>
        </div>
      ) : null}
      <Why said={close.data} error={close.error} />
      <details>
        <summary>Change</summary>
        <Edit key={at} of={of} projects={projects} />
      </details>
      <details>
        <summary>Delete</summary>
        <p>No agent can use it then. At {hosts[0]} it still counts, until you end it there.</p>
        <button
          type="button"
          disabled={remove.isPending}
          onClick={() => remove.run({ input: { name } })}
        >
          Delete {name} for good
        </button>
        <Why said={remove.data} error={remove.error} />
      </details>
    </section>
  );
}

export function Secrets() {
  const view = useData(chest.view);
  return (
    <>
      <header>
        <Link to="/" aria-label="All threads">
          <ArrowLeft aria-hidden="true" />
        </Link>
        <h1>Secrets</h1>
      </header>
      <main className="yard">
        {view ? (
          <>
            <p>
              An agent uses a password or key here and never sees it. It gets a stand-in, and
              Turnyard puts the real one into its requests to these addresses.
            </p>
            {view.secrets.map((one) => (
              <One key={one.name} of={one} projects={view.projects} />
            ))}
            <h2>{view.secrets.length ? "One more" : "Your first one"}</h2>
            <Edit projects={view.projects} />
          </>
        ) : (
          <p className="empty">It asks the server.</p>
        )}
      </main>
    </>
  );
}
