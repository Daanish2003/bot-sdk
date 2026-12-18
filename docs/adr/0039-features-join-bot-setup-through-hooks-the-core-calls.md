---
Status: accepted, amended by ADR 0041 (the hooks stay as internal boundaries, not a public interface)
---

# Features join Bot setup through hooks the core calls

Bot setup (map #1421, decided in #1432) lets a user template and delete a Bot, and part of what a Bot has belongs to optional features, such as its Skills and its Connection choice. Features never call each other or add columns to core tables (ADR 0029), and the core must not learn where a feature keeps its things. So `defineFeature` gains two public hooks, not yet built:

- **Setup:** capture a Bot's setup for a template, preview it, and apply it to a new Bot. A feature hands the core any files it captures, and the core keeps them in the blob store, so a template outlives its Bot and can be read while the Computer sleeps.
- **Delete a Bot:** remove what the feature holds for that Bot.

Third-party features join templates and deletion through the same hooks. The user's data export needs no new hook.

## Considered Options

- **The core handles Skills and the Connection choice itself:** less machinery, but it makes two optional features part of the core, and a third-party feature could never join a template.
- **Features keep their own templates:** no new hooks, but a template would be several pieces with no one place to preview, save or delete them.

## Consequences

- The hooks are public interface, versioned with the packages.
- The core owns template storage, including the bytes of a feature's files.
- Deleting a Bot's database rows happens at once; its folder on the Computer goes afterwards in a retried job, so a failure there never brings the Bot back.
