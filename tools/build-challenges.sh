#!/usr/bin/env bash
# Compiles the x86-64 binaries into challenges/*/dist. They are committed, so that the
# file a player downloads is byte for byte the one the container runs.
# Run from the repo root; needs podman. Rebuild and commit after changing a .c file.
set -euo pipefail
podman run --rm -v "$PWD/challenges:/c" docker.io/library/debian:bookworm-slim sh -euc '
  apt-get update -qq
  apt-get install -qq -y --no-install-recommends gcc-x86-64-linux-gnu libc6-dev-amd64-cross >/dev/null 2>&1 ||
    apt-get install -qq -y --no-install-recommends gcc libc6-dev >/dev/null
  cc=$(command -v x86_64-linux-gnu-gcc || command -v gcc)
  for c in ret2win gatekeeper shell-game; do
    mkdir -p /c/$c/dist
    $cc -static -O0 -fno-stack-protector -no-pie -o /c/$c/dist/chall /c/$c/chall.c
  done
  mkdir -p /c/password-check/dist
  $cc -O1 -s -o /c/password-check/dist/checker /c/password-check/checker.c
'
