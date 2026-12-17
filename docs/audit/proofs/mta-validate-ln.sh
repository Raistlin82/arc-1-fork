#!/usr/bin/env bash
# Proof: the CI job `mta-validate` (.github/workflows/test.yml) runs `npm ci --ignore-scripts` and then
# `ln -s "$mbt_dir/mbt" node_modules/.bin/mbt` under `set -euo pipefail`. With mbt now a devDependency,
# npm ci already creates node_modules/.bin/mbt, so `ln -s` fails with "File exists" and the job stops.
# Run from the repository root after the branch's `npm ci --ignore-scripts`.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
npm ci --ignore-scripts >/dev/null 2>&1 || { echo "npm ci failed"; exit 2; }
fake="$(mktemp -d)"; printf '#!/bin/sh\necho fake\n' > "$fake/mbt"; chmod +x "$fake/mbt"
if bash -c "set -euo pipefail; ln -s '$fake/mbt' node_modules/.bin/mbt"; then
  echo "OK: the workflow step would pass"; rm -f node_modules/.bin/mbt; npm ci --ignore-scripts >/dev/null 2>&1; exit 0
fi
echo "FAIL: the mta-validate step 'Install verified MTA build tool' exits non-zero (node_modules/.bin/mbt already exists)"
exit 1
