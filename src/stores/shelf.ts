import { copyFile, mkdir, readdir, rename, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

import { capsule, resource, tag } from "@tinkered/core";

import type { Objects } from "./slots";

// `objects` in a folder that all servers see, such as one on NFS.

const dir = tag<string>({ label: "shelf.dir" });

const objects = resource({
  label: "shelf.objects",
  depends: { dir: dir.required },
  factory: ({ dir }, { random }): Objects => ({
    put: async ({ name, file }) => {
      const half = join(dir, `.${random.uuid()}`);
      const place = join(dir, name);
      await mkdir(dirname(place), { recursive: true, mode: 0o700 });

      await copyFile(file, half);
      await rename(half, place);
    },
    get: ({ name, file }) => copyFile(join(dir, name), file),
    list: async (start) => {
      const at = join(dir, dirname(`${start}-`));
      // No folder yet: nothing is there.
      const all = await readdir(at, { recursive: true, withFileTypes: true }).catch(() => []);
      return all
        .filter((one) => one.isFile() && !one.name.startsWith("."))
        .map((one) => relative(dir, join(one.parentPath, one.name)))
        .filter((name) => name.startsWith(start));
    },
    drop: (name) => rm(join(dir, name), { force: true }),
  }),
});

export const shelf = capsule({
  label: "shelf",
  config: { dir: dir.required },
  exports: { objects },
});
