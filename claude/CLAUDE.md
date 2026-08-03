# CLAUDE.md — project context and coding standard

This file is read automatically by Claude Code at the start of every session,
and you can paste it into a Claude Project for chat use. It defines what
"professional and standard" means for THIS project, and the rules for a
cleanup pass.

## Project

- MCU: STM32F412 (Cortex-M4F), STM32CubeIDE, ST HAL.
- Structure: bare-metal superloop. Application code lives in `Core/Src` and
  `Core/Inc` alongside the originally-generated files. CubeMX is NOT used to
  regenerate anything, so these files are owned by us and safe to edit.
- Criticality: medical device, IEC 62304 **Class C**. Treat every change as
  reviewable and consequential.

## THE ONE RULE for a cleanup pass

**A cleanup change must not alter runtime behavior.** This pass is about making
existing, working code clean, readable, and standard — not about fixing bugs or
changing logic. If something looks like a real bug or a behavior change is
needed to make it correct, **STOP and report it as a finding** — do not fix it
silently in the same pass. Bug fixes are separate, separately-reviewed changes.

If you cannot make a change without risking behavior (e.g. a `-Wconversion`
finding that hints at a real truncation), report it instead of guessing.

## Scope: what you may and may not touch

- **Edit:** our application files under `Core/Src` and `Core/Inc`.
- **Never edit:** `Drivers/` (HAL/CMSIS), `Core/Startup/`,
  `system_stm32f4xx.c`, linker scripts, or any HAL source. These are vendor
  code; leave them alone.
- Do not rename files or change the build/project structure.
- Prefer many small, focused commits over one large one. Each commit should be
  a single kind of change (e.g. "add braces + format `sensor.c`") so diffs
  stay auditable.

## What "professional / standard" means here

When reviewing, check for (roughly in priority order):

1. **Return values checked.** Every `HAL_*` call and every fallible function
   returns a status — it must be checked or explicitly, deliberately ignored
   with a comment saying why.
2. **No implicit narrowing / signedness mixing.** Make conversions explicit and
   intentional; flag any that look like real truncation (do not just cast).
3. **`volatile` on anything shared with an ISR;** correct qualifier discipline.
4. **`static` on every file-local function and variable;** minimal linkage.
5. **`const`-correctness** on pointers and read-only parameters.
6. **No magic numbers.** Named constants/`enum`s with units in the name where
   relevant (e.g. `TIMEOUT_MS`).
7. **Braces on every control statement;** no single-line bodies.
8. **`default` on every `switch`;** handle every enum case.
9. **Header hygiene.** Include guards, minimal includes, declarations match
   definitions, no implicit prototypes.
10. **No dead code / commented-out blocks / unused variables or includes.**
11. **Functions do one thing** and are reasonably short; deep nesting reduced
    with early returns where it does not change behavior.
12. **Naming** consistent and descriptive; consistent with the file's existing
    convention (don't churn a whole file's naming style unasked).
13. **Doxygen-style comments** on public functions: purpose, params, return,
    units/ranges. Remove comments that just restate the code.
14. **MISRA C:2012 alignment** for the above where practical.

Do NOT introduce: dynamic allocation, new abstractions, new dependencies, or
architectural changes. This is tidying, not redesign.

## How to check

Run `./scripts/check.sh` to get compiler-style static-analysis and MISRA
findings plus a formatting report over our files only. Use its output to guide
the review; re-run after edits to confirm findings are resolved and nothing new
appeared.

## Compiler warnings (set once in CubeIDE)

In Project > Properties > C/C++ Build > Settings > MCU GCC Compiler, enable at
least: `-Wall -Wextra -Wshadow -Wdouble-promotion -Wconversion -Wsign-conversion
-Wswitch-default -Wswitch-enum -Wundef -Wpointer-arith -Wstrict-prototypes
-Wmissing-prototypes`. Add `-Werror` only after the code is already clean.
Leave the `Drivers/` folder on relaxed warnings (per-folder override).
