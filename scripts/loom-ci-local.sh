#!/usr/bin/env bash
# shellcheck disable=SC2329
# GitHub Actions is disabled on the fork (owner decision, 10 Dec 2026), so this script is the CI of record.
set -uo pipefail

repo_root="${LOOM_CI_REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$repo_root" || exit 2

DEFAULT_STEPS=(env secret-scan actionlint biome release-scripts server-lint server-typecheck server-test e2e-web native-deps rust-fmt cap-regression-root cli-tests gpui-check gpui-test)
QUICK_STEPS=(env secret-scan actionlint biome release-scripts server-lint server-typecheck server-test gpui-check)
OPT_IN_STEPS=(gpui-fmt clippy bundle desktop-e2e real-server links)

CAP_RELEASE_SCRIPT_TESTS=(
	scripts/prepare-gpui-dependency.test.mjs
	scripts/build-macos-packages.test.mjs
	scripts/bundle-gpui.test.mjs
	scripts/finalize-macos-packages.test.mjs
	scripts/setup.test.mjs
)

CAP_REGRESSION_TESTS=(
	"-p cap-utils -p cap-cli-install --lib"
	"-p cap --bin cap automation::tests::studio_recording_duration_conditions_use_recorded_media"
	"-p cap --bin cap record::tests"
	"-p cap --bin cap recordings::tests"
	"-p cap --bin cap automation::tests::cli_save_to_location"
	"-p cap --bin cap export::tests::instant_export_preserves_a_hard_link_to_the_recording"
	"-p cap --test cli recordings_list"
	"-p cap --test cli project_config_get_without_file_returns_default"
	"-p cap --test cli caps_json_errors_include_the_standard_error_field"
	"-p cap --bin cap caps::tests::cap_operations_validate_wait_timeouts_before_submitting"
	"-p cap --test cli organization_operations_validate_wait_timeouts_before_submitting"
	"-p cap-recording --lib -- --test-threads=1"
	"-p cap-enc-ffmpeg -p cap-camera-ffmpeg"
)

GPUI_TESTS=(
	"--bin cap-gpui"
	"-p cap-gpui-kernels"
	"-p cap-glass"
	"-p cap-i18n-build"
)

usage() {
	cat <<EOF
Cosmoxyn Loom local CI.

Usage: scripts/loom-ci-local.sh [options]
  --quick               run the quick step set
  --full                default steps plus clippy
  --only a,b            run only these steps, in this order
  --skip a,b            record these steps as SKIP without running them
  --mongo MODE          auto (MONGODB_TEST_URI if set, else mongodb-memory-server),
                        memory, or docker (loom-server/docker-compose.test.yml when
                        present, else the loom-mongo-test container on 127.0.0.1:27018)
  --target TRIPLE       build apps/desktop-gpui for TRIPLE (default: host, shares the dev cache)
  --strict             exit 1 when any step is SKIP (use before tagging a release)
  --fail-fast           stop at the first FAIL
  --install-missing     let the env step install missing rustup toolchains/components
  --ci                  do not switch Node with nvm

Logs: target/loom-ci/<UTC timestamp>/NN-<step>.log, summary.md, summary.json, summary.tsv
(target/loom-ci/latest points at the newest run). Exit 0 when no step FAILs.
The opt-in gpui-fmt step checks Rust files added since LOOM_UPSTREAM_BASE (default cap-v0.6.3).
EOF
	echo "default steps: ${DEFAULT_STEPS[*]}"
	echo "quick steps: ${QUICK_STEPS[*]}"
	echo "opt-in steps: ${OPT_IN_STEPS[*]}"
}

steps=("${DEFAULT_STEPS[@]}")
skip_list=","
mongo_mode="auto"
strict=0
fail_fast=0
install_missing=0
ci_mode=0
gpui_toolchain="${CAP_GPUI_RUST_TOOLCHAIN:-1.95.0}"
root_toolchain="1.88.0"
gpui_target="${LOOM_CI_TARGET:-}"
upstream_base="${LOOM_UPSTREAM_BASE:-cap-v0.6.3}"

