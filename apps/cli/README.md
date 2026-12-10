# cap CLI

Cap screen recording, driven from the command line. The `cap` binary is built for automation and AI
coding agents (Claude Code, Codex, OpenCode, Cursor): every command speaks JSON, errors are
machine-readable, and recordings have an explicit start/stop lifecycle.

## Install

In Cosmoxyn Loom the CLI ships inside the app as `cap-cli` (`Cosmoxyn Loom.app/Contents/MacOS/cap-cli` on
macOS, next to `CosmoxynLoom.exe` on Windows). Call it by that path; it is not linked onto your PATH, so it
never collides with a Cap install. New versions come with the app installer from the GitHub Releases page.

## Agent integration

A ready-made skill lives at [`skill/cap/SKILL.md`](./skill/cap/SKILL.md). For Codex, Claude Code, or Cursor,
install the skill and local MCP server together for exactly one current agent:

```sh
cap agents install --target <codex|claude|cursor> --component all --dry-run --json
cap agents install --target <codex|claude|cursor> --component all --yes --json
```

Use one concrete target in both commands. The installer writes the global Cap skill and merges a local
`cap mcp serve` entry without replacing unrelated agent configuration. Restart the agent after installation
so new sessions load both components. The skill persistently routes Cap tasks through MCP or CLI before
browser automation or computer-use tools, while command details remain authoritative in `cap guide --json`.

OpenCode and other shell-capable agents can use the CLI directly. Follow the agent setup documentation to
merge the documented local MCP entry for clients that support stdio MCP servers.

## The output convention (read this first)

- Pass `--json` (a global flag) to **any** command for machine-readable JSON on **stdout**. A command's
  own `--format json` works too; `--json` is the order-insensitive shortcut (`cap --json targets` and
  `cap targets --json` both work).
- **stdout** is the authoritative result. **stderr** is human-readable logs plus a final
  `error: <message>` line on failure.
- Failures exit **non-zero**. In `--json` mode a final object/event carries an `error` string field, so
  a single `"error" in obj` check detects failure across every command. clap usage/parse errors exit `2`.
- `record` and `export` stream **newline-delimited JSON (NDJSON)** events on stdout.
- Fetch the full machine-readable contract any time with **`cap guide --json`**.

## Authentication

`cap upload` **reuses the login the Cosmoxyn Loom app already stored** and the YouTube channel connected in
Settings → YouTube (the refresh token is read from the OS keychain item the app wrote; macOS asks once to
allow `cap-cli`). Check with `cap auth status --json`; it never prints the secret.

The video goes to YouTube as **Unlisted** with the same resumable upload code as the app's Share button, the
Cosmoxyn Loom server saves the record, and the command prints the **watch link** `https://<server>/v/<id>`
(never the YouTube URL). For headless use set `LOOM_API_KEY`. The server is taken from `LOOM_SERVER_URL`,
else the app's configured server, else the server this build was made for.

## Environment variables

| Variable             | Used by               | Notes                                                                          |
| -------------------- | --------------------- | ------------------------------------------------------------------------------ |
| `LOOM_API_KEY`       | `upload`              | Cosmoxyn Loom API key. Optional when signed into the app. Alias `CAP_API_KEY`. |
| `LOOM_SERVER_URL`    | `upload`              | Server base URL. Defaults to the app's server. Alias `CAP_SERVER_URL`.         |
| `CAP_NO_MODIFY_PATH` | `desktop install-cli` | Set to skip editing shell profiles / user PATH.                                |

## Typical agent workflow

```sh
cap doctor --json                          # verify permissions & capture readiness (exits 0; read `ok`/`captureReady`)
cap targets --json                         # discover screens/windows/cameras/mics (ids feed the next steps)
cap record start --screen <id> --json --detach  # start in the background -> {"type":"started","recordingId","pid","path"}
# ... the agent performs whatever it needs to capture ...
cap record stop --id <recordingId> --json  # finalize -> {"type":"stopped","path","recordingMetaExists":true}
cap project validate <path.cap> --json     # confirm the recording is complete before exporting
cap export <path.cap> --output out.mp4 --json
cap upload out.mp4 --json                   # -> {"type":"uploaded","id","link":"…/v/<id>","youtubeVideoId","recordStatus"}
```

`cap upload <path.cap> --export --json` will export a project to its default output and upload it in one
step.

## Commands

- `cap record start` / `record stop` / `record status` — record (foreground, or `--detach` for background) and manage sessions.
- `cap export` — render a `.cap` project to mp4/gif/mov. Here `--format` selects the **container**; use `--json` for machine-readable output.
- `cap screenshot` — capture a still of a screen/window (`--json` → `{path,width,height}`).
- `cap targets` (`screens`/`windows`/`cameras`/`mics`) — enumerate capture inputs.
- `cap project inspect` / `validate` / `config get|set` — inspect and edit `.cap` projects.
- `cap recordings list` — list `.cap` recordings across Desktop's current, default, and previously used storage folders. Use `--dir <path>` to list only that directory.
- `cap upload` — share a `.cap` project or MP4 through YouTube (Unlisted) and get the `/v/<id>` watch link.
  `--progress` streams `{"type":"progress","phase","percent"}` events; a recording shorter than 1 s is refused;
  `--video-id` is not supported.
- `cap update` — print and open the Cosmoxyn Loom releases page; it downloads nothing.
- `cap doctor` / `version` / `guide` — diagnostics, version info, and the agent capability manifest.
- `cap automations list` — list the automation rules configured in Cap Desktop that the CLI honors.
- `cap desktop status|install-cli|uninstall-cli` — manage the `cap` shim on PATH.
- `cap completions <shell>` — shell completion scripts (bash/zsh/fish/powershell).

## Automations

Automations are `trigger → (conditions) → actions` rules authored in Cap Desktop (Settings →
Automations) and persisted to its store. Because the CLI shares that store (and the `cap-automation`
engine), it runs the same rules automatically after `cap screenshot`, a `cap record` finish, and
`cap upload` — e.g. "on screenshot, save a copy to `~/Shots` and POST a webhook". Clipboard, OCR,
notification, and open-editor actions are desktop-only and are skipped on the CLI; everything else
(save, export, upload, run command, webhook, reveal, apply preset, delete) runs. Inspect the active
rules with `cap automations list --json`.

Run `cap --help` or `cap <command> --help` for full flag documentation.
