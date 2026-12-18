---
Status: accepted; amended by ADR 0043 (a Bot may edit other Bots' Instructions behind a switch)
---

# A Bot's Instructions are database text it cannot edit

Bot setup (map #1421, decided in #1422) gives each Bot **Instructions**, written by the user. A Bot's Memory and Skills, and the user's Knowledge, are plain files on the Computer (ADR 0022, ADR 0025), which Bots write with their ordinary file tools and shell. Instructions are the exception: they are plain text in the database, at most 8,000 characters, because only the user may change them and a file on the Computer cannot promise that. It also lets a Host with no Computer offer them.

- **No write path for a Bot.** It has no tool to edit or propose its Instructions.
- **Taking effect.** An edit applies from the Bot's next Turn: the newest message carries the new text in full, marked as replacing the old. It is not one of the Change notes, which are framed as facts and not instructions. The Prompt start stays frozen until the next Summary.
- **Rank.** The SDK's fixed rules come first, then the user's latest Message (a Routine's prompt ranks like it for its run), then Instructions, then Skills and Memory.
- **Not permission.** Auto-review never reads them, even to restrict a call. What must be enforced belongs in a Custom Rule.

## Considered Options

- **A file in the Bot's directory, like its Skills:** consistent with Memory, Skills and Knowledge, but the Bot, or text that talked it into running a command, could rewrite its own Instructions.
- **Let Auto-review read restrictive Instructions:** "never email clients" would be enforced where it is written, but the reviewer would have to tell restriction from permission in free text, and Custom Rules already do that job.
- **Rebuild the Prompt start on every edit:** one place holds the current text, but it breaks the rule that the Prompt start holds still until the next Summary.

## Consequences

- A Bot cannot learn a preference into its Instructions; that stays in Memory and Skills.
- A restriction written only in Instructions is guidance, so the screen where they are written must say so.
- Until the next Summary the model sees the old text in the Prompt start and the new text later, and must follow the later one.
