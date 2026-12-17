# GitHub Explorer for Orca

Keep an eye on GitHub without leaving your worktree. GitHub Explorer puts workflow runs, pull requests and issues in Orca's right sidebar. Focus a different worktree and the sidebar follows it.

![The overview shows a review request and a running workflow. The data is illustrative.](media/cover.png)

## Get started

You need Orca Desktop 1.4.246 or later, Git and the GitHub CLI on the machine running Orca.

1. In Orca, register the CLI under **Settings → General**.
2. In a terminal, run `gh auth status`. If you are not signed in, run `gh auth login` and choose an account that can read your repository.
3. Install the plugin:

   ```sh
   orca plugin install hds-vdomingos/orca-github-explorer
   ```

   On Linux, use `orca-ide` in place of `orca`. Review the permissions Orca prints, then run its approval command.
4. Open a GitHub worktree in Orca and select **GitHub Explorer** in the right sidebar. The repository and branch should appear at the top. Select a run, pull request or issue to open its details; **Back** returns to the previous view.

For a folder workspace containing several Git checkouts, focus the checkout you want to inspect. A folder with one registered checkout can use that checkout directly.

## Follow a run

The overview shows work in progress and review requests first. Select a run to see its jobs and steps. A queued job is marked separately while it waits for GitHub; its steps appear after they become available. From the Actions tab you can run a workflow, rerun jobs, cancel a run, search logs and download artifacts.

![A failed workflow job shows the failing step and an annotation. The data is illustrative.](media/run-detail.png)

The 14-day chart groups runs by their creation date in UTC. Open **Daily breakdown** for the counts, or **View detailed insights** for recent pass rates. The chart fetches up to 1,000 runs and marks incomplete or failed history. Other overview lists contain up to 100 items, so their counts and rates can be incomplete.

![The 14-day workflow chart shows daily outcomes and a link to detailed insights. The data is illustrative.](media/insights.png)

## Work with pull requests and issues

The PR tab shows review decisions, checks, merge state and unresolved review threads when GitHub supplies them. Open a PR to read its diff, comment on a line, submit a review or request a merge. Reviews and merges use the commit you inspected. Direct review requests appear in the overview; team requests are not included.

The Issues tab lets you create and reply to issues, change assignees or labels, and close an issue. **Copy context** includes available relationships such as parent issues and blockers. **Work on issue** prepares a terminal command to create a worktree; review and run the command yourself.

## Refreshing and access

While the panel is visible, Actions and PR status refresh about every 8 seconds when a workflow is active and every 30 seconds otherwise. Issue data refreshes on the longer full-sync cycle. The history chart refreshes approximately every 15 minutes. Refreshes slow down when the panel is hidden or a request fails. If a refresh fails, the panel keeps the last successful data and marks it as stale.

The plugin reads the focused workspace and its Git origin, then calls GitHub using your GitHub CLI sign-in. If that is unavailable, it can use a token stored in Orca's plugin secrets. GitHub actions that change data require confirmation in the panel. Writes are limited to GitHub.com and the repository shown in the panel. The plugin also requests access to its own storage and secrets, workspace information and notifications. It caches repository details in Orca's private plugin storage; downloaded artifacts go to your Downloads folder.

## Troubleshooting

- **No repository shown:** focus a worktree with a GitHub `origin`. Run `git remote get-url origin` in that worktree to check it.
- **GitHub data is missing:** run `gh auth status`, then `gh repo view` in the worktree using the same account. Make sure that account can read the repository.
- **Data is stale:** run **GitHub Explorer: Refresh now** from Orca's command palette. If it still fails, check your connection and `orca plugin logs hds-vdomingos.github-explorer` (`orca-ide` on Linux).
- **A job has no steps:** it may still be queued. Open the run to check its status, or follow its GitHub link for the full record. Job details are prefetched for a subset of recent runs.

Verify the Orca CLI connection with `orca status` (`orca-ide status` on Linux).

## License

[MIT](LICENSE). Maintained by Vitor Domingos (vd@prt.sc). See the [release notes](CHANGELOG.md).
