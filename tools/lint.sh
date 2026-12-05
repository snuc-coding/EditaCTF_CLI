#!/usr/bin/env bash
# Every linter. Run from the repo root inside `nix develop`.
set -u
status=0
run() { echo "== $1"; "$@" || status=1; }
run biome lint --error-on-warnings
run ruff check --no-cache .
run shellcheck -S warning tests/*.sh tools/*.sh infra/nsjail-base/*.sh
run alejandra --check --quiet flake.nix nix
exit $status
