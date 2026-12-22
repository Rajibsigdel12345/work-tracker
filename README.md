# Work Tracker

See the commits in your git repos that are **not yet in your base branch** (production, main, master, or one you choose), grouped by author, branch and repo. Each branch also shows whether its work has reached your environment branches (`development` and `uat` by default), whether merged or cherry-picked there. Optional AI summaries say in plain English what each branch contains.

It is one Python file plus a small web page, using only the standard library.

## Requirements

- Windows 10 or 11 (main platform), or Linux. macOS should work but is untested
- [Python](https://www.python.org/downloads/) 3 (tested on 3.15) and [Git](https://git-scm.com/download/win), both on your PATH
- Microsoft Edge, Google Chrome or Chromium for the app window; otherwise it opens in your default browser
- On Linux and macOS, use `python3` wherever this page says `python`

## Start

On Windows you can skip Python: download `WorkTracker.exe` from the [latest release](https://github.com/Rajibsigdel12345/work-tracker/releases/latest) and run it.

```sh
git clone https://github.com/Rajibsigdel12345/work-tracker.git
cd work-tracker
python tracker.py
```

A window opens. Go to **Settings**:

1. **Choose root folder**: the folder that holds your repos. Only the git repos directly inside it are tracked.
2. **Remote to track** (optional): part of a remote URL, such as `github.com/your-org/`. Blank means every repo.
3. **Analyse**: *Remote* looks at what is pushed to `origin`. *Local + remote* also includes unpushed work.
4. **Save settings**. It scans right away.
5. **Install git hooks** so that a commit, merge or push refreshes the tracker. The hooks run in the background and do not slow git down. Click it again if you move the folder.

## AI summaries (optional)

Pick one under **AI summaries** in Settings. With `none` you see commit subjects only.

> **Privacy:** commit subjects and dates, branch and repo names, and earlier summaries are sent to whichever provider you choose.

### Any OpenAI-compatible HTTP API

Choose `api`, fill in the three fields and press **Save & test AI**.

| Provider | API base URL | Key |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | required |
| OpenRouter | `https://openrouter.ai/api/v1` | required |
| Ollama (local) | `http://localhost:11434/v1` | none |
| LM Studio (local) | `http://localhost:1234/v1` | none |

The key is stored **in plain text** in the workspace's `config.json`. To keep it out of that file, leave the field blank and set the `WORK_TRACKER_API_KEY` environment variable. Changing the URL clears the saved key.

### A command-line tool

Claude Code (`claude`), Codex (`codex`), Gemini CLI (`gemini`) and Qwen Code (`qwen`) are detected on your PATH and listed in Settings. Sign in to the tool first, then pick it and press **Save & test AI**. The Gemini entry is untested. To add another, put this in the workspace's `config.json`:

```json
"custom_agents": {
  "my-tool": { "argv": ["my-tool", "--print"], "stdin": true }
}
```

The prompt is piped to the command (`"stdin": true`) or replaces `{prompt}` in `argv`. The reply is read from its output.

To use other environment branches, set `"env_branches": "staging,qa"` in the workspace's `config.json`. To keep other long-lived branches out of the branch lists, set `"ignore_branches": "release,hotfix"`. Reopen the app after editing either.

## Commands

```text
python tracker.py                    open the window
python tracker.py serve [port]       serve the dashboard without opening a window
python tracker.py scan               fetch and scan now
python tracker.py analyze [branch]   write the AI summaries
python tracker.py install-hooks      add the git hooks
python tracker.py config root <dir>  also: remote, agent, api_url, api_model
```

## Workspaces

**Settings → Create & open** makes a separate workspace with its own root folder, filters and results, in its own window.

## Where data lives

Run from source, settings and results are stored beside `tracker.py` (ignored by git). Workspaces live in `%LOCALAPPDATA%\WorkTracker\workspaces\<name>` (`~/WorkTracker/workspaces/<name>` on Linux and macOS).

## Build a standalone app (optional)

[PyInstaller](https://pyinstaller.org) builds for the system it runs on: build the Windows exe on Windows, the Mac binary on a Mac and the Linux binary on Linux.

**Windows** (PowerShell or cmd)

```sh
pip install pyinstaller
pyinstaller --onefile --noconsole --name WorkTracker --add-data "index.html;." --add-data "app.js;." --add-data "app.css;." tracker.py
```

The result is `dist\WorkTracker.exe`. It is not code-signed, so Windows may warn on first run.

## Updates

Ready-built Windows exes are on the [releases page](https://github.com/Rajibsigdel12345/work-tracker/releases). When a newer release exists, the sidebar shows **Update to vX**; **Check for updates** there checks on demand. Clicking it downloads the exe, checks its SHA-256 against the release and then offers **Restart now**: the new version takes over the same window and re-runs any analysis the restart interrupted. Closing the app applies the update too. From source, use `git pull`.

The check is one request to `api.github.com` when the dashboard opens and sends no data about your repos. Set `WORK_TRACKER_NO_UPDATE_CHECK=1` to turn off the automatic check.

**Linux** (running from source is tested; this build is not)

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install pyinstaller            # needs binutils: sudo apt install binutils python3-venv
pyinstaller --onefile --name work-tracker --add-data "index.html:." --add-data "app.js:." --add-data "app.css:." tracker.py
./dist/work-tracker
```

**macOS** (not tested)

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install pyinstaller
pyinstaller --onefile --name work-tracker --add-data "index.html:." --add-data "app.js:." --add-data "app.css:." tracker.py
./dist/work-tracker
```

macOS may block an unsigned binary that was downloaded; one you build yourself runs normally.

A built app keeps its data in `%LOCALAPPDATA%\WorkTracker` on Windows and `~/WorkTracker` on Linux and macOS. After building, click **Install git hooks** again so the hooks point at the new file.

## Tests

```sh
python test_hooks.py
```

## License

[MIT](LICENSE)
