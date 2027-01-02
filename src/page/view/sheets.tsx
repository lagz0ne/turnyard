import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import { board } from "@/page/contract";
import { screens } from "@/page/screens";

import { Why } from "./parts";

// The file of your screens: you read it, change it, and take a change back. No agent can change this page.

/** The way back: one change, or all of them. */
function Back({ version }: { version: number }) {
  const back = useRun(screens.back);
  const turn = (to: "last" | "first") => back.run({ input: { to, version } });
  return (
    <>
      <div className="ways">
        <button type="button" disabled={back.isPending || !version} onClick={() => turn("last")}>
          Take the last change back
        </button>
        <button type="button" disabled={back.isPending || !version} onClick={() => turn("first")}>
          Our own screens again
        </button>
      </div>
      <Why said={back.data} error={back.error} />
    </>
  );
}

export function Sheets() {
  const file = useData(screens.file);
  const save = useRun(screens.save);
  const all = Object.keys(useData(board.screens)?.screens ?? {}).filter((name) => name !== "home");
  return (
    <>
      <header>
        <Link to="/" aria-label="All threads">
          <ArrowLeft aria-hidden="true" />
        </Link>
        <h1>Screens</h1>
      </header>
      <main className="yard">
        {file ? (
          <>
            <p>
              Your screens are this text. You can change it here, or tell an agent of the preset
              "master" what you want to see. The terminal draws the same screens.
            </p>
            <section aria-label="Now">
              <b>{file.version ? `Version ${file.version}` : "Our own screens"}</b>
              <small>{file.version ? `by ${file.by}` : "nobody changed them"}</small>
              <Back version={file.version} />
            </section>
            {all.length ? (
              <section aria-label="Other screens">
                <b>Other screens</b>
                <div className="ways">
                  {all.map((name) => (
                    <Link key={name} to="/s/$screen" params={{ screen: name }}>
                      {name}
                    </Link>
                  ))}
                </div>
              </section>
            ) : null}
            <h2>Text</h2>
            <form
              key={file.version}
              onSubmit={(event) => {
                event.preventDefault();
                const text = String(new FormData(event.currentTarget).get("text") ?? "");
                save.run({ input: { text, version: file.version } });
              }}
            >
              <textarea
                name="text"
                className="code"
                aria-label="The text of your screens"
                spellCheck={false}
                defaultValue={file.text}
                rows={24}
              />
              <div className="switch">
                <span>The page changes at once</span>
                <button disabled={save.isPending}>Save</button>
              </div>
              <Why said={save.data} error={save.error} />
            </form>
          </>
        ) : (
          <p className="empty">It asks the server.</p>
        )}
      </main>
    </>
  );
}
