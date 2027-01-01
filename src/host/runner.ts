import type { ChildProcessWithoutNullStreams } from "node:child_process";

import type { Operation } from "@tinkered/core";

// What a runner can do. A runner gives each run a closed place on this machine, made from an image:
// Docker makes a container, bubblewrap a sandbox. The rest of the host knows only these words.

/** Two folders that a run sees as one. It reads `base`, and what it writes goes into `files`. */
export type Layers = {
  readonly base: string;
  readonly files: string;
  /** Linux needs it for its own work. It is on the same disk. */
  readonly work: string;
};

/** What a run sees as /work. */
export type Work = string | Layers;

/** A program in a place of its own. */
export type Launch = {
  readonly name: string;
  readonly image: string;
  /** `from:to` or `from:to:ro`. */
  readonly mounts: readonly string[];
  readonly work: Work;
  readonly env: Readonly<Record<string, string>>;
  readonly command: readonly string[];
};

/** The image is here, and nothing of an earlier server runs. */
export type Ready = Operation.Handle<Promise<void>, { image: string }>;

/** Only after `ready`. */
export type Start = Operation.Handle<ChildProcessWithoutNullStreams, { launch: Launch }>;

/** Asks the program to end, and waits until all that ran there is gone. */
export type End = Operation.Handle<
  Promise<void>,
  { name: string; child: ChildProcessWithoutNullStreams }
>;

/** A short script in a place of its own. It answers what it writes. */
export type Once = Operation.Handle<
  Promise<string>,
  {
    image: string;
    /** With `looks`, it cannot write there. */
    work?: Work | undefined;
    looks?: boolean | undefined;
    mounts: string[];
    script: string;
    args: string[];
    env?: Record<string, string> | undefined;
    limit?: number | undefined;
    fault?: string | undefined;
    until?: AbortSignal | undefined;
  }
>;

/** A short script ends in this time, or it fails. */
export const SHORT = 120_000;

/** A program gets this time to end by itself. Less than the time that the lease leaves. */
export const GRACE = 5000;

/** So many programs can run in one place. */
export const MOST = 4096;
