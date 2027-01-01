import { capsule } from "@tinkered/core";

import { api, board } from "./contract";

/** What a page reads and asks. The server serves both, and the browser calls them. */
export const page = capsule({ label: "page", exports: { board, api } });
