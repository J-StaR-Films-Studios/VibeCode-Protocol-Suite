---
name: cos
description: Use when installing, configuring or using CreativeOS (COS) on a machine, including starting or adopting projects, syncing Obsidian notes, sorting downloads or exports, restoring archives, or reviewing storage.
author: J StaR Films
coauthored: J StaR Films / Takomi
version: 1.1.0
---

# CreativeOS CLI

Use COS for operations it already owns. Its command output is formatted for people, not a stable JSON API. Look up flags with `cos <command> --help` or `cos help <command>` instead of copying a flag list from this skill. For nested commands, use `cos storage review --help`, `cos category list --help`, and similar forms.

## Find the installation

1. Find the command with `Get-Command cos -All` in PowerShell or `command -v cos` in Bash. Run `cos --help` to confirm it is CreativeOS. If the command is missing or points somewhere unexpected, identify the intended checkout before running anything. From that checkout use the absolute path to the matching launcher: `00_System/Bin/cos.bat` in PowerShell or cmd, `00_System/Bin/cos` in Windows Git Bash, or `.cos-venv/bin/cos` for the Linux install in the guide below. Ask for the location if you cannot identify it.
2. Read [install and configure CreativeOS](references/install.md) for a missing install, first setup or a new machine. Get approval for installation and the exact paths before writing config, creating directories outside the working directory, or changing the user's launcher or PATH. For a usage question, explain the command without installing anything.
3. From outside the CreativeOS checkout, use the intended launcher to run `cos config show --full`, `cos config paths`, `cos config validate` and `cos category list --enabled`. Confirm that the reported `root_path`, `projects_path`, categories and paths match the machine and the task. An unplugged shuttle drive can fail validation without blocking a command that uses only a valid projects path. Inspection can update local logs or the cached storage reminder timestamp.

Before a write, verify the project and resolved destination. The current directory may be a different repo, not a COS project. Check command help and read the output as well as the exit code: some commands print an error and return normally. Inspect the resulting files to confirm what changed.

## Across machines

The Takomi `cos` skill is bundled documentation. Updating it does not install CreativeOS or transfer projects, vaults, media or config. Set up CreativeOS on each machine with its own paths. `cos sync` copies notes between the configured projects and vault folders; it is not machine-to-machine sync. `cos travel` copies a project to the configured Shuttle destination. A local Shuttle directory is neither a backup nor a second copy on another machine. For work that needs to move, confirm the approved Git remote, shared storage or physical drive and verify the copy on the receiving machine.

## Pick the command

| Need | Command | What to check before running |
|---|---|---|
| Inspect COS | `cos --help`, `cos config show`, `cos config paths`, `cos config validate`, `cos category list` | These inspect configuration; validation may fail on optional disconnected paths. |
| Review storage | `cos storage` or `cos storage review` | Uses the saved index. `--refresh` and `cos storage scan` walk projects and update the index. `cos storage schedule` changes a Windows scheduled task unless using `--status`. None of these delete project files. |
| Create a project | `cos new "Name" -c Code` | Get the category from `category list`. Confirm the destination, particularly the current directory: when run inside `projects_path`, `new` creates under that directory instead of the category folder. `--git` also initializes a repository. |
| Adopt or clone | `cos init`, `cos clone <url>` | `init` writes metadata and notes to the current folder. `clone` fetches from the network and creates a project. Confirm the folder or URL and destination first. |
| Sync notes | `cos sync --dry-run`, then `cos sync` | The preview walks configured projects and reads vault notes without copying files or saving sync state. Normal sync can overwrite the older file, backing up a project file when needed. Review the preview before applying. |
| Open exports | `cos export` | May create per-project export folders before trying to open the file manager. `--simple` uses the month folder instead. |
| Organize files | `cos thumbs`, `cos clean`, `cos sort-exports` | `thumbs` copies images into the gallery. `clean` moves files from the configured Downloads folder. `sort-exports` moves items out of Exports/_Inbox. The latter two have no preview flag. |
| Move between locations | `cos travel`, `cos resurrect <name>` | `travel` copies the active project to the configured shuttle drive. `resurrect` copies an archive project into active projects and removes the archive copy after success. Check both paths and get explicit approval for the move. |
| Change configuration | `cos setup`, `cos config edit`, `cos category add/edit/remove` | These change persisted settings or category definitions; `setup --reset` deletes config files. Use only for an explicitly requested change and preserve existing settings. |
| Open the app | `cos gui`, `cos app` | Starts a local UI process; use only if the user wants the UI. |

CreativeOS checkouts containing [49f8a80](https://github.com/J-StaR-Films-Studios/CreativeOS/commit/49f8a80ebfcfb8669690bdcbe9cfa3b7e4c497f8) use the platform file manager for `export`, `travel`, `resurrect`, `clean`, `thumbs` and `sort-exports`. The opener uses `xdg-open` on Linux, `open` on macOS and `os.startfile` on Windows. Headless Linux prints the destination. A missing, failing or timed-out opener warns without failing completed file work. Older checkouts can report an error after creating folders, copying files or removing the archive copy. Check the source and destination before retrying. Use the checkout revision, not the package version alone, to tell which behavior applies.

This change did not cover GUI or API folder opening. Windows storage scheduling, cleanup and shortcuts remain Windows-specific.

For details beyond `--help`, read `USER MANUAL.md` in the confirmed CreativeOS checkout. Check `00_System/Scripts/cos/commands/` there if actual behavior differs from the manual.

## Finish the task

For a requested write, report the command, the destination, and what changed. If a preview, validation, or command fails, stop and explain the failure rather than trying a different target. Do not treat `--dry-run` as a global COS flag: it is supported for `sync`, not for file-moving commands.
