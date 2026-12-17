#!/usr/bin/env bash
# VERIFICA 3 — simulates the `mta-validate` job of .github/workflows/test.yml (chore/pin-client-configs
# @ 0b3da4f) with the same commands. Run from the root of a checkout of that commit. Exit 0 = job passes.
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"
export NPM_CONFIG_IGNORE_SCRIPTS=true
npm ci --ignore-scripts >/dev/null 2>&1 || { echo "FAIL: npm ci"; exit 1; }
bash -c 'set -euo pipefail
want="$(node -p "require(\"./package.json\").devDependencies.mbt")"
got="$(npx --no-install mbt --version)"
echo "$got"
test "$got" = "Cloud MTA Build Tool version $want"' || { echo "FAIL: Check the pinned MTA build tool"; exit 1; }
npm run btp:validate >/dev/null 2>&1 || { echo "FAIL: npm run btp:validate"; exit 1; }
echo "OK: mta-validate steps pass"
