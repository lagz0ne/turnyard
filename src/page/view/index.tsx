import {
  createRootRouteWithContext,
  createRoute,
  Outlet,
  useLocation,
} from "@tanstack/react-router";
import type { Scope } from "@tinkered/core";
import { useData } from "@tinkered/react";

import { chest } from "@/page/chest";
import { board } from "@/page/contract";
import { groups, hand, link } from "@/page/hand";
import { rack } from "@/page/rack";
import { items } from "@/page/records";
import { screens as sheets } from "@/page/screens";
import { yard } from "@/page/yard";

import { Other } from "./blocks";
import { Beside, List } from "./list";
import { Machines } from "./machines";
import { Logo } from "./parts";
import { Preset, Presets } from "./presets";
import { Project } from "./project";
import { Record, Records } from "./records";
import { Secrets } from "./secrets";
import { Sheets } from "./sheets";
import { Thread } from "./thread";

// The screens, and what each address shows.

/** The name of the tab counts what needs you. */
function Title() {
  const threads = useData(groups({}))?.find(({ name }) => name === "needs you")?.rows.length ?? 0;
  const records = useData(board.records)?.filter(({ need }) => need).length ?? 0;
  const need = threads + records;
  return <title>{need ? `(${need}) Turnyard` : "Turnyard"}</title>;
}

/** A phone shows the list or one thread. A wide screen shows both, side by side. */
function Frame() {
  const state = useData(link({}));
  const home = useLocation({ select: ({ pathname }) => pathname === "/" });
  if (state === "signed out") {
    return (
      <main className="out">
        <title>Turnyard</title>
        <Logo />
        <form action="/in">
          <button className="main">Sign in</button>
        </form>
      </main>
    );
  }

  return (
    <>
      <Title />
      {state === "down" ? (
        <p className="down" role="status">
          No connection. What you see can be old.
        </p>
      ) : null}
      <div className="frame" data-at={home ? "list" : "thread"}>
        <aside aria-label="Threads">
          <List />
        </aside>
        <div className="pane">
          <Outlet />
        </div>
      </div>
    </>
  );
}

const root = createRootRouteWithContext<{ scope: Scope.Handle }>()({
  component: Frame,
});

const list = createRoute({ getParentRoute: () => root, path: "/", component: Beside });

const thread = createRoute({
  getParentRoute: () => root,
  path: "/t/$thread",
  onEnter: ({ context, params }) => context.scope.run(hand.look, { input: params }),
  onLeave: ({ context, params }) => context.scope.run(hand.look, { input: params }),
  component: function One() {
    const { thread: id } = thread.useParams();
    return <Thread key={id} thread={id} />;
  },
});

const machines = createRoute({
  getParentRoute: () => root,
  path: "/machines",
  onEnter: ({ context }) => void context.scope.settle(yard.see, { input: { look: false } }),
  component: Machines,
});

const presets = createRoute({
  getParentRoute: () => root,
  path: "/p",
  component: Presets,
});

const preset = createRoute({
  getParentRoute: () => root,
  path: "/p/$name",
  onEnter: ({ context, params }) => void context.scope.settle(rack.show, { input: params }),
  component: function One() {
    const { name } = preset.useParams();
    return <Preset key={name} name={name} />;
  },
});

/** A screen that a person or an agent added. */
const screen = createRoute({
  getParentRoute: () => root,
  path: "/s/$screen",
  component: function One() {
    const { screen: name } = screen.useParams();
    return <Other key={name} name={name} />;
  },
});

const file = createRoute({
  getParentRoute: () => root,
  path: "/screens",
  onEnter: ({ context }) => void context.scope.settle(sheets.see),
  component: Sheets,
});

const secrets = createRoute({
  getParentRoute: () => root,
  path: "/secrets",
  onEnter: ({ context }) => void context.scope.settle(chest.see),
  component: Secrets,
});

const project = createRoute({
  getParentRoute: () => root,
  path: "/project/$project",
  onEnter: ({ context, params }) => void context.scope.settle(rack.showProject, { input: params }),
  component: function One() {
    const { project: name } = project.useParams();
    return <Project key={name} name={name} />;
  },
});

const records = createRoute({
  getParentRoute: () => root,
  path: "/r",
  component: Records,
});

const record = createRoute({
  getParentRoute: () => root,
  path: "/r/$project/$entity/$n",
  onEnter: ({ context, params: { project, entity, n } }) =>
    void context.scope.settle(items.look, { input: { project, key: `${entity}/${n}` } }),
  component: function One() {
    const { project, entity, n } = record.useParams();
    return <Record key={`${project} ${entity} ${n}`} name={`${entity}/${n}`} />;
  },
});

export const screens = root.addChildren([
  list,
  thread,
  machines,
  presets,
  preset,
  project,
  screen,
  file,
  secrets,
  records,
  record,
]);
