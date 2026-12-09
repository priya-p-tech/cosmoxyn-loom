# Upstream Cap workflows (reference only)

These are Cap's GitHub Actions workflows that Cosmoxyn Loom does not run. GitHub only runs workflow files that sit directly in `.github/workflows/`, and `actionlint` only checks that folder, so nothing here runs or is linted.

They are kept unmodified so upstream merges stay workable (git rename detection follows them here). Do not move a file back into `.github/workflows/` without review: several need Cap's secrets, publish Cap builds, or compare against Cap's own benchmark runs.

| File | Why it is not run |
| --- | --- |
| `desktop-release.yml` | Needs Cap's signing, notarization, CrabNebula, SignPath and updater secrets; publishes to CrabNebula. Reference for `loom-release.yml`. |
| `instant-reliability.yml` | Instant Mode is hidden in Loom v1. |
| `gpui-bench.yml`, `gpui-app-bench.yml` | Benchmarks, not tests. |
| `gpui-profile.yml` | Profiling. |
| `perf-budget.yml`, `performance-regressions.yml` | Performance budgets against Cap's main branch and fixture repo. |
| `baseline-diff.yml` | Compares against Cap's own engine-verify baseline runs. |
| `linux-desktop-reliability.yml` | Linux is not shipped. |

Workflows that only publish, deploy or test products Loom never builds (Cap publish/nightly/promote, Chrome extension, web and media-server Docker images, self-hosting, web database checks, status page, Arch packaging) were deleted. On an upstream merge, resolve a modify/delete conflict on one of them with `git rm <file>` again.

Local CI for Loom is `scripts/loom-ci-local.sh` (GitHub Actions is disabled on the fork).
