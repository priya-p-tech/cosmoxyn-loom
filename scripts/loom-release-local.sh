#!/usr/bin/env bash
set -euo pipefail

usage() {
	cat <<'USAGE'
Usage: scripts/loom-release-local.sh X.Y.Z [--windows-dir DIR | --mac-only] [--no-publish] [--skip-ci]

Builds and signs both Mac releases on the build Mac from the pushed tag loom-vX.Y.Z,
adds the Windows files made by scripts/loom-build-windows.ps1 (--windows-dir), then
writes the notes, the all-platforms zip, SHA256SUMS.txt and the draft GitHub release.
Build values come from the environment or .env.loom (never printed).
USAGE
}

fail() {
	echo "error: $*" >&2
	exit 1
}

version=""
windows_dir=""
mac_only=0
publish=1
run_ci=1
while [[ $# -gt 0 ]]; do
	case "$1" in
	-h | --help)
		usage
		exit 0
		;;
	--windows-dir)
		[[ $# -ge 2 ]] || fail "--windows-dir needs a folder"
		windows_dir="$2"
		shift 2
		;;
	--mac-only)
		mac_only=1
		shift
		;;
	--no-publish)
		publish=0
		shift
		;;
	--skip-ci)
		run_ci=0
		shift
		;;
	-*) fail "unknown option $1" ;;
	*)
		[[ -z "$version" ]] || fail "only one version"
		version="$1"
		shift
		;;
	esac
done

