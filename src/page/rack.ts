import { capsule, data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { movesShape } from "@/presets/shapes";

import { api, board, type ProjectView, type Said } from "./contract";

// The presets, as you read and change them on a phone.

/** The one that you look at. None: the server did not say it yet, or it is not there. */
type Shown = { readonly preset: string; readonly version: number; readonly text: string };

const view = data<Shown | null>({ label: "rack.view", initial: null });

const show = operation({
  label: "rack.show",
  input: z.object({ name: z.string() }),
  depends: { view: view.controller, call: api["preset.show"] },
  run: async ({ view, call }, { input }) => {
    view.set(null);
    view.set(await call.run({ input }));
  },
});

/** Your text is the next version, when it is right. */
const save = operation({
  label: "rack.save",
  input: z.object({ name: z.string(), text: z.string() }),
  depends: { view: view.controller, save: api["preset.save"], call: api["preset.show"] },
  run: async ({ view, save, call }, { input: { name, text } }): Promise<Said> => {
    const got = await save.run({ input: { text } });
    if (got.kind === "done") view.set(await call.run({ input: { name } }));
    return got;
  },
});

/** A project follows this one from now on. */
const select = operation({
  label: "rack.select",
  input: z.object({ project: z.string(), preset: z.string() }),
  depends: { call: api["preset.select"] },
  run: ({ call }, { input }): Promise<Said> => call.run({ input }),
});

/** What a migration of this project does. */
const plan = operation({
  label: "rack.plan",
  input: z.object({ project: z.string(), preset: z.string() }),
  depends: { call: api["preset.plan"] },
  run: ({ call }, { input }) => call.run({ input }),
});

/** Does what the plan said. */
const migrate = operation({
  label: "rack.migrate",
  input: z.object({
    project: z.string(),
    preset: z.string(),
    from: z.string(),
    /** Where the memories of each place go. */
    moves: movesShape,
  }),
  depends: { call: api["preset.migrate"] },
  run: ({ call }, { input }): Promise<Said> => call.run({ input }),
});

/** The project that you look at. None: the server did not say it yet. */
const project = data<ProjectView | null>({ label: "rack.project", initial: null });

const showProject = operation({
  label: "rack.showProject",
  input: z.object({ project: z.string() }),
  depends: { view: project.controller, call: api["project.show"] },
  run: async ({ view, call }, { input }) => {
    view.set(null);
    view.set(await call.run({ input }));
  },
});

/** Each thread that starts from now on reads these words. */
const instruct = operation({
  label: "rack.instruct",
  input: z.object({ project: z.string(), text: z.string() }),
  depends: {
    view: project.controller,
    instruct: api["project.instruct"],
    call: api["project.show"],
  },
  run: async ({ view, instruct, call }, { input }): Promise<Said> => {
    const got = await instruct.run({ input });
    if (got.kind === "done") view.set(await call.run({ input: { project: input.project } }));
    return got;
  },
});

/** The words of a memory go, for good. */
const forgetMemory = operation({
  label: "rack.forgetMemory",
  input: z.object({ project: z.string(), id: z.int() }),
  depends: {
    view: project.controller,
    forget: api["project.forget"],
    call: api["project.show"],
  },
  run: async ({ view, forget, call }, { input }): Promise<Said> => {
    const got = await forget.run({ input });
    if (got.kind === "done") view.set(await call.run({ input: { project: input.project } }));
    return got;
  },
});

/** The threads from before the last migration of their project ended. This knows which ones. */
export const moved = resource({
  label: "rack.moved",
  config: {},
  depends: () => ({ following: board.following }),
  factory: ({ following }) =>
    Object.fromEntries(
      following.get().map(({ project, preset = "", epoch }) => [project, { preset, epoch }]),
    ),
});

const thread = tag<string>({ label: "rack.thread" });

/** The preset that its project moved to after this thread started. None: the thread goes on. */
export const endedBy = resource({
  label: "rack.endedBy",
  config: { thread: thread.required },
  depends: ({ thread }) => ({
    state: board.threads.of({ id: thread }),
    following: board.following,
  }),
  factory: ({ state, following }) => {
    const { project = "", epoch = 0 } = state.get() ?? {};
    const now = following.get().find((one) => one.project === project);
    return now && now.epoch > epoch ? now.preset : undefined;
  },
});

export const rack = capsule({
  label: "rack",
  exports: {
    view,
    show,
    save,
    select,
    plan,
    migrate,
    project,
    showProject,
    instruct,
    forgetMemory,
  },
});