need_value() {
	[[ $# -ge 2 && -n "$2" ]] || {
		echo "option $1 needs a value" >&2
		exit 2
	}
}

while [[ $# -gt 0 ]]; do
	case "$1" in
	--quick) steps=("${QUICK_STEPS[@]}") ;;
	--full) steps=("${DEFAULT_STEPS[@]}" clippy) ;;
	--only)
		need_value "$@"
		IFS=',' read -r -a steps <<<"$2"
		shift
		;;
	--skip)
		need_value "$@"
		skip_list=",$2,"
		shift
		;;
	--mongo)
		need_value "$@"
		mongo_mode="$2"
		shift
		;;
	--target)
		need_value "$@"
		gpui_target="$2"
		shift
		;;
	--strict) strict=1 ;;
	--fail-fast) fail_fast=1 ;;
	--keep-going) fail_fast=0 ;;
	--install-missing) install_missing=1 ;;
	--ci) ci_mode=1 ;;
	-h | --help)
		usage
		exit 0
		;;
	*)
		echo "unknown option: $1" >&2
		exit 2
		;;
	esac
	shift
done

case "$mongo_mode" in
auto | memory | docker) ;;
*)
	echo "unknown --mongo mode: $mongo_mode" >&2
	exit 2
	;;
esac

step_function() { echo "step_${1//-/_}"; }

