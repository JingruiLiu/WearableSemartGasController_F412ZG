#!/usr/bin/env bash
#
# check.sh — one command to find non-standard code in OUR files.
# Runs cppcheck (+ MISRA C:2012) and a clang-format drift report over
# Core/Src and Core/Inc, excluding vendor code.
#
# Report-only by default: it never edits anything. Pass file paths to narrow
# the scan to specific files:
#     ./scripts/check.sh                 # scan all of Core/Src + Core/Inc
#     ./scripts/check.sh Core/Src/sensor.c
#
# Requires: cppcheck >= 2.11, clang-format >= 15.

set -uo pipefail
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

# --- Edit these to match your project --------------------------------------
DEFINES="${DEFINES:--DSTM32F412Rx -DUSE_HAL_DRIVER}"
INCLUDES="${INCLUDES:--ICore/Inc -IDrivers/STM32F4xx_HAL_Driver/Inc -IDrivers/CMSIS/Include}"
# ---------------------------------------------------------------------------

# Targets: explicit args, or default to our source/header dirs.
if [ "$#" -gt 0 ]; then
  TARGETS=("$@")
else
  TARGETS=(Core/Src Core/Inc)
fi

echo "==================================================================="
echo " clang-format drift (our files)"
echo "==================================================================="
mapfile -t FMT_FILES < <(find "${TARGETS[@]}" -type f \( -name '*.c' -o -name '*.h' \) 2>/dev/null \
  | grep -Ev '(Startup/|system_stm32f4xx\.c$)')
if [ "${#FMT_FILES[@]}" -gt 0 ]; then
  clang-format --dry-run "${FMT_FILES[@]}" 2>&1 || true
else
  echo "(no files found)"
fi

echo
echo "==================================================================="
echo " cppcheck + MISRA C:2012 (our files)"
echo "==================================================================="
cppcheck \
  --enable=warning,style,performance,portability \
  --addon=misra \
  --std=c11 --language=c \
  --platform=arm32-wchar_t2 \
  --inline-suppr \
  --suppressions-list=.cppcheck/suppressions.txt \
  --inconclusive \
  -i Drivers -i Core/Startup \
  ${DEFINES} ${INCLUDES} \
  "${TARGETS[@]}"

echo
echo "Done. This script reports only — it changes nothing."
echo "Feed the findings above to Claude Code with /review or /cleanup."
