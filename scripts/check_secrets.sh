#!/usr/bin/env bash
# The secret gate (AC-003): no key-like value in the tracked files or in the built package.
# Exit 1 and print the file and pattern name (never the value) when one is found.
set -euo pipefail
cd "$(dirname "$0")/.."

patterns=(
  'tvly-(dev|prod)-[A-Za-z0-9]{16,}'
  'sk-[A-Za-z0-9_-]{20,}'
  'nebius[A-Za-z0-9_-]*[=:] *[A-Za-z0-9._-]{24,}'
  'Bearer [A-Za-z0-9._-]{24,}'
  'gh[pousr]_[A-Za-z0-9]{30,}'
  'AKIA[0-9A-Z]{16}'
  '-----BEGIN [A-Z ]*PRIVATE KEY-----'
)

targets=()
while IFS= read -r file; do targets+=("$file"); done < <(git ls-files)
if [ -d dist/importable-package ]; then
  while IFS= read -r file; do targets+=("$file"); done < <(find dist/importable-package -type f)
fi

found=0
for pattern in "${patterns[@]}"; do
  if matches=$(grep -lE -- "$pattern" "${targets[@]}" 2>/dev/null); then
    while IFS= read -r file; do
      echo "secret-like value in ${file} (pattern: ${pattern%%[*)*}...)"
    done <<<"$matches"
    found=1
  fi
done
if [ "$found" -ne 0 ]; then exit 1; fi
echo "No secret-like value in ${#targets[@]} files."
