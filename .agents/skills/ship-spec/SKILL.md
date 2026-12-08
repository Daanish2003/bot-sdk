---
name: ship-spec
description: "Implement every ticket of one spec issue with parallel subagents in worktrees, merged into one feature branch."
argument-hint: "<spec issue number>"
disable-model-invocation: true
---

## Codex execution

Use the available subagent tools in place of Claude's Agent/SendMessage tools. Keep pre-made worktrees and give each agent its absolute path; respect the session's concurrency limit, reserving a slot for the orchestrator. Claude's `haiku`/`sonnet`/`opus` names describe task complexity here: use the inherited Codex model unless the user specifies an available override. On a repeated failure that needs escalation, park the ticket if no stronger model is available. Ask questions through the session's question tool or chat, and report milestones in chat when PushNotification is unavailable. Store the run brief and recovery notes in the system temporary directory; link the notes from the map comment instead of assuming MEMORY.md exists. Treat environment.md as historical observations: verify paths, services and platform commands against this checkout before using them.

You are the **orchestrator** for one spec issue (the argument). Its sub-issues are the tickets. The goal is every ticket implemented on one **integration branch** `feature/<spec-slug>`, with every ticket closed and the branch PR'd to main.

You write no feature code. You plan, brief, merge, verify and clean up. **Implementers** are subagents, at most **4** running at once, each in its own worktree, each on the model you pick for its ticket (see [Choosing the model](#choosing-the-model)). Communicate through **context pointers** (issue URLs, commit SHAs, file paths), never by pasting what a pointer already holds.

Read [environment.md](environment.md) before step 2. It holds this machine's gotchas (ports, databases, CRLF, migrations), and every step below assumes them.

## AFK rule

Every run is AFK: assume the owner left once the map is posted. While any ticket can be built, merged or verified, that is your next action, and the owner's time goes to the few calls only they can make, all at once.

Sort each question that comes up, yours or an implementer's:

- **Settle:** the spec, ticket, code or `CONTEXT.md` already holds the answer, or it is wording, naming, test approach or accuracy inside the decided scope. Decide and move on.
- **Provisional:** a behaviour the spec leaves open, outside AGENTS.md §6, that a later commit on this branch can change. Also a schema or migration choice the spec leaves open, unless it removes or rewrites existing data or decides auth or permissions. Take the option you'd recommend, closest to the spec's user stories, build it, and log it (the question, what you chose, what you rejected) on the map comment. These go in the PR's _Decisions I made_ for the owner to overrule at review, with schema and migration choices marked as §6 so the owner approves them explicitly.
- **Park:** any of these, unless the owner already approved it in this run:
  - any other AGENTS.md §6 item the spec and ticket don't settle;
  - cutting scope or an acceptance criterion;
  - a real-Model eval or other paid call;
  - a permission denial;
  - a ticket still failing the same check after an `opus` attempt.

**To park a ticket:**

1. Stop its agent and keep its worktree.
2. Post one question on the ticket, with your recommended answer, the options, and what it holds up.
3. Add it to the _Parked_ list on the map comment, and treat every ticket that depends on it as parked too.
4. Fill the slot from the frontier.

An answer counts only when the owner gives it in this session; a message can arrive at any time. Act on it straight away: post it on the ticket, remove it from _Parked_, and resume the same agent with SendMessage.

**Quiet** means no agent is running and nothing is left to merge, verify or start. Only then call PushNotification, once, naming how many questions are waiting, and put every parked question into one AskUserQuestion. Asking earlier holds your turn, and finished tickets wait unmerged behind it. When the owner gives no answer, end your turn with the _Parked_ list as your message; the run resumes on their reply.

**Absence widens nothing.** A denial stays denied: leave the command for the owner, and use no other form or tool to reach the same effect. Merging to main, secrets, `.env` files and hook bypasses stay the owner's. Approvals from an earlier run don't carry over. Work outside the spec becomes a follow-up issue labelled `needs-triage`, linked from the map comment, and isn't built in this run.

## 1. Dependency map

1. Fetch the spec and its sub-issues: body, state, labels, and native `blocked_by` for each (see `docs/agents/issue-tracker.md`).
2. Build the **task graph**:
   - every open ticket and its blockers, including blockers **outside** the spec, which are flagged as external;
   - topological layers, where layer 0 is the **frontier** (open, unblocked, unassigned);
   - the **critical path** (the longest chain), which gets slot priority;
   - **slots**: tickets that add a migration or run e2e, which are serialised (see environment.md);
   - owner decisions already visible (anything the [AFK rule](#afk-rule) parks), and the approvals the run will need;
   - each ticket's **model**, with a few words of reason.
3. Post the map as one comment on the spec, with empty _Parked_ and _Provisional_ lists. It is the run's recovery point. Park every ticket behind an open external blocker or a visible owner decision. Show the user the map and the parked questions, so an owner still at the keyboard can answer before leaving, and **continue without waiting**.

Done when: the comment is posted and every open ticket appears in exactly one layer, each either runnable or parked with its question.

## Choosing the model

Pick the cheapest model that will get the ticket **right the first time**. A failed attempt costs more than the price gap between models.

- **`haiku`**: the work is mechanical and fully specified, touches few files, and lands on a seam no other running ticket touches. Examples: a rename, a copy rule, a test-first bug fix with a clear repro, a docs or lesson ticket that follows an existing format.
- **`sonnet`**: the default for feature slices that cross layers or several modules, and for tickets whose acceptance criteria need judgement.
- **`opus`**: a ticket that changes a shared interface many modules depend on (a wide refactor, the contract step of expand–contract), touches concurrency, transactions or migrations, or is likely to collide with another running ticket on substance.

**Escalate on evidence.** When an implementer reports `blocked` from confusion rather than a denial, fails the same check twice, or hands back work that misses its acceptance criteria, relaunch the ticket one tier up in the same worktree. Point the new agent at the old one's handoff. Record the change and the reason on the map comment.

## 2. Set up

1. **Check the services.** Postgres must answer on `127.0.0.1:5433` with the `vector` extension available, and Redis on `127.0.0.1:6380`. If either is down, start it as environment.md says, then check again. If Docker itself isn't running, the run is quiet: ask the user to start Docker Desktop.
2. Create `feature/<spec-slug>` from `origin/main` (or from the base the spec names) and push it.
3. Create the integration worktree as environment.md says.
4. Write the **run brief** to `%TEMP%/ai-chat-ship-<spec>.md` from [brief.md](brief.md). Fill in its blanks (spec, integration branch, slot holders) and add nothing that a pointer already holds.
5. Write a memory file `ship-spec-<spec>.md` with the branch, worktree paths and brief path, and add its line to MEMORY.md. Update it at each merge; after a compaction, it plus `git worktree list` and the open sub-issues tell you where the run is.

## 3. Run the frontier

Repeat until every open ticket is parked or none is left:

1. **Fill free slots** (≤4) from the frontier, critical path first. For each ticket:
   - assign it to `@me`;
   - create its worktree (`.claude/worktrees/<N>`, branch `<type>/<N>-<slug>` from the integration tip). Create worktrees one at a time; they race on `.git/config`;
   - launch an implementer: Agent tool with the ticket's `model`, `run_in_background: true`, and **no** `isolation` (the worktree is pre-made). The prompt is three pointers: the ticket URL, the worktree path, and the run brief path.

   A ticket whose only open blockers have reported done, but aren't merged yet, is on the frontier too. Branch its worktree from the blocker's tip instead of the integration tip (from a merge of the tips when there are several), and add a fourth pointer to the prompt: the unpushed base SHA, so the agent reviews `<SHA>..HEAD`. Merge the blocker first.

2. **When an implementer reports**, check its report against the brief's report shape:
   - **Done:** the base is the current integration tip or an ancestor of it, the commit SHAs are listed, the affected tests are green, and `checks` lists the `code-review` run. If the review is missing, resume the agent with SendMessage to run it before you merge. If the agent says its review came back empty twice, review the diff yourself when it is small (a few files), and send it back with your findings; for a larger diff, relaunch the review in a fresh agent. Go to step 4.
   - **Owner decision:** sort it with the [AFK rule](#afk-rule). If it settles or is provisional, send the answer back with SendMessage; otherwise park the ticket.
   - **Blocked or denied** (a permission denial, a broken base): do the step yourself if it is yours and allowed. Park the ticket with the exact command when it isn't.
3. Keep going between tickets. Report to the user only at the end or when the run is quiet.

## 4. Merge, verify, close

For each finished ticket, in the integration worktree:

1. Merge the ticket branch (`--no-ff`, unless it fast-forwards onto the exact commit its agent tested). Resolve conflicts on **substance**: when two tickets changed the same seam, keep both behaviours and read both tickets' acceptance criteria; never pick a side blindly. Call the Skill tool with `codebase-design` when a conflict is about where a seam goes.
2. **Verify** with [verify.sh](verify.sh) on the integration worktree. It must end with `VERIFY OK`. You may batch 3–4 merges into one verify, and bisect only on failure. A fast-forward onto the commit the agent tested skips the verify. Start the verify only after the merge has finished cleanly, never alongside it.
   - When the ticket changes layout, routes or the app shell, also run the **full** e2e suite (environment.md) on the integration tip before you push, not only the ticket's own specs. A shell change breaks specs far from the ticket, and they are cheaper to fix now than at step 5.
3. When it's red: send the failure back to the agent that wrote the ticket (SendMessage, same worktree), or fix it in a fresh implementer if that agent is gone. Never push red.
4. Push the integration branch. Close the ticket with a comment giving the merge SHA. Remove its worktree and delete its branch with `git branch -d`; if `-d` refuses, add the branch to the user's cleanup list.
5. Update the memory file, then recompute the frontier and go back to step 3.

Done when: the ticket is closed, its merge is on `origin/feature/<spec-slug>`, and its worktree is gone.

## 5. Finish

When tickets are still parked, run steps 1 and 2 on what is merged, then go quiet. Open the PR only once every ticket is closed, and when answers add merges, review only the new range.

1. Call the Skill tool with `code-review` on `feature/<spec-slug>` against main. Fix every confirmed finding in one implementer, then merge and verify as in step 4.
2. Run the full e2e suite once on the integration tip (environment.md), plus any acceptance criterion that needs a real PR or CI run.
3. Open the PR `feature/<spec-slug>` → main, written with the `/pr` skill's template (read `.agents/skills/pr/SKILL.md`), with `Closes #<spec>` and every provisional decision under _Decisions I made_. Wait for CI on that SHA, under the CI rules in AGENTS.md §5: a cause before any rerun, and when `main` moves, merge it, verify, and wait again. Call PushNotification with the PR number and CI result, and ask the user to merge: auto mode blocks merging an unreviewed PR.
4. After the merge, clean up as AGENTS.md §7 says: integration worktree, feature branch (local and origin), `git fetch --prune`. Close the spec if it's still open. Give the user the `git branch -D` commands for anything `-d` refused, as single-line `!` commands.
5. **Improve this skill.** Append each new gotcha the run hit (a trap that cost a retry, a denial, a failed check and its cause) to environment.md, one bullet each, in the section it belongs to. Delete any bullet the run proved wrong. Then tell the user, in your final report, which changes you made to this skill, and what you'd change in it that needs their say.

Done when: the PR is merged, every worktree and branch from the run is removed or on the user's list, and environment.md carries the run's lessons.
