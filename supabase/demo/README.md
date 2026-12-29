# Demo account

A public "Try the demo" login with made-up data, for people exploring the
Hub (for example, from a resume). It never sees real accounts' data: every
table is private to its owner.

- Login: `demo.samos@example.com` / `try-samos-hub` (public on purpose; the
  database keeps visitors from changing it). The button is in
  `scripts/demo.js`, which also shows the "don't enter personal
  information" notice and turns off Spotify and Watch pairing for the demo.
- Guardrails and the starter data: `migrations/20261228000000_demo_account.sql`.
- Nightly reset at 08:00 UTC (3 AM Eastern): pg_cron runs
  `select private.demo_reset()`.

## One-time setup

1. Apply the migration.
2. `create-demo-user.sql` (SQL editor), then `select private.demo_reset();`
   to add the starter data.
3. `schedule-nightly-reset.sql`.
