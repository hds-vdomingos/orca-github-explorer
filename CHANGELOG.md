# Release notes

## 0.8.8 · 2026-12-17

- Rewrote the setup guide and refreshed the marketplace screenshots, with larger, more readable sidebar views.
- Corrected singular and plural counts in the sidebar.

## 0.8.7 · 2026-12-17

- Put active runs and items needing attention first, and hide overview sections without relevant data.
- Explore a 14-day workflow history chart, daily breakdown and a dedicated insights view.
- Keep job details current while a run is open, and explain queued jobs and their missing steps.
- Updated the README and marketplace screenshots for the new overview.

## 0.8.6 · 2026-12-17

- See GitHub.com service health, active workflow jobs and refreshed PR status in the overview.
- Scan attention counts and recent run insights, with coverage and unavailable data clearly marked.
- Return from run, PR and issue details to the screen that opened them, including after a panel reload.

## 0.8.5 · 2026-12-16

- Improved marketplace images with a distinct cover, clearer previews and a realistic narrow-sidebar view.

## 0.8.4 · 2026-12-16

- Updated the README and marketplace previews to show the Overview dashboard and current interface.

## 0.8.3 · 2026-12-16

- Added a clickable recent CI history and a visual breakdown of pull request review decisions to the overview.
- Added subtle interaction feedback with a reduced-motion alternative.

## 0.8.2 · 2026-12-16

- Added a compact repository overview for direct review requests, assigned issues, the current branch PR and the latest default-branch workflow.
- PRs now show GitHub’s review, check, merge and queue state, plus unresolved review-thread counts when available.

## 0.8.1 · 2026-12-15

- Request merges through GitHub’s asynchronous API, including merge queues and stacked pull requests. The confirmation explains that a stack may include other pull requests.
- Include issue type, parent, sub-issues and blockers in issue context when available, and link to inline review threads on GitHub.

## 0.8.0 · 2026-11-29

- Run workflows with branch-specific inputs, rerun failed jobs, cancel runs, search logs and download artifacts.
- Inspect pull request diffs, comment on changed lines, submit reviews and merge against the reviewed commit.
- Create issues, reply, update labels and assignees, and close issues. The compact Actions toolbar keeps the run list in view.

## 0.7.16 · 2026-11-28

- On workspace switches, the visible sidebar checks focus every 400 ms and reads the matching local snapshot while the worker refreshes. Switching also closes the previous repository’s detail view.

## 0.7.15 · 2026-11-28

- Restore local snapshots for the three most recently refreshed repositories, scoped to the GitHub credential.
- Show fresh lists before fetching discussion and job details. Revalidate GitHub list pages with ETags and reuse unchanged issue context and completed job details.

## 0.7.14 · 2026-11-28

- Scope sidebar data to the focused worktree and hide cached data from the previous repository on a switch.
- Resolve a folder workspace to its single registered child Git checkout.

## 0.7.13 · 2026-11-28

- Opening the sidebar starts the sync worker, and visible panels keep it awake. Refresh context now requests fresh GitHub data.

## 0.7.12 · 2026-11-28

- Added screenshots of a failed CI job with a check annotation and a pull request with its branch and description.
- Made the published plugin the default installation path in the README.

## 0.7.11 · 2026-11-28

- Added marketplace previews of the Actions and Issues views using illustrative data.
- Clarified how GitHub sign-in and private plugin storage work before installation.

## 0.7.10 · 2026-11-28

- Fixed the sidebar staying on “Loading…” after the worker had fetched GitHub data. The panel reads Orca’s private plugin storage and picks up new snapshots while it is open.
- The installed worker keeps repository data out of the plugin folder. The distributable starts with an empty cache and includes the compiled worker, installation guide, and MIT license.
- Added support for the Linux Orca CLI name and Windows batch launcher. Repository matching handles Windows drive letters, UNC paths, and spaces.
- Updated the manifest for Orca Desktop 1.4.246 or later. Orca derives the public plugin identity from the publishing repository owner. Users moving from a development copy may see a fresh approval prompt and a separate plugin cache.
