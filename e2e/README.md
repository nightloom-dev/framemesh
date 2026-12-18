# e2e

One file per scenario from `docs/spec/ACCEPTANCE.md`: `ac-<n>.spec.*`. Read-only for workers:
the lead writes the scenarios when planning a milestone; the worker makes them pass.
Beyond the acceptance scenarios: `probe-m0` (browser platform probes) and `job-link` (link `/app/renders/<id>` to
an unknown job and an invalid id — DOM behaviour that unit tests cannot cover, ADR-0007).
