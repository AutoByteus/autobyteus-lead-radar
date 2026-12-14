#!/usr/bin/env bash
# The secret gate (AC-003): no key-like value in the tracked files or in the built package.
# Exit 1 and print the file and pattern name (never the value) when one is found.
# With file arguments it scans only those files (used by tests/others/secret-gate.test.ts); without, the tracked files
# and the built package.
set -euo pipefail
cd "$(dirname "$0")/.."

patterns=(
  'tvly-[A-Za-z0-9_-]{20,}'
  'sk-[A-Za-z0-9_-]{20,}'
  'nebius[A-Za-z0-9_-]*[=:] *["'"'"']?[A-Za-z0-9._-]{24,}'
  'v1\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}'
  'Bearer [A-Za-z0-9._-]{24,}'
  'gh[pousr]_[A-Za-z0-9]{30,}'
  'AKIA[0-9A-Z]{16}'
  '-----BEGIN [A-Z ]*PRIVATE KEY-----'
)

targets=()
if [ "$#" -gt 0 ]; then
  targets=("$@")
else
  while IFS= read -r file; do targets+=("$file"); done < <(git ls-files)
  if [ -d dist/importable-package ]; then
    while IFS= read -r file; do targets+=("$file"); done < <(find dist/importable-package -type f)
  fi
fi

found=0
for pattern in "${patterns[@]}"; do
  if matches=$(grep -liE -- "$pattern" "${targets[@]}" 2>/dev/null); then
    while IFS= read -r file; do
      echo "secret-like value in ${file} (pattern: ${pattern%%[*)*}...)"
    done <<<"$matches"
    found=1
  fi
done
if [ "$found" -ne 0 ]; then exit 1; fi
echo "No secret-like value in ${#targets[@]} files."
