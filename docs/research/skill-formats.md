# Skill formats we could import

Research for [#1427](https://github.com/Daanish2003/bot-sdk/issues/1427) (child of map [#1421](https://github.com/Daanish2003/bot-sdk/issues/1421)). Researched 2026-12-08. Code read at `61847cff`. Facts only: which sources to support, and how to trust an import, are the owner's decisions.

## Question

What public format do Skills use elsewhere (the Agent Skills / `SKILL.md` standard and the main tools that adopt it), and where does ours differ: frontmatter fields, name and description limits, extra files and scripts in the folder, and how people distribute them?

## Short answer

- There is one public format: [Agent Skills][spec]. A Skill is a folder with `SKILL.md` (YAML frontmatter and Markdown), plus any other files. Claude, Codex, GitHub Copilot / VS Code, Cursor's docs and Gemini CLI all use that folder shape.
- Our layout is that shape, but our check is stricter on `description` and our parser is not a YAML parser. **None of 566 published Skills we tested passes our check** (see [Test against published Skills](#test-against-published-skills)). Every one lacks the "Use this when" prefix, and 354 are over 200 characters.
- Imported folders often carry more than `SKILL.md`: 271 of the 566 do, 84 include script files and 38 include binary files. Our API and UI read and write only `SKILL.md`.
- There is no single package format or registry. People share Skills as folders in git repositories, zip uploads, plugins in marketplaces, and through installer CLIs.

## The standard

From the [specification][spec]:

| Field           | Required | Constraint                                                                                                  |
| --------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `name`          | Yes      | 1-64 characters; lowercase letters, digits, `-`; no leading, trailing or double `-`; equals the folder name |
| `description`   | Yes      | 1-1024 characters; what the Skill does and when to use it                                                   |
| `license`       | No       | License name or a bundled license file                                                                      |
| `compatibility` | No       | Up to 500 characters; environment needs (product, packages, network)                                        |
| `metadata`      | No       | Map of string keys to string values                                                                         |
| `allowed-tools` | No       | Space-separated tools pre-approved to run; marked experimental                                              |

- Any files may sit beside `SKILL.md`. `scripts/`, `references/` and `assets/` are conventions. Script languages depend on the agent.
- Other files are referenced by paths relative to the Skill's root.
- Loading is progressive: `name` and `description` at start, the body when the Skill is used (under 5,000 tokens and 500 lines recommended), other files when needed.
- The spec says nothing about where Skills live, packaging, versioning, signing or a registry. The project's [client guide][client] calls `.agents/skills/` a widely adopted convention, not a requirement.
- The reference validator [`skills-ref`][validator] parses real YAML and **rejects** any field outside the six above. It accepts Unicode letters in `name`.
- The [client guide][client] advises the opposite for agents that load Skills: be lenient. Load with a warning when `name` is too long or differs from the folder; skip only when `description` is missing or the YAML can't be parsed.

## How the main tools differ from the standard

| Tool                                                             | Fields beyond or against the spec                                                                                                                                                                                                               | Limits                                                                                                                                    | Where Skills live                                                                             |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Claude Code ([docs][cc])                                         | All fields optional. Adds `when_to_use`, `argument-hint`, `arguments`, `disable-model-invocation`, `user-invocable`, `disallowed-tools`, `model`, `effort`, `context`, `agent`, `background`, `hooks`, `paths`, `shell`. Ignores unknown fields | `description` + `when_to_use` cut at 1,536 characters in the listing                                                                      | `.claude/skills/`, `~/.claude/skills/`, plugins, managed settings, claude.ai sync             |
| Claude API ([docs][api], [upload guide][upload])                 | Packaging and upload accept only the six spec fields ([Claude Code docs][cc])                                                                                                                                                                   | `name` 64, no `anthropic`/`claude`, no XML tags; `description` 1,024, no XML tags; upload under 30 MB uncompressed; 20 Skills per request | Uploaded per workspace                                                                        |
| claude.ai ([help article][help])                                 | Optional `dependencies` field                                                                                                                                                                                                                   | The article says `description` is **200** characters at most, unlike the spec's and API docs' 1,024                                       | Zip upload per user                                                                           |
| Codex ([docs][codex])                                            | `name` and `description` required. Extra settings sit in a separate `agents/openai.yaml` (UI metadata, `allow_implicit_invocation`, tool dependencies)                                                                                          | No character limits stated; the Skills list gets 2% of the context window, or 8,000 characters if unknown                                 | `.agents/skills/` (repo), `$HOME/.agents/skills`, `/etc/codex/skills`, bundled                |
| GitHub Copilot ([docs][copilot]) / VS Code ([reference][vscode]) | `license`, `allowed-tools`, `argument-hint`, `user-invocable`, `disable-model-invocation`, `context` (experimental)                                                                                                                             | VS Code: `name` 64, `description` 1,024                                                                                                   | `.github/skills`, `.claude/skills`, `.agents/skills`; `~/.copilot/skills`, `~/.agents/skills` |
| Cursor ([docs][cursor])                                          | `paths`, `disable-model-invocation`, `color`                                                                                                                                                                                                    | No numeric limits stated                                                                                                                  | `.agents/skills/`, `.cursor/skills/`, and the same under `~`                                  |
| Gemini CLI ([docs][gemini])                                      | Page gives no field list                                                                                                                                                                                                                        | Not stated                                                                                                                                | `.gemini/skills/` or `.agents/skills/`, workspace and user                                    |

`cursor.com/docs/skills` now redirects to `docs.grok.com`, and the page there is branded Grok Build; it uses `.cursor/` paths but does not call itself Cursor.

Some Skill content only works in the tool it was written for. In Claude Code, `` !`command` `` blocks run a shell command before the model sees the Skill, `$ARGUMENTS` and `${CLAUDE_SKILL_DIR}` are substituted, and `hooks` and `allowed-tools` change what runs without asking ([docs][cc]).

## Our format

From [`skill-files.ts`](../../packages/botsdk/bot/src/bot/skill-files.ts), [`skills.ts`](../../packages/botsdk/skills/src/server/skills.ts), [`manage.ts`](../../packages/botsdk/skills/src/server/manage.ts), [#707](https://github.com/Daanish2003/bot-sdk/issues/707) and spec [#713](https://github.com/Daanish2003/bot-sdk/issues/713).

| Point                          | Agent Skills                      | Ours                                                                                 |
| ------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------ |
| Location                       | Not specified                     | `/home/user/bots/<botId>/skills/<name>/SKILL.md`, per Bot                            |
| `name` characters              | No leading, trailing or `--`      | `^[a-z0-9-]+$`, so `-a--b-` passes                                                   |
| `name` length and folder match | 64; must match                    | Same                                                                                 |
| `description` length           | 1-1024                            | 1-200                                                                                |
| `description` wording          | Free                              | Must start with exactly `Use this when`                                              |
| Other fields                   | Four optional ones                | Not required, not read, not rejected                                                 |
| Frontmatter parsing            | YAML                              | One `key: value` per line; outer quotes stripped; indented lines skipped             |
| Body                           | Free                              | Free; the Skills prompt teaches `## Inputs`, `## Steps`, `## How to check`           |
| Extra files                    | Allowed                           | Allowed (#707: "no layout is enforced"), but only `SKILL.md` is listed, read, edited |
| A Skill that fails the check   | Client guide: usually load anyway | Listed as `(not usable: <reason>)`; still saved                                      |
| Skills list budget             | Not specified                     | 8,000 characters, then a count of the rest                                           |

Details that matter for an import:

- **Multi-line descriptions.** With `description: >` or `|`, the parsed value is the marker itself, so the check fails. With a plain value continued on a second line, only the first line is kept and the check can pass with a cut description. Both were run against `problemOf`.
- **Relative paths.** The file tools resolve a relative path against the Bot's folder, `/home/user/bots/<botId>` ([`bot-folder.ts`](../../packages/botsdk/bot/src/bot/conversation/bot-folder.ts)), not the Skill's folder. The Skills prompt does not say to resolve `scripts/...` against the Skill's folder.
- **Tool-specific features** are not implemented: the Bot reads the file as text, so `` !`command` `` blocks and `$ARGUMENTS` stay literal, and `allowed-tools`, `hooks` and `disable-model-invocation` have no effect.
- **Writing files.** `skills.save` writes one `SKILL.md` from a string. The Computer's `writeFile` takes a string or bytes and has no file-mode argument ([`provider.ts`](../../packages/botsdk/bot/src/computer/provider.ts)). `skills.remove` deletes the whole folder.
- **Backup.** `bots/` and `shared/` are synced as one archive capped at 100 MB compressed; a bigger archive is skipped and the last one stays ([`computer/plugin.ts`](../../packages/botsdk/bot/src/computer/plugin.ts)).
- **Helpers** can't read a Bot's Skills; the Bot must put the steps in the task text.

## Test against published Skills

We ran our `problemOf` unchanged on every `SKILL.md` in four public repositories, using the folder name as it is in the repository.

| Repository (commit)                                                                                                   | Skills | Pass our check | Name valid and equal to folder | Over 200 characters | Block-scalar description | Extra files | With script files | With binary files |
| --------------------------------------------------------------------------------------------------------------------- | ------ | -------------- | ------------------------------ | ------------------- | ------------------------ | ----------- | ----------------- | ----------------- |
| [anthropics/skills](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0)               | 20     | 0              | 19                             | 16                  | 3                        | 18          | 11                | 3                 |
| [openai/skills](https://github.com/openai/skills/tree/49f948faa9258a0c61caceaf225e179651397431) (deprecated)          | 44     | 0              | 44                             | 32                  | 0                        | 44          | 22                | 34                |
| [github/awesome-copilot](https://github.com/github/awesome-copilot/tree/ddc1b0bf3722e2e08edf8178bf9a53b7b72f3268)     | 493    | 0              | 478                            | 301                 | 33                       | 203         | 50                | 1                 |
| [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills/tree/5a37a6329fbad3666c3207392a6a7c0110e92efb) | 9      | 0              | 5                              | 5                   | 0                        | 6           | 1                 | 0                 |

- The length column measures the value our parser reads, so block-scalar and multi-line descriptions are under-counted.
- None was over 1,024 characters by the same measure.
- "Script files" means `.py`, `.sh`, `.js`, `.mjs`, `.cjs`, `.ts` or `.ps1`. "Binary" means a file containing a NUL byte.
- The largest Skill folder was 5.55 MB; the most files in one was 312.
- Fields seen beyond `name` and `description`: `license`, `metadata`, `compatibility`, `allowed-tools`, `argument-hint`, `user-invocable`, `disable-model-invocation`, `context`, `authors`, `category`.

## How people distribute Skills

| Way                        | How it works                                                                                                                                                                                                                                      | Source                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Copy a folder or commit it | Into one of the directories above                                                                                                                                                                                                                 | [Claude Code][cc], [VS Code][vscodeuse]                                                                                                                |
| Zip upload                 | claude.ai takes a zip with the Skill folder at its root; the API takes a zip or files                                                                                                                                                             | [help][help], [upload guide][upload]                                                                                                                   |
| `.skill` file              | A zip made by Anthropic's `skill-creator` script                                                                                                                                                                                                  | [`package_skill.py`](https://github.com/anthropics/skills/blob/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/skill-creator/scripts/package_skill.py) |
| Plugins and marketplaces   | A git repository (or directory) with `.claude-plugin/marketplace.json` lists plugins that hold `skills/`; sources include GitHub, git, zip, npm; git sources can pin `ref` or `sha`. Codex and Cursor point to their own plugins for distribution | [Claude marketplaces][market], [Codex][codex], [Cursor][cursor]                                                                                        |
| Codex installer            | `$skill-installer <name or GitHub URL>`                                                                                                                                                                                                           | [openai/skills README](https://github.com/openai/skills/blob/49f948faa9258a0c61caceaf225e179651397431/README.md)                                       |
| `gh skill` (preview)       | `search`, `preview`, `install OWNER/REPO SKILL`, `update`, `publish`; pins to a tag or commit; writes `metadata.github-*` source tracking into the installed frontmatter; `publish` makes a GitHub release                                        | `gh skill --help`, [Copilot how-to][copilotadd]                                                                                                        |
| Gemini CLI                 | `gemini skills install <git URL>`, with `--path` for a subfolder                                                                                                                                                                                  | [docs][gemini]                                                                                                                                         |
| `skills` CLI (Vercel)      | `npx skills add owner/repo`; directory at skills.sh; lock file with a content hash and commit                                                                                                                                                     | [README](https://github.com/vercel-labs/skills#readme)                                                                                                 |

## What vendors say about trust

- Anthropic: use Skills only from trusted sources, audit every bundled file, treat installing one like installing software; Skills that fetch external URLs are a particular risk ([docs][api]).
- GitHub: "Skills are not verified by GitHub and may contain prompt injections"; preview before installing, and pre-approve `shell`/`bash` only after reviewing the scripts ([how-to][copilotadd]).
- Gemini CLI asks for consent at install and again when a Skill is activated ([docs][gemini]).
- The client guide suggests gating Skills that come from an untrusted project folder ([guide][client]).

What already holds here: a Skill is never permission to act ([`CONTEXT.md`](../../CONTEXT.md)), and every shell command is checked by Auto-review. Auto-review is shown the user's Messages, what started the Turn and the call itself ([`review.ts`](../../packages/botsdk/bot/src/bot/safety/review.ts)), so for a call such as `python scripts/x.py` it sees the command, not the script's contents. The Skills prompt's rule "Save Skills only from what the user said or showed" covers what a Bot writes; nothing found in the code records where a Skill came from.

## Not checked

- The full list of adopters: the [client showcase](https://agentskills.io/clients) renders no entries as text.
- Behaviour in the tools themselves; the tool table is from their documentation, and no tool was installed or run for this.
- ClawHub, Hermes and other agents' own registries ([#705](https://github.com/Daanish2003/bot-sdk/issues/705) covers how some of them store and load Skills).

[spec]: https://agentskills.io/specification
[client]: https://agentskills.io/client-implementation/adding-skills-support
[validator]: https://github.com/agentskills/agentskills/blob/83021e2be457a9b6679148719c1f6074f0ad975e/skills-ref/src/skills_ref/validator.py
[cc]: https://code.claude.com/docs/en/skills
[api]: https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview
[upload]: https://platform.claude.com/docs/en/build-with-claude/skills-guide
[help]: https://support.claude.com/en/articles/12512198-creating-custom-skills
[codex]: https://learn.chatgpt.com/docs/build-skills
[copilot]: https://docs.github.com/en/copilot/concepts/agents/about-agent-skills
[copilotadd]: https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/add-skills
[vscode]: https://code.visualstudio.com/docs/agents/reference/agent-skills-reference
[vscodeuse]: https://code.visualstudio.com/docs/copilot/customization/agent-skills
[cursor]: https://docs.grok.com/build/agents-window/skills
[gemini]: https://geminicli.com/docs/cli/skills/
[market]: https://code.claude.com/docs/en/plugin-marketplaces
