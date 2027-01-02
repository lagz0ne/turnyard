import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";

import { board } from "@/page/contract";
import { placeOf } from "@/page/screens";
import { told } from "@/page/told";
import { HOME } from "@/screens/shapes";

import { Screen } from "./blocks";
import { Logo, Why } from "./parts";
import { ToRecords } from "./records";
import { Start } from "./start";

// The first screen. Its blocks come from the file of the screens, and what is here does not.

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

export function List() {
  const version = useData(board.screens)?.version;
  const place = useData(placeOf({ screen: HOME }));
  return (
    <>
      <header>
        <Logo />
        <Tell />
      </header>
      {place === "top" ? <Start /> : null}
      <Screen name={HOME} />
      <nav className="foot" aria-label="Yours">
        <ToRecords />
        <Link to="/secrets">Secrets</Link>
        <Link to="/screens">Screens{version ? ` · version ${version}` : ""}</Link>
      </nav>
    </>
  );
}

/** What stands beside the list, or under it on a phone: the box for a new thread. */
export function Beside() {
  const place = useData(placeOf({ screen: HOME }));
  return place === "bottom" ? <Start /> : null;
}
