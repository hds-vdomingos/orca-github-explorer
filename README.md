# GitHub Explorer for Orca

Run GitHub Actions, review and merge pull requests, and manage issues from the Orca sidebar for your focused worktree.

![Illustrative overview and pull request views in the Orca sidebar](media/overview.png)

*Screenshots show illustrative data.*

## What you can do

| Tab | What you can see and do |
| --- | --- |
| Overview | See active and failed runs, review requests, PR checks, recent workflow insights and GitHub.com service health. Select an item to inspect it; Back returns to the screen you came from. |
| Actions | Dispatch workflows with branch-specific inputs, browse older runs, rerun or cancel runs, search run logs, and download artifacts. |
| PRs | Read changed files, comment on diff lines, approve or request changes, and request a merge with a head-commit check, including merge queues and stacked pull requests. |
| Issues | Create issues, reply, change assignees and labels, or close an issue. **Work on issue** prepares a worktree command for you to review and run. |

The sidebar follows the focused worktree. A folder workspace can display its single registered child Git checkout. If the folder contains multiple registered checkouts, focus the one you want to inspect. Writes are restricted to github.com and the repository displayed in the panel; PR comments, reviews, and merges are pinned to the loaded PR head commit.

The worker keeps local snapshots for the three most recently refreshed repositories. Returning to a repository can show its last snapshot while the worker checks GitHub for changes. On a first visit, lists appear before issue discussions and workflow jobs finish loading.

The overview is limited to loaded items, and direct review requests do not include team requests. PR status is shown only when GitHub reports it for the same head commit.

Issue context includes type, parent, sub-issues and blockers when GitHub makes them available. Merge requests can include open downstack pull requests; check GitHub for pending results.

The worker requests up to 100 entries per list. Detailed job information and issue context are prefetched for a subset. The panel trims detail to fit Orca’s storage limit. Use the GitHub link for the full record.

![Issue detail with copy context and worktree actions, using illustrative data](media/issue.png)

[Explore recent insights](media/insights.png) · [See recent Actions](media/actions.png) · [Inspect a failed CI job](media/run-detail.png) · [Explore a pull request](media/pr-detail.png)

## Live dashboard

The overview puts active runs and items needing attention first. Empty sections stay hidden; select an item to inspect it. Statistics and charts follow below. The 14-day UTC workflow chart fetches up to 1,000 runs and shows a daily breakdown, with incomplete or failed history labelled. History refreshes approximately every 15 minutes; the chart groups runs by their creation date. Insights compare pass rates for the last two seven-day periods and show up to three workflows over 14 days; they use only loaded runs and may be incomplete. The overview also shows GitHub.com service health and active incidents, active workflow runs and completed job counts, and PR review and check status. GitHub.com service status is shown where available. Select a run or PR to inspect its details.

While the panel is visible, the worker refreshes Actions and PR status about every 8 seconds when workflows are active and every 30 seconds otherwise. Select a run, pull request or issue to open its details; Back returns to the previous overview or list, even after the panel reloads. It slows down when the panel is hidden or a refresh fails. Issues refresh on the longer full-sync cycle. Times in the dashboard show the last successful Actions and PR updates; a failed refresh retains and labels the last known data. GitHub.com service health is checked at most once per minute. Updates are polling-based, not instantaneous.

Select **View detailed insights** to open the insights view, then **Back to overview** to return. In a run detail, a queued job is highlighted until GitHub starts it; job steps update while the detail remains open.


## Install and use

Uses your existing GitHub CLI sign-in and caches repository details in Orca’s private plugin storage.

1. Install Orca Desktop 1.4.246 or later, Git, and GitHub CLI on the computer that runs the worker. Register the Orca CLI under **Settings → General**.
2. Run `gh auth status`. If needed, run `gh auth login` with an account that can read your repository.
3. Run `orca plugin install hds-vdomingos/orca-github-explorer` (use `orca-ide` on Linux). Review the permissions and run the approval command Orca prints. This installs the published plugin under its stable publisher identity.
4. Focus a worktree whose Git origin points to GitHub.com. Open **GitHub Explorer** in the sidebar and select a tab.

The same archive applies to Windows, macOS, and Linux desktops supported by Orca. Verify the CLI connection with `orca status` on Windows and macOS, or `orca-ide status` on Linux.

## How it uses your data

The worker runs under your OS account. It reads the focused workspace, uses Git to resolve its origin, and queries the GitHub API using the active GitHub CLI credential. If that credential is unavailable, it can use a token saved in Orca’s plugin secret store. Actions dispatch/rerun/cancel, PR comments/reviews/merges, and issue create/reply/assignment/label/close actions send writes to GitHub after an explicit confirmation. Artifact downloads are saved to your Downloads folder. The plugin requests workspace access, notifications, private storage, and private secrets. It caches repository details in Orca’s plugin storage so the sidebar can refresh while it is open.

## Troubleshooting

If the panel stays on **Loading**, confirm the CLI status checks above, focus a GitHub worktree, and run **GitHub Explorer: Refresh now** from Orca’s command palette. Check the repository shown in the header. To diagnose missing lists, run `git remote get-url origin` in the worktree and `gh repo view` with the same account. If the last update stops advancing, use the refresh command to wake the worker.

## License and contact

Maintained by Vitor Domingos (vd@prt.sc). Distributed under the [MIT License](LICENSE). See the [release notes](CHANGELOG.md).
