import { tag } from "@tinkered/core";

/** After a restore: no thread gives a lease until then, because an agent can still work with one that
 * the backup does not know. The next leases start above this number. */
export const sinceTag = tag<{ readonly until: number; readonly above: number }>({
  label: "harness.since",
  default: { until: 0, above: 0 },
});
