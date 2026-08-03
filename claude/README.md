# Code cleanup workflow (lean)

Drive Claude or Claude Code to review your existing STM32F412 code, find what's
not professional/standard, and clean it up — one file at a time, no behavior
changes, no project restructuring.

## Files

- `CLAUDE.md` — the standard + rules. The centerpiece. Read it first.
- `.clang-format` — formatting style for your files.
- `scripts/check.sh` — report-only scan (cppcheck + MISRA + format drift).
- `.cppcheck/suppressions.txt` — minimal analysis-noise suppressions.
- `.claude/commands/review.md` — `/review <file>`: report issues, no edits.
- `.claude/commands/cleanup.md` — `/cleanup <file>`: apply safe fixes, verify.

## Install (once)

1. Copy `CLAUDE.md`, `.clang-format`, `scripts/`, `.cppcheck/`, and `.claude/`
   into your repo root.
2. Edit `scripts/check.sh` — set `DEFINES` and `INCLUDES` to match what CubeIDE
   passes your compiler, and confirm the `Core/Src`/`Core/Inc` paths.
3. `chmod +x scripts/check.sh`.
4. Install tools: `cppcheck` (>= 2.11) and `clang-format` (>= 15).

## The loop (per file)

1. **See the issues:** `./scripts/check.sh Core/Src/foo.c`
2. **Understand them:** in Claude Code, `/review Core/Src/foo.c`
   — get a findings list split into "safe cleanup" vs "needs a decision".
3. **Fix the safe ones:** `/cleanup Core/Src/foo.c`
   — it edits, reformats, re-checks, and shows you the diff.
4. **You review the diff and commit.** Cleanup commits stay separate from any
   functional change.
5. Move to the next file.

Run `/review` across a few files first to build trust before letting `/cleanup`
edit. Start with your smallest, most self-contained file.

## Using plain Claude (chat) instead

Same idea without the terminal: create a Project, paste `CLAUDE.md` as project
knowledge, paste one file, and ask it to review against the standard. Apply the
safe fixes it suggests yourself. Slower, but no setup — good for spot checks.

## Class C reminders

- Cleanup never changes behavior. Suspected bugs are reported, not fixed here.
- You review and commit every diff; the agent does the churn, you own the call.
- Keep cleanup commits separate and auditable.