if [[ "$ci_mode" -eq 0 && -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
	export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
	# shellcheck disable=SC1091
	. "$NVM_DIR/nvm.sh" >/dev/null
	nvm use 22 >/dev/null || {
		echo "nvm: Node 22 is not installed (nvm install 22)" >&2
		exit 2
	}
fi
if [[ -s "$HOME/.cargo/env" ]]; then
	# shellcheck disable=SC1091
	. "$HOME/.cargo/env"
fi

load_build_env() {
	if [[ -f "$repo_root/.env.loom" ]]; then
		set -a
		# shellcheck disable=SC1091
		. "$repo_root/.env.loom"
		set +a
	fi
	export LOOM_SERVER_URL="${LOOM_SERVER_URL:-http://localhost:8080}"
}

skip() {
	echo "SKIP: $*"
	return 77
}

mongo_compose=""
cleanup() {
	if [[ -n "$mongo_compose" ]]; then
		docker compose -f "$mongo_compose" down -v >/dev/null 2>&1 || true
	fi
}
trap cleanup EXIT

local_mongo_port=27018

wait_for_local_mongo() {
	local attempt
	for attempt in $(seq 1 60); do
		if nc -z 127.0.0.1 "$local_mongo_port" >/dev/null 2>&1; then
			return 0
		fi
		echo "waiting for MongoDB on 127.0.0.1:$local_mongo_port ($attempt/60)"
		sleep 1
	done
	echo "MongoDB did not open 127.0.0.1:$local_mongo_port"
	return 1
}

pull_mongo_image() {
	local limit="${LOOM_CI_DOCKER_PULL_TIMEOUT:-300}" pid waited=0
	docker image inspect mongo:8.0 >/dev/null 2>&1 && return 0
	docker pull --quiet mongo:8.0 &
	pid=$!
	while kill -0 "$pid" 2>/dev/null; do
		if [[ "$waited" -ge "$limit" ]]; then
			kill "$pid" 2>/dev/null
			echo "docker pull mongo:8.0 did not finish in ${limit}s (set LOOM_CI_DOCKER_PULL_TIMEOUT, or use --mongo memory)"
			return 1
		fi
		sleep 1
		waited=$((waited + 1))
	done
	wait "$pid"
}

ensure_local_mongo() {
	local allow_pull="$1"
	if nc -z 127.0.0.1 "$local_mongo_port" >/dev/null 2>&1; then
		return 0
	fi
	if docker container inspect loom-mongo-test >/dev/null 2>&1; then
		docker start loom-mongo-test >/dev/null || return 1
	elif [[ "$allow_pull" -eq 0 ]] && ! docker image inspect mongo:8.0 >/dev/null 2>&1; then
		echo "nothing answers on 127.0.0.1:$local_mongo_port and the mongo:8.0 image is not pulled"
		return 1
	elif [[ -f loom-server/docker-compose.test.yml ]]; then
		pull_mongo_image || return 1
		mongo_compose="loom-server/docker-compose.test.yml"
		docker compose -f "$mongo_compose" up -d --wait || return 1
	else
		pull_mongo_image || return 1
		docker run -d --name loom-mongo-test -p "127.0.0.1:$local_mongo_port:27017" --tmpfs /data/db mongo:8.0 >/dev/null || return 1
	fi
	wait_for_local_mongo
}

start_mongo() {
	if [[ -n "${MONGODB_TEST_URI:-}" ]]; then
		echo "MongoDB: MONGODB_TEST_URI from the environment"
		case "$MONGODB_TEST_URI" in
		*"127.0.0.1:$local_mongo_port"* | *"localhost:$local_mongo_port"*)
			if [[ "$mongo_mode" == docker ]]; then
				ensure_local_mongo 1 || return 1
			elif ! ensure_local_mongo 0; then
				echo "WARN: falling back to mongodb-memory-server (use --mongo docker to start the container)"
				unset MONGODB_TEST_URI
			fi
			;;
		esac
		return 0
	fi
	if [[ "$mongo_mode" != docker ]]; then
		echo "MongoDB: mongodb-memory-server"
		return 0
	fi
	ensure_local_mongo 1 || return 1
	export MONGODB_TEST_URI="mongodb://127.0.0.1:$local_mongo_port/?directConnection=true"
	echo "MongoDB: docker on 127.0.0.1:$local_mongo_port"
}

need_server() {
	[[ -f loom-server/package.json ]] || skip "loom-server/ not scaffolded yet (W2)"
}

need_npm_script() {
	node -e 'const fs = require("node:fs"); const pkg = JSON.parse(fs.readFileSync("loom-server/package.json", "utf8")); process.exit(pkg.scripts && pkg.scripts[process.argv[1]] ? 0 : 1);' "$1" ||
		skip "loom-server/package.json has no \"$1\" script yet"
}

server_deps() {
	[[ -d loom-server/node_modules ]] || (cd loom-server && npm ci)
}

run_server_script() {
	need_server || return
	need_npm_script "$1" || return
	server_deps || return 1
	(cd loom-server && npm run "$1")
}

cargo_tests() {
	local toolchain="$1" entry failed=0 passed=0 total=0
	local -a args
	shift
	for entry in "$@"; do
		read -r -a args <<<"$entry"
		total=$((total + 1))
		echo "--- cargo ${toolchain:++$toolchain }test ${cargo_extra_args[*]-} $entry"
		if cargo ${toolchain:+"+$toolchain"} test ${cargo_extra_args[@]+"${cargo_extra_args[@]}"} "${args[@]}"; then
			passed=$((passed + 1))
		else
			echo "FAILED: cargo test $entry"
			failed=1
		fi
	done
	echo "$passed/$total cargo test commands passed"
	return "$failed"
}

step_env() {
	local ok=0 tool tc free_kb
	if [[ "$repo_root" == *" "* ]]; then
		echo "WARN: the repo path contains a space; quote it in every command: $repo_root"
	fi
	node -v | grep -q '^v22\.' || {
		echo "Node 22 required, found $(node -v)"
		ok=1
	}
	for tool in bun cargo rustup actionlint git docker; do
		command -v "$tool" >/dev/null || {
			echo "missing: $tool"
			ok=1
		}
	done
	if command -v bun >/dev/null && [[ "$(bun --version)" != 1.4.4 ]]; then
		echo "bun 1.4.4 required (packageManager in package.json), found $(bun --version)"
		ok=1
	fi
	actionlint --version 2>/dev/null | head -1 | grep -q '^1\.7\.' || {
		echo "actionlint 1.7.x required"
		ok=1
	}
	for tc in "$root_toolchain" "$gpui_toolchain"; do
		if ! rustup run "$tc" rustc --version >/dev/null 2>&1; then
			if [[ "$install_missing" -eq 1 ]]; then
				rustup toolchain install "$tc" --profile minimal --component rustfmt,clippy || ok=1
			else
				echo "missing toolchain $tc: rustup toolchain install $tc --profile minimal --component rustfmt,clippy"
				ok=1
			fi
		fi
		if ! rustup component list --installed --toolchain "$tc" 2>/dev/null | grep -q '^rustfmt'; then
			if [[ "$install_missing" -eq 1 ]]; then
				rustup component add rustfmt clippy --toolchain "$tc" || ok=1
			else
				echo "missing rustfmt/clippy for $tc: rustup component add rustfmt clippy --toolchain $tc"
				ok=1
			fi
		fi
	done
	if [[ ! -d ../zed-cap/.git ]]; then
		echo "../zed-cap is missing; gpui-check runs scripts/prepare-gpui-dependency.sh (needs network)"
	fi
	free_kb="$(df -Pk "$repo_root" | awk 'NR==2 {print $4}')"
	if [[ "${free_kb:-0}" -lt $((10 * 1024 * 1024)) ]]; then
		echo "less than 10 GB free ($((free_kb / 1024 / 1024)) GB): stop condition in the 05 brief"
		ok=1
	fi
	[[ "$ok" -eq 0 ]] && echo "toolchain OK, $((free_kb / 1024 / 1024)) GB free"
	return "$ok"
}

step_secret_scan() {
	local hits file failed=0
	hits="$(git grep --untracked -nI -E 'mongodb\+srv://[A-Za-z0-9._-]+:[^<@[:space:]]+@|GOCSPX-[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|AIza[0-9A-Za-z_-]{35}' -- . ':!*.pdf' ':!docs/loom/*.txt' | cut -d: -f1,2)"
	if [[ -n "$hits" ]]; then
		echo "possible secrets at:"
		echo "$hits"
		failed=1
	fi
	for file in .env .env.loom loom-server/.env; do
		if git ls-files --error-unmatch "$file" >/dev/null 2>&1; then
			echo "$file is tracked"
			failed=1
		fi
	done
	[[ "$failed" -eq 0 ]] && echo "no secrets or tracked env files found"
	return "$failed"
}

step_actionlint() {
	actionlint -no-color && echo "actionlint: no findings"
}

step_biome() {
	local biome="node_modules/.bin/biome" loom_files
	[[ -x "$biome" ]] || {
		echo "node_modules/.bin/biome missing: run bun install --frozen-lockfile"
		return 1
	}
	"$biome" ci . --linter-enabled=false --colors=off || return 1
	loom_files="$(git ls-files -- 'scripts/loom-*.mjs' 'scripts/loom-*.js' 'scripts/loom-*.ts')"
	if [[ -n "$loom_files" ]]; then
		echo "$loom_files" | tr '\n' '\0' | xargs -0 "$biome" ci --formatter-enabled=false --colors=off || return 1
	fi
	echo "biome: format clean, Loom scripts lint clean"
}

step_release_scripts() {
	local -a tests=("${CAP_RELEASE_SCRIPT_TESTS[@]}")
	local file
	for file in scripts/loom-*.test.mjs; do
		[[ -f "$file" ]] && tests+=("$file")
	done
	node --test "${tests[@]}"
}

step_server_lint() { run_server_script lint; }
step_server_typecheck() { run_server_script typecheck; }

step_server_test() {
	need_server || return
	need_npm_script test || return
	server_deps || return 1
	start_mongo || return 1
	(cd loom-server && npm test)
}

step_e2e_web() {
	need_server || return
	[[ -f loom-server/playwright.config.ts ]] || skip "loom-server/playwright.config.ts not written yet (W4b/W18)" || return
	need_npm_script test:e2e || return
	server_deps || return 1
	start_mongo || return 1
	(cd loom-server && npx playwright install chromium && npm run test:e2e)
}

step_links() {
	need_server || return
	[[ -n "${LOOM_TEST_VIDEO_ID:-}" ]] || skip "LOOM_TEST_VIDEO_ID not set" || return
	server_deps || return 1
	if [[ "${LOOM_PLAYWRIGHT_READY:-}" != 1 ]]; then
		(cd loom-server && npx playwright install chromium) || return 1
	fi
	(cd loom-server && LOOM_LINKS=1 npx playwright test links)
}

host_triple() {
	case "$(uname -m)" in
	arm64 | aarch64) echo aarch64-apple-darwin ;;
	*) echo x86_64-apple-darwin ;;
	esac
}

