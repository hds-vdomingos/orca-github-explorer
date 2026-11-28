# GitHub Explorer for Orca

Switch worktrees and GitHub Explorer follows. Check recent CI runs, browse open PRs, and copy issue context for your coding agent from Orca’s sidebar.

![Actions tab with illustrative workflow runs](media/actions.png)

## What you can do

| Tab | What you can see and do |
| --- | --- |
| Actions | Filter recent workflow runs. Select a run for its branch, commit, status, and available job details. Open Orca’s native Checks panel for checks on the current branch. |
| PRs | Filter open pull requests, read their cached descriptions, and copy their GitHub links. |
| Issues | Filter open issues, read their descriptions, and copy a GitHub link or prefetched discussion context. **Work on issue** prepares a worktree command for you to review and run. |

The sidebar follows the focused worktree. A folder workspace can display its single registered child Git checkout. If the folder contains multiple registered checkouts, focus the one you want to inspect.

The worker keeps local snapshots for the three most recently refreshed repositories. Returning to a repository can show its last snapshot while the worker checks GitHub for changes. On a first visit, lists appear before issue discussions and workflow jobs finish loading.

The worker requests up to 100 entries per list. Detailed job information and issue context are prefetched for a subset. The panel trims detail to fit Orca’s storage limit. Use the GitHub link for the full record.

![Issue detail with copy context and worktree actions, using illustrative data](media/issue.png)

[Inspect a failed CI job](media/run-detail.png) · [Explore a pull request](media/pr-detail.png)

## Install and use

Uses your existing GitHub CLI sign-in and caches repository details in Orca’s private plugin storage.

1. Install Orca Desktop 1.4.246 or later, Git, and GitHub CLI on the computer that runs the worker. Register the Orca CLI under **Settings → General**.
2. Run `gh auth status`. If needed, run `gh auth login` with an account that can read your repository.
3. Run `orca plugin install hds-vdomingos/orca-github-explorer` (use `orca-ide` on Linux). Review the permissions and run the approval command Orca prints. This installs the published plugin under its stable publisher identity.
4. Focus a worktree whose Git origin points to GitHub.com. Open **GitHub Explorer** in the sidebar and select a tab.

The same archive applies to Windows, macOS, and Linux desktops supported by Orca. Verify the CLI connection with `orca status` on Windows and macOS, or `orca-ide status` on Linux.

## How it uses your data

The worker runs under your OS account. It reads the focused workspace, uses Git to resolve its origin, and queries the GitHub API using the active GitHub CLI credential. If that credential is unavailable, it can use a token saved in Orca’s plugin secret store. The plugin requests workspace access, notifications, private storage, and private secrets. It caches repository details in Orca’s plugin storage so the sidebar can refresh while it is open.

## Troubleshooting

If the panel stays on **Loading**, confirm the CLI status checks above, focus a GitHub worktree, and run **GitHub Explorer: Refresh now** from Orca’s command palette. Check the repository shown in the header. To diagnose missing lists, run `git remote get-url origin` in the worktree and `gh repo view` with the same account. If the last update stops advancing, use the refresh command to wake the worker.

## License and contact

Maintained by Vitor Domingos (vd@prt.sc). Distributed under the [MIT License](LICENSE). See the [release notes](CHANGELOG.md).
