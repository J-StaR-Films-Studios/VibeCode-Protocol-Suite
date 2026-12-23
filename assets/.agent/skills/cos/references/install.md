# Install and configure CreativeOS

Use this guide for first setup or a new machine. Confirm the OS, checkout location and paths to be written before proceeding. Reuse an existing checkout if it is the intended install; inspect its Git status and remote first. The maintained app source is [CreativeOS](https://github.com/J-StaR-Films-Studios/CreativeOS). For a fresh install, clone into the agreed location. For example, from the approved parent directory with no existing `CreativeOS` folder:

```sh
git clone https://github.com/J-StaR-Films-Studios/CreativeOS.git CreativeOS
```

Run the platform steps from that checkout. Check `.python-version` and `pyproject.toml` for Python requirements. CreativeOS 2.1.0 requires Python 3.10 or later and its checkout selects 3.10. Keep the environment inside the checkout, separate from system Python. Inspect `git status --short` before and after the install. Editable installs can regenerate tracked `00_System/Scripts/creativeos.egg-info` files. Review those diffs separately from user edits; leave pre-existing changes intact.

## Windows

Use an interactive PowerShell or cmd terminal with Python and pip available. Check `python --version`, then run `python install_cos.py`. The Windows-only installer creates or reuses `.cos-venv`, installs the checkout into it, and offers the setup wizard. When opening the wizard it backs up existing `config.json` and `categories.json`. Confirm the paths the wizard will use before accepting its changes. The installer asks separately before adding `00_System/Bin` to the user PATH; accept only if the user approved that change.

Without a PATH change, use the absolute path to `00_System/Bin/cos.bat` in PowerShell or cmd, or the extensionless `00_System/Bin/cos` in Git Bash. If PATH was changed, check which `cos` a new terminal resolves.

## Linux

With `uv` available and a fresh `.cos-venv` path, run:

```sh
uv venv .cos-venv
uv pip install --python .cos-venv/bin/python -e .
uv pip check --python .cos-venv/bin/python
```

`uv` can obtain the Python version selected by the checkout. If using a system Python that supports `venv` with pip, use `python3 -m venv .cos-venv` and `.cos-venv/bin/python -m pip install -e .` instead. If `venv` failed for lack of `ensurepip`, inspect the partial directory first. Use `uv venv --allow-existing .cos-venv` only to recover that confirmed partial environment, then install as above. Leave an existing working or unidentified environment alone.

Use the absolute `.cos-venv/bin/cos` path without activation or a PATH change. If the user wants a bare `cos` command, first check for an existing one. With approval for the specific launcher path, put an executable shell script named `cos` in an approved directory already on PATH. Use the confirmed checkout path in `exec "/absolute/path/to/CreativeOS/.cos-venv/bin/cos" "$@"` under a `#!/bin/sh` line. Verify the resolved launcher before using it.

The [upstream Linux CLI install notes](https://github.com/J-StaR-Films-Studios/CreativeOS#linux-cli-installation) describe the compatibility patch. In checkouts containing that patch, `cos config edit` uses `EDITOR`, then `VISUAL`, then `vi` on Unix, and accepts editor arguments such as `EDITOR='code --wait'`. Storage discovery and directory scans no longer require Python 3.12's `Path.is_junction()` and work with Python 3.10 and 3.11. Verify only the features you intend to use; CLI setup does not verify the GUI or standalone app.

## Configure each installation

COS resolves `00_System/Config/config.json` relative to its installed package source, not the current directory or the user's home. A fresh checkout can contain example Windows paths and look configured even on Linux. Before changing settings, back up `config.json` and `categories.json` if present, keep existing keys and categories, and confirm the exact absolute paths for this machine. Do not share the virtual environment or copy another machine's absolute paths.

Set `root_path` to the confirmed CreativeOS checkout and `projects_path` to the agreed active-projects directory. Keep a custom `templates_path` if it is valid; the bundled templates are under `00_System/Templates`. Confirm the vault, exports, downloads, archive and Shuttle locations separately. Create missing folders only at approved locations. Use the interactive `cos setup` wizard for approved changes or edit only the approved keys after backing up. Inspect the resulting configuration either way, including keys the wizard may leave unchanged.

Follow the [launcher and configuration checks](../SKILL.md#find-the-installation) from outside the checkout. Verify the expected paths and categories in the output. Setup does not require adopting projects, scanning storage or testing a file move.
