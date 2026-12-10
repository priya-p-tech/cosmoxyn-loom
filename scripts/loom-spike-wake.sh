#!/usr/bin/env bash
set -euo pipefail

usage() {
	echo "Usage: scripts/loom-spike-wake.sh <base-url>" >&2
	echo "Run once after the Render service has been idle for 20 minutes; record both lines in the run report." >&2
	exit 2
}

[[ $# -eq 1 ]] || usage
base="${1%/}"
case "$base" in
https://* | http://127.0.0.1:* | http://localhost:*) ;;
*) usage ;;
esac

for label in cold warm; do
	printf '%s: ' "$label"
	curl -s -o /dev/null -w '%{http_code} %{time_total}\n' --max-time 180 "$base/healthz" || true
done
