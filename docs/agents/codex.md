# Codex setup

Open Codex at the repository root. Shared instructions are in `AGENTS.md`, skills
are in `.agents/skills/`, and the four project MCP servers are configured in
`.codex/config.toml`. No global configuration changes are needed. Install project
dependencies with `pnpm install` before using the formatting and checking hooks.

Trust the repository and review/approve its hooks when Codex prompts. Project
configuration and hooks are subject to Codex's trust controls and any managed
policy. Restart Codex after changing the setup. Verify the servers with
`codex mcp list`; listing them confirms configuration, not server connectivity.

The project config sets auto-compaction at 200,000 active context tokens,
subject to the model's context limit. It also limits each tool result retained
in context to about 2,000 tokens. Save verbose check output to a temporary log
and read relevant ranges when the result is truncated.

Invoke repo workflows with `$workflow`, `$pr`, `$scout-architecture`, `$ship-spec`
or `$teach`. Their `agents/openai.yaml` files keep invocation manual. The Claude
copies remain in `.claude/skills/`. When updating a workflow, keep both copies in
sync while preserving agent-specific tool instructions.

`.codex/hooks.json` provides the Claude setup's corresponding checks:

- Before `apply_patch`: protect generated lockfiles and secret environment files,
  including every file in a multi-file patch and rename destinations.
- Before `Bash`: block the destructive git and deployment commands listed in
  `.codex/hooks/guard-bash.mjs`.
- After `apply_patch`: format surviving edited files and apply safe lint fixes.
- Before stopping with changed code: run `pnpm check-types` and lint changed files.

Hooks use the current checkout's root, including when invoked from a workspace
subdirectory or a git worktree. Shell writes can bypass patch protection and
formatting. These hooks supplement Codex's sandbox and approvals; they do not
reproduce Claude's permission configuration or prevent every way to edit a file.
The shared instructions in `AGENTS.md` still apply.

Configuration references: [Codex configuration](https://developers.openai.com/codex/config-reference),
[hooks](https://learn.chatgpt.com/docs/hooks), and
[skills](https://developers.openai.com/codex/skills).
