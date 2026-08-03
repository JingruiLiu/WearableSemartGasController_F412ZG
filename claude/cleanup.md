---
description: Apply SAFE, behavior-preserving cleanup to one file, then verify.
---

You are applying **behavior-preserving cleanup** to a single file. Follow the
rules in `CLAUDE.md`, especially THE ONE RULE: do not change runtime behavior.

Target: $ARGUMENTS
(Exactly one file. If none given, ask. Never batch multiple files in one run —
one file, one reviewable diff.)

Steps:
1. Run `./scripts/check.sh $ARGUMENTS` and read the findings.
2. Apply ONLY the safe, behavior-preserving fixes from the standard:
   formatting, braces, `static`/`const`/`volatile` qualifiers, header hygiene,
   naming consistency, removing dead code, replacing magic numbers with named
   constants, adding `default:` cases, checking ignored return values (add an
   explicit check or a `// intentionally ignored: <reason>` comment — do NOT
   invent error handling that changes flow).
3. Do NOT: change logic, alter control flow in a way that affects behavior,
   add abstractions, touch vendor code, or fix suspected bugs. If you find one,
   leave it and list it at the end for human review.
4. Run `clang-format -i $ARGUMENTS`.
5. Re-run `./scripts/check.sh $ARGUMENTS` to confirm findings are resolved and
   nothing new appeared. Report before/after.
6. Show me the full diff and a short summary. **Do not commit** — I review and
   commit each file myself.

At the end, list anything you deliberately left for human decision.