native_deps_ready() {
	local lib
	[[ -f .cargo/config.toml && -d target/native-deps/Spacedrive.framework && -d target/Frameworks/Spacedrive.framework && -d target/native-deps/lib ]] || return 1
	for lib in target/native-deps/lib/*; do
		[[ -e "target/debug/${lib##*/}" ]] || return 1
	done
}

step_native_deps() {
	[[ "$(uname -s)" == Darwin ]] || skip "macOS only" || return
	if native_deps_ready; then
		echo "native deps present in target/ (rerun scripts/setup.js to refresh)"
		return 0
	fi
	RUST_TARGET_TRIPLE="${gpui_target:-$(host_triple)}" node scripts/setup.js
}

step_rust_fmt() {
	cargo fmt --check && echo "root workspace: rustfmt clean"
}

step_cap_regression_root() {
	local -a cargo_extra_args=(--locked)
	cargo_tests "" "${CAP_REGRESSION_TESTS[@]}"
}

step_cli_tests() {
	local -a pkgs=(-p cap)
	[[ -d crates/loom-core ]] && pkgs+=(-p loom-core)
	cargo test --locked "${pkgs[@]}" || return 1
	if grep -q 'loom-test-endpoints' apps/cli/Cargo.toml; then
		cargo test --locked -p cap --features loom-test-endpoints --test cli -- upload test_endpoints
	fi
}

