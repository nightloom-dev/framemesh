# e2e

Playwright scenarios, one file per acceptance scenario: `ac-<n>.spec.ts`. Scenarios that need a live stand run only
with `E2E_BASE_URL` set (`live.ts`); the rest use the built Studio and the fake coordinator (`fake-coordinator.ts`).
Beyond the acceptance scenarios: `platform-probes` (browser platform probes) and `job-link` (link `/studio/<id>` to
an unknown job and an invalid id — DOM behaviour that unit tests cannot cover, ADR-0007).
