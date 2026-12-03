#!/usr/bin/env bash
set -euo pipefail
exec env npm_config_userconfig=/dev/null NPM_CONFIG_USERCONFIG=/dev/null npm exec --yes --package=node@26.13.1 --package=pnpm@11.22.0 -- "$@"