prepare_gpui() {
	./scripts/prepare-gpui-dependency.sh
}

gpui_target_dir() {
	if [[ -n "$gpui_target" ]]; then
		echo "apps/desktop-gpui/target/$gpui_target/debug"
	else
		echo "apps/desktop-gpui/target/debug"
	fi
}

step_gpui_fmt() {
	local files
	git rev-parse --verify --quiet "$upstream_base^{commit}" >/dev/null || {
		echo "upstream base $upstream_base not found (set LOOM_UPSTREAM_BASE)"
		return 1
	}
	files="$( (git diff --name-only --diff-filter=A "$upstream_base" -- 'apps/desktop-gpui/*.rs' && git ls-files --others --exclude-standard -- 'apps/desktop-gpui/*.rs') | sort -u)"
	[[ -n "$files" ]] || skip "no Rust files added to apps/desktop-gpui since $upstream_base" || return
	echo "$files"
	echo "$files" | tr '\n' '\0' | xargs -0 rustfmt "+$gpui_toolchain" --edition 2024 --check || return 1
	echo "Rust files added since $upstream_base: rustfmt clean"
}

step_gpui_check() (
	local -a args=(--manifest-path apps/desktop-gpui/Cargo.toml --locked --all-targets)
	[[ -n "$gpui_target" ]] && args+=(--target "$gpui_target")
	load_build_env
	prepare_gpui || return 1
	cargo "+$gpui_toolchain" check "${args[@]}" && echo "cargo +$gpui_toolchain check passed"
)

