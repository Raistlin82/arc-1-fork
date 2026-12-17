#!/usr/bin/env bash
# VERIFICA 3 — exercises scripts/ci/check-fork-pin-ref.mjs (chore/pin-client-configs @ 0b3da4f) against a
# LOCAL bare repository with a tag / branch named like the pin. Nothing leaves the machine.
# Usage: bash pin-ref-check-lab.sh <checkout-of-0b3da4f>
set -uo pipefail
src="$(cd "$1" && pwd)"; lab="$(mktemp -d)"; cd "$lab"
git init -q work && cd work && mkdir -p scripts/ci
cp "$src/mcp.json" . && cp "$src/scripts/ci/check-fork-pin-ref.mjs" scripts/ci/
git add -A && git -c user.name=v -c user.email=v@local commit -qm base
git init -q --bare ../bare.git && git remote add origin ../bare.git && git push -q origin HEAD:refs/heads/main 2>/dev/null
pin="$(node -e "console.log(require('./mcp.json').mcpServers['arc-1'].args[1].split('#')[1])")"
t() { node scripts/ci/check-fork-pin-ref.mjs origin >/dev/null 2>&1; echo "$1 -> exit $?"; }
t "no shadowing ref (want 0)"
git push -q origin "HEAD:refs/tags/$pin" 2>/dev/null; t "lightweight tag $pin (want 1)"; git push -q origin ":refs/tags/$pin" 2>/dev/null
git push -q origin "HEAD:refs/heads/$pin" 2>/dev/null; t "branch $pin (want 1)"; git push -q origin ":refs/heads/$pin" 2>/dev/null
git -c user.name=v -c user.email=v@local tag -a -m x "$pin" && git push -q origin "refs/tags/$pin" 2>/dev/null
t "annotated tag $pin (want 1)"
rm -rf "$lab"
