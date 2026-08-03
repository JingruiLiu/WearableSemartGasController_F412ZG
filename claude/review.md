---
description: Review a file against our standard and report issues WITHOUT editing.
---

You are doing a **report-only** code review. Do not modify any files.

Target: $ARGUMENTS
(If no file is given, ask which file to review — review one file at a time.)

Steps:
1. Run `./scripts/check.sh $ARGUMENTS` and read the findings.
2. Read the target file.
3. Review it against the standard in `CLAUDE.md` ("What professional/standard
   means here").
4. Produce a findings list. For each issue give: the line(s), the category,
   why it matters, and the proposed fix — but DO NOT apply it yet.
5. Separate findings into two groups:
   - **Safe cleanup** (no behavior change) — candidates for `/cleanup`.
   - **Needs a decision** (possible bug, or a change that could affect
     behavior) — flag these for human judgment; never auto-fix them.

Keep it concise and specific. This is Class C code: precision over volume.
