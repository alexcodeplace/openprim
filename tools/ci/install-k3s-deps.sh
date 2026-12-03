#!/usr/bin/env bash
set -euo pipefail
exec bash tools/ci/node26.sh bash /runner/install-k3s-deps.sh "$@"