step_gpui_test() (
	local frameworks framework_source
	local -a cargo_extra_args=(--manifest-path apps/desktop-gpui/Cargo.toml --locked)
	[[ -n "$gpui_target" ]] && cargo_extra_args+=(--target "$gpui_target")
	load_build_env
	prepare_gpui || return 1
	framework_source="$repo_root/target/Frameworks/Spacedrive.framework"
	[[ -d "$framework_source" ]] || framework_source="$repo_root/target/native-deps/Spacedrive.framework"
	frameworks="$repo_root/$(gpui_target_dir)/Frameworks"
	mkdir -p "$frameworks"
	[[ -e "$frameworks/Spacedrive.framework" ]] || ln -sfn "$framework_source" "$frameworks/Spacedrive.framework"
	export DYLD_FALLBACK_LIBRARY_PATH="$repo_root/target/native-deps/Spacedrive.framework/Libraries${DYLD_FALLBACK_LIBRARY_PATH:+:$DYLD_FALLBACK_LIBRARY_PATH}"
	cargo_tests "$gpui_toolchain" "${GPUI_TESTS[@]}"
)

step_clippy() {
	cargo clippy --workspace --all-features --locked -- -D warnings
}

lipo_arch() {
	case "$1" in
	aarch64-apple-darwin) echo arm64 ;;
	x86_64-apple-darwin) echo x86_64 ;;
	*) return 1 ;;
	esac
}

desktop_version() {
	node --input-type=module -e 'import { desktopManifestVersion } from "./scripts/loom-release-lib.mjs"; console.log(desktopManifestVersion(process.cwd()));'
}

