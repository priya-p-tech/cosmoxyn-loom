#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${MONGODB_TEST_URI:-}" ]; then
	docker compose -f docker-compose.test.yml up -d --wait
	trap 'docker compose -f docker-compose.test.yml down -v' EXIT
	export MONGODB_TEST_URI="mongodb://127.0.0.1:27018/?directConnection=true"
fi
npx vitest run
if [ -f playwright.config.ts ]; then
	npm run test:e2e
fi
