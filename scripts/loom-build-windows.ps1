param(
	[Parameter(Mandatory = $true)][string]$Version,
	[string]$OutDir = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Fail([string]$Message) {
	Write-Error "error: $Message"
	exit 1
}

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
	& $Command @Arguments
	if ($LASTEXITCODE -ne 0) { Fail "$Command $($Arguments -join ' ') failed (exit $LASTEXITCODE)" }
}

if ($Version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$') { Fail "Version must be X.Y.Z, got $Version" }

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $Root
$Tag = "loom-v$Version"
$Target = "x86_64-pc-windows-msvc"
if ($OutDir -eq "") { $OutDir = Join-Path $Root "dist\loom-$Version-windows" }

$EnvFile = Join-Path $Root ".env.loom"
if (Test-Path $EnvFile) {
	$Parsed = & node "scripts/loom-release-env.mjs" "parse" $EnvFile
	if ($LASTEXITCODE -ne 0) { Fail ".env.loom could not be read the way bash reads it (see the line named above)" }
	$Settings = ($Parsed -join "`n") | ConvertFrom-Json
	foreach ($Setting in $Settings.PSObject.Properties) {
		[Environment]::SetEnvironmentVariable($Setting.Name, [string]$Setting.Value, "Process")
	}
}

Invoke-Checked "node" @("scripts/loom-release-validate.mjs", "--tag", $Tag, "--branch", "origin/loom")

$Head = (git rev-parse HEAD).Trim()
$TagCommit = (git rev-parse "refs/tags/$Tag^{commit}").Trim()
if ($Head -ne $TagCommit) { Fail "Check out $Tag first (git switch --detach $Tag)" }
git diff --quiet HEAD --
if ($LASTEXITCODE -ne 0) { Fail "The working tree has changes; build from a clean checkout of $Tag" }

foreach ($Name in @("LOOM_SERVER_URL", "LOOM_GOOGLE_DESKTOP_CLIENT_ID", "LOOM_GOOGLE_DESKTOP_CLIENT_SECRET")) {
	if ([string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($Name))) {
		Fail "$Name is not set (add it to .env.loom). A release never ships an unconfigured build."
	}
}
Invoke-Checked "node" @("scripts/loom-release-env.mjs", "check-server-url")
Invoke-Checked "node" @("scripts/loom-smoke-cli.mjs", "--windows-preflight")

git config --global core.longpaths true
Invoke-Checked "rustup" @("target", "add", $Target, "--toolchain", "1.88.0")
Invoke-Checked "rustup" @("target", "add", $Target, "--toolchain", "1.95.0")

$env:RUST_TARGET_TRIPLE = $Target
Invoke-Checked "node" @("scripts/setup.js")

$env:CARGO_PROFILE_RELEASE_DEBUG = "0"
$env:CARGO_PROFILE_RELEASE_STRIP = "symbols"
Invoke-Checked "bash" @("./scripts/build-desktop-binaries.sh", $Target)
Invoke-Checked "node" @("scripts/bundle-gpui.mjs", $Target, "--bundles", "nsis")

$Installers = @(Get-ChildItem -Path "apps/desktop-gpui/target/$Target/release/bundle/nsis" -Filter "*-setup.exe")
if ($Installers.Count -ne 1) { Fail "Expected one NSIS installer, found $($Installers.Count)" }
$Installer = $Installers[0].FullName

Invoke-Checked "node" @("scripts/loom-verify-windows-installer.mjs", "--installer", $Installer)
Invoke-Checked "node" @("scripts/loom-smoke-cli.mjs", "--windows-installer", $Installer, "--version", $Version)

if (Test-Path $OutDir) { Remove-Item -Recurse -Force $OutDir }
Invoke-Checked "node" @("scripts/loom-package-release.mjs", "windows", "--version", $Version, "--installer", $Installer, "--install-txt", "packaging/loom/INSTALL.txt", "--out", $OutDir)

Write-Host "Copy these two files to the build Mac and pass the folder to scripts/loom-release-local.sh --windows-dir:"
Get-ChildItem $OutDir | ForEach-Object { Write-Host "  $($_.FullName)" }
