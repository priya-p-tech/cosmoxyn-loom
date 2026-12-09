#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
	export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
	. "$NVM_DIR/nvm.sh"
	nvm use 22 >/dev/null
fi
npm ci
npm run lint
npm run typecheck
npm test
if [ -f playwright.config.ts ]; then
	npx playwright install chromium
	npm run test:e2e
fi
if [ "${LOOM_CI_DOCKER:-0}" = "1" ]; then npm run test:docker; fi
if command -v actionlint >/dev/null && [ -f ../.github/workflows/loom-ci.yml ]; then
	actionlint ../.github/workflows/loom-ci.yml
fi