step_bundle() (
	[[ "$(uname -s)" == Darwin ]] || skip "macOS only" || return
	load_build_env
	local triple="${gpui_target:-$(host_triple)}"
	local identity="${LOOM_SIGNING_IDENTITY:--}" arch version
	arch="$(lipo_arch "$triple")" || {
		echo "bundle builds only aarch64-apple-darwin or x86_64-apple-darwin, not $triple"
		return 1
	}
	CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=symbols ./scripts/build-desktop-binaries.sh "$triple" || return 1
	APPLE_SIGNING_IDENTITY="$identity" CI=false node scripts/bundle-gpui.mjs "$triple" --bundles app,dmg || return 1
	local bundle="apps/desktop-gpui/target/$triple/release/bundle"
	local apps=("$bundle"/macos/*.app)
	[[ ${#apps[@]} -eq 1 && -d "${apps[0]}" ]] || {
		echo "expected one .app in $bundle/macos"
		return 1
	}
	codesign --verify --deep --strict --verbose=2 "${apps[0]}" || return 1
	if [[ -f scripts/loom-smoke-cli.mjs ]]; then
		version="$(desktop_version)" || return 1
		node scripts/loom-smoke-cli.mjs --cli "${apps[0]}/Contents/MacOS/cap-cli" --version "$version" --arch "$arch"
	else
		"${apps[0]}/Contents/MacOS/cap-cli" --version && "${apps[0]}/Contents/MacOS/cap-cli" targets --json >/dev/null
	fi
)

step_desktop_e2e() {
	[[ -f scripts/loom-e2e-desktop.mjs ]] || skip "scripts/loom-e2e-desktop.mjs not written yet (W19)" || return
	node scripts/loom-e2e-desktop.mjs --build --rust --json --out "$out_dir/desktop-e2e.json"
}

step_real_server() {
	[[ -f scripts/loom-e2e-real-server.mjs ]] || skip "scripts/loom-e2e-real-server.mjs not written yet" || return
	need_server || return
	server_deps || return 1
	start_mongo || return 1
	[[ -n "${MONGODB_TEST_URI:-}" ]] || skip "needs MongoDB in Docker: rerun with --mongo docker" || return
	node scripts/loom-e2e-real-server.mjs --out "$out_dir/real-server.json"
}

IFS=',' read -r -a skipped_steps <<<"${skip_list#,}"
for name in "${steps[@]}" ${skipped_steps[@]+"${skipped_steps[@]}"}; do
	if ! declare -F "$(step_function "$name")" >/dev/null; then
		echo "unknown step: $name (see --help)" >&2
		exit 2
	fi
done

out_base="${LOOM_CI_OUT_DIR:-$repo_root/target/loom-ci}"
run_id="$(date -u +%Y%m%dT%H%M%SZ)"
[[ -e "$out_base/$run_id" ]] && run_id="$run_id-$$"
out_dir="$out_base/$run_id"
mkdir -p "$out_dir" || exit 2
ln -sfn "$run_id" "$out_base/latest"
summary_tsv="$out_dir/summary.tsv"
: >"$summary_tsv"
passes=0
failures=0
skips=0

last_log_line() {
	sed -e $'s/\x1b\\[[0-9;?]*[A-Za-z]//g' -e $'s/\x1b[()][A-Za-z0-9]//g' "$1" | grep -v '^[[:space:]]*$' | tail -1 | tr '\t|' '  ' | cut -c1-160
}

record() {
	printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" >>"$summary_tsv"
}

run_step() {
	local name="$1" fn log start status label elapsed
	fn="$(step_function "$name")"
	log="$out_dir/$(printf '%02d' "$2")-$name.log"
	if [[ "$skip_list" == *",$name,"* ]]; then
		printf '==> %-22s SKIP (--skip)\n' "$name"
		record "$name" SKIP 0 "--skip"
		skips=$((skips + 1))
		return
	fi
	printf '==> %-22s ' "$name"
	start=$SECONDS
	"$fn" >"$log" 2>&1 </dev/null
	status=$?
	elapsed=$((SECONDS - start))
	case "$status" in
	0)
		label=PASS
		passes=$((passes + 1))
		;;
	77)
		label=SKIP
		skips=$((skips + 1))
		;;
	*)
		label=FAIL
		failures=$((failures + 1))
		;;
	esac
	printf '%s (%ss)\n' "$label" "$elapsed"
	record "$name" "$label" "$elapsed" "$(last_log_line "$log")"
	if [[ "$label" == FAIL ]]; then
		tail -40 "$log" | sed 's/^/    /'
		echo "    log: $log"
		[[ "$fail_fast" -eq 0 ]] || finish
	fi
}

finish() {
	local commit result=PASS
	commit="$(git rev-parse --short HEAD 2>/dev/null || echo none)"
	git diff --quiet HEAD 2>/dev/null || commit="$commit (dirty)"
	if [[ "$failures" -gt 0 || ("$strict" -eq 1 && "$skips" -gt 0) ]]; then
		result=FAIL
	fi
	{
		echo "# Local CI $run_id"
		echo
		echo "Commit: $commit"
		echo "Result: $result (PASS $passes · FAIL $failures · SKIP $skips$([[ "$strict" -eq 1 ]] && echo ', strict'))"
		echo
		echo "| Step | Result | Seconds | Last log line |"
		echo "| --- | --- | --- | --- |"
		awk -F'\t' '{printf "| %s | %s | %s | %s |\n", $1, $2, $3, $4}' "$summary_tsv"
		echo
		echo "Logs: $out_dir/"
	} >"$out_dir/summary.md"
	node -e '
const fs = require("node:fs");
const [tsv, out, run, commit, result] = process.argv.slice(1);
const rows = fs.readFileSync(tsv, "utf8").split("\n").filter(Boolean).map((line) => {
	const [step, label, seconds, last] = line.split("\t");
	return { step, result: label, seconds: Number(seconds), last };
});
fs.writeFileSync(out, JSON.stringify({ run, commit, result, rows }, null, 2) + "\n");
' "$summary_tsv" "$out_dir/summary.json" "$run_id" "$commit" "$result"
	echo
	cat "$out_dir/summary.md"
	echo
	echo "PASS $passes · FAIL $failures · SKIP $skips"
	if [[ "$failures" -gt 0 ]]; then exit 1; fi
	if [[ "$strict" -eq 1 && "$skips" -gt 0 ]]; then
		echo "strict: $skips step(s) skipped" >&2
		exit 1
	fi
	exit 0
}

index=0
for step in "${steps[@]}"; do
	index=$((index + 1))
	run_step "$step" "$index"
done
finish
