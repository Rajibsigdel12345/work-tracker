# Work Tracker

See the commits in your git repos that are **not yet in your base branches** (production, main or master, or the ones you choose), grouped by author, branch and repo. Each branch also shows whether its work has reached your environment branches (`development` and `uat` by default), whether merged or cherry-picked there. Optional AI summaries say in plain English what each branch contains.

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
   **Base branches** (optional): the branches you deploy from, comma-separated, such as `production, production-eu`. Work is pending until it is on *all* of them, and each one gets its own chip. Blank means production, else main, else master.
5. **Install git hooks** so that a commit, merge or push refreshes the tracker. The hooks run in the background and do not slow git down. Click it again if you move the folder.

## AI summaries (optional)

Pick one under **AI summaries** in Settings. With `none` you see commit subjects only.

> **Privacy:** commit subjects and dates, branch and repo names, and earlier summaries are sent to whichever provider you choose. Code is sent only if you turn on conflict resolution (see [Merging](#merging)).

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

## Merging

Each branch shows chips such as `uat 8/9` or `not on development`. Click one to merge that branch there, for one service or for all of them. Services where the branch is already on every base branch but never reached that environment are listed too. The merge uses what is pushed to `origin` and happens in a temporary worktree, so your own checkout and local branches are never touched. The result is pushed to `origin` (never forced), and is reported as pushed only after the remote branch is seen to contain it.

- Only feature branches can be merged, and only into your environment branches or a base branch. Long-lived branches are never merged into each other.
- **Conflicts** are shown like in VS Code: accept current, incoming or both, or type the result. **Open in editor** opens the file in VS Code (or a plain text editor); save it, then press **Resolve from editor**.
- **Let the chosen AI resolve merge conflicts** (Settings, off by default) fills in a proposal for each conflict. A command-line tool edits the conflicted files itself in the temporary worktree and can read the rest of that checkout. An HTTP API gets only the conflicting block, the ancestor version, about 30 lines around it and recent commit subjects; files that look like secrets (`.env`, keys, names with "secret" or "credential") are left to you.
- **Ask me before pushing a merge**: *Always* (default), *Only if there were conflicts* (a clean merge is merged and pushed in one go), or *Only if a resolution looks doubtful*. Doubtful means the AI is unsure, left out a changed line, wrote a line found in neither branch, or produced Python or JSON that does not parse. Those always ask. So do merges into a base branch, unless you tick **Push clean merges into base branches without asking too**; one with conflicts still asks.
- Different services merge at the same time, 3 by default (**Settings → Services merged at the same time**, 1 to 8). Merges in the same service wait in line, also while one of them waits for your review. A merge that waits for review does not use up a slot.
- **Commit hooks** run on the merge commit before anything is pushed, and are never skipped. If the merged branches have no `.pre-commit-config.yaml`, the one from another long-lived branch of the same repo is used for the check, without committing it. If a hook only reformats files (pre-commit with black, isort, ...), its changes are staged and the commit is retried. If it reports an error it cannot fix itself (flake8, ...) and AI resolution is on, the AI fixes the reported files and the fix is shown for approval. Only with *Only if a resolution looks doubtful* is a fix pushed without asking, and never into a base branch. An HTTP API gets the hook's output and the reported file (long files: only the lines around each error).
- Resolutions you approve are remembered in `merge_resolutions.json` in the data folder and offered again when the same conflict appears on the next branch.

Deleted, renamed and binary conflicts need a manual merge. No tests are run: a merge without conflicts can still break the code.

## Cleaning up merged branches

**Clean up merged branches** (on the Branches and Services pages) lists the branches whose last commit is on *every* base branch, and deletes the ones you tick, from `origin` and from your computer. It warns when a branch is not merged into an environment branch, is still pending in another service, or may be brand new (it sits on a base branch without a merge commit).

- Base, environment and other long-lived branches are never listed. A local branch that is checked out is kept.
- Everything is checked again after a fetch, and the server refuses the delete if someone pushed to the branch in the meantime.
- A repo that lacks one of your base branches is skipped.
- Branches that were only cherry-picked or squashed are not listed: git cannot prove they are fully merged.
- Each deletion is written to `deleted_branches.log` in the data folder with its commit. To restore one: `git push origin <commit>:refs/heads/<branch>`.

A custom agent that can edit files needs an `"edit_argv"` command line, unless its `argv` follows the Claude Code or Codex pattern.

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
