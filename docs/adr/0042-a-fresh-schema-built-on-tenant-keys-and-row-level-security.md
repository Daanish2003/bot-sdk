---
Status: accepted
---

# A fresh schema built on tenant keys, row-level security and encrypted content

Charted in Wayfinder [#1459](https://github.com/Daanish2003/bot-sdk/issues/1459) and decided in [#1479](https://github.com/Daanish2003/bot-sdk/issues/1479). Luna's database is redesigned for the product's domain (ADR 0041) and its process model (ADR 0040), with no data carried over from Bot SDK. The Drizzle and Postgres stack stays.

- **Fresh start.** All data in the three existing migration histories (the db package, the bot package and the memory package) is discarded, and dev databases are reset. One clean history replaces them.
- **Foundations first, then one migration per feature.** The baseline holds identity and sessions, tenancy (organization, space, member), keys and secrets, audit, and the run, event and job tables. Every other group (Bots, Conversations, Routines, Memory, Artifacts and Pages, Computers, Integrations and Skills, Approvals and spend, Channels, Voice, phone and meetings, Notifications and preferences, Billing and credits, Deployment) arrives as its own reviewed migration, so no migration is a speculative guess.
- **Tenant key and row-level security everywhere.** Every tenant table carries its tenant key, with `FORCE` row-level security on. The app runs as a non-owner runtime role. Worker and webhook work use a separate `luna_system` login, not a bypass setting. Migrations run under a separate owner role.
- **Content is encrypted at rest from the baseline.** Message, event, memory and page content is encrypted under per-space data keys, which are wiped when the space is deleted. Credentials stay under the keyring (ADR 0010). Retrofitting content encryption later would mean rewriting every row.
- **Deletion.** Deleting a Bot cascades. Artifacts and Pages stay with a null Bot. Deleting a space or an account is an asynchronous hard delete that wipes the data key. The audit log and billing journal never cascade.
- **Conventions.** One `public` schema (the `botsdk` schema goes), uuidv7 ids and `timestamptz` everywhere.
- **Messages.** The message tree (ADR 0001) stays, and each Conversation gains a monotonic `seq` for the event log's cursor. Edit, regenerate and shared-link branches depend on the tree.
- **Retention.** Thinking events are dropped when a run ends, other events are kept 30 days and job rows 14 days. Nothing is partitioned until measured. The numbers are the owner's to change.

## Considered Options

- **One baseline for the whole schema:** fewer migrations, but a very large, speculative first migration that nobody can review properly.
- **Encrypt credentials only:** simpler, but every later change to encrypt content would rewrite all rows.
- **Flat messages ordered only by `seq`:** simpler, but it would remove edit, regenerate and branch-sharing.

## Consequences

- Review each migration with the owner, because each is a gated schema decision.
- Search over encrypted content needs a design in the Memory and Conversation features, not a plain full-text index.
- Dropping the old histories removes Bot SDK's `bot_turn` and change-log tables; the run and event tables from ADR 0040 replace them.