[[ -n "$version" ]] || {
	usage >&2
	exit 1
}
[[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail "version must be X.Y.Z, got $version"
[[ "$(uname -s)" == "Darwin" ]] || fail "run this on the build Mac"
if [[ "$mac_only" -eq 1 && -n "$windows_dir" ]]; then fail "--mac-only and --windows-dir cannot be combined"; fi
if [[ -n "$windows_dir" && ! -d "$windows_dir" ]]; then fail "$windows_dir is not a folder"; fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
tag="loom-v$version"

if [[ -f .env.loom ]]; then
	node scripts/loom-release-env.mjs lint .env.loom >/dev/null
	set -a
	# shellcheck disable=SC1091
	. ./.env.loom
	set +a
fi

validate_args=(--tag "$tag" --branch origin/loom)
if gh auth status >/dev/null 2>&1; then validate_args+=(--check-published); fi
node scripts/loom-release-validate.mjs "${validate_args[@]}"
node scripts/loom-release-notes.mjs --version "$version" --check

[[ "$(git rev-parse HEAD)" == "$(git rev-parse "refs/tags/$tag^{commit}")" ]] || fail "check out $tag first (git switch --detach $tag)"
git diff --quiet HEAD -- || fail "the working tree has changes; build from a clean checkout of $tag"

if [[ "$run_ci" -eq 1 ]]; then scripts/loom-ci-local.sh --strict; fi

for name in LOOM_SERVER_URL LOOM_GOOGLE_DESKTOP_CLIENT_ID LOOM_GOOGLE_DESKTOP_CLIENT_SECRET MACOS_SIGNING_IDENTITY; do
	[[ -n "${!name:-}" ]] || fail "$name is not set (add it to .env.loom). A release never ships an ad-hoc or unconfigured build."
done
node scripts/loom-release-env.mjs check-server-url
security find-identity -v -p codesigning | grep -F "\"$MACOS_SIGNING_IDENTITY\"" > /dev/null ||
	fail "signing identity \"$MACOS_SIGNING_IDENTITY\" is not in the keychain"

dist="$root/dist/loom-$version"
summary="$root/dist/loom-$version-summary.md"
rm -rf "$dist" "$summary"
mkdir -p "$dist"

build_mac() {
	local target="$1" arch="$2" lipo="$3"
	# Xcode 27's strip leaves proc-macro dylibs that macOS 27 dyld refuses
	# ("mis-aligned LINKEDIT string pool"), so build-time crates stay unstripped (D149).
	export CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=false
	# Xcode 27 links the x86_64 cap-cli against @rpath/libswiftCoreMedia.dylib
	# without an LC_RPATH; the Swift runtime lives in /usr/lib/swift (D149).
	if [[ "$target" == x86_64-apple-darwin ]]; then
		export CARGO_TARGET_X86_64_APPLE_DARWIN_RUSTFLAGS="-C link-arg=-Wl,-rpath,/usr/lib/swift"
	fi
	local bundle="apps/desktop-gpui/target/$target/release/bundle"
	rm -rf target/native-deps target/Frameworks
	rustup target add "$target" --toolchain 1.88.0
	rustup target add "$target" --toolchain 1.95.0
	RUST_TARGET_TRIPLE="$target" APPLE_SIGNING_IDENTITY="$MACOS_SIGNING_IDENTITY" node scripts/setup.js
	CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=symbols ./scripts/build-desktop-binaries.sh "$target"
	CI=false RUST_TARGET_TRIPLE="$target" APPLE_SIGNING_IDENTITY="$MACOS_SIGNING_IDENTITY" \
		node scripts/bundle-gpui.mjs "$target" --bundles app,dmg
	shopt -s nullglob
	local apps=("$bundle"/macos/*.app) dmgs=("$bundle"/dmg/*.dmg)
	shopt -u nullglob
	[[ ${#apps[@]} -eq 1 && ${#dmgs[@]} -eq 1 ]] || fail "expected one .app and one .dmg in $bundle"
	codesign --force --sign "$MACOS_SIGNING_IDENTITY" "${dmgs[0]}"
	node scripts/loom-verify-macos-bundle.mjs --app "${apps[0]}" --dmg "${dmgs[0]}" --identity "$MACOS_SIGNING_IDENTITY" --arch "$lipo"
	node scripts/loom-smoke-cli.mjs --cli "${apps[0]}/Contents/MacOS/cap-cli" --version "$version" --arch "$lipo" --summary "$summary"
	node scripts/loom-package-release.mjs mac --version "$version" --arch "$arch" --app "${apps[0]}" --dmg "${dmgs[0]}" --out "$dist"
}

build_mac aarch64-apple-darwin apple-silicon arm64
build_mac x86_64-apple-darwin intel x86_64

if [[ -z "$windows_dir" && "$mac_only" -eq 0 ]]; then
	echo "Mac files are in $dist. Build Windows with scripts/loom-build-windows.ps1, then run again with --windows-dir <folder>."
	exit 0
fi
if [[ "$mac_only" -eq 0 ]]; then
for name in "Cosmoxyn-Loom-$version-windows-x64-setup.exe" "Cosmoxyn-Loom-$version-windows-x64.zip"; do
	[[ -s "$windows_dir/$name" ]] || fail "$windows_dir/$name is missing"
	cp "$windows_dir/$name" "$dist/$name"
done
fi
mode_args=()
if [[ "$mac_only" -eq 1 ]]; then mode_args+=(--mac-only); fi

node scripts/loom-release-notes.mjs --version "$version" --tag "$tag" --out "$dist/RELEASE_NOTES.md" ${mode_args[@]+"${mode_args[@]}"}
node scripts/loom-package-release.mjs finalize --version "$version" --dist "$dist" --install-md INSTALL.md --notes "$dist/RELEASE_NOTES.md" ${mode_args[@]+"${mode_args[@]}"}
node scripts/loom-package-release.mjs verify --dist "$dist" --version "$version" ${mode_args[@]+"${mode_args[@]}"}

if [[ "$publish" -eq 1 ]]; then
	node scripts/loom-publish-draft.mjs --tag "$tag" --version "$version" --dist "$dist" --notes "$dist/RELEASE_NOTES.md" ${mode_args[@]+"${mode_args[@]}"}
else
	echo "Release files are in $dist (not published: --no-publish)."
fi
