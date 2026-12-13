#!/usr/bin/env bash
# Run in a disposable development checkout. No deployment.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
command -v vp >/dev/null || { echo 'Install Vite+ first (see docs/operations/development.md)' >&2; exit 1; }
vp install --frozen-lockfile
vp run typecheck
vp run test
vp run --filter t3 build
