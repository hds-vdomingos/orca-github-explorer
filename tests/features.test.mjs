import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { GitHubService } from '../dist/github/client.js'
import { handleCollaborationOperation } from '../dist/github/collaboration-operations.js'
import { buildIssueContextMarkdown } from '../dist/domain/context-builder.js'

test('merge requests preserve the reviewed SHA and use the queue-aware API', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(calls.length === 1 ? { head: { sha: 'abc' } } : { status: 'pending', details: { uuid: '123' } }), { status: calls.length === 1 ? 200 : 202 })
  }
  const result = await handleCollaborationOperation({ ref: { owner: 'o', repo: 'r' }, token: 'test', fetchImpl }, 'mergePullRequest', { number: 7, expectedHeadSha: 'abc', mergeMethod: 'squash' })
  assert.equal(result.status, 'pending')
  assert.match(calls[1].url, /\/pulls\/7\/merge-async$/)
  assert.deepEqual(JSON.parse(calls[1].init.body), { sha: 'abc', merge_method: 'squash', merge_action: 'default' })
})

test('issue context includes relationships and reports truncation', async () => {
  const ref = { owner: 'o', repo: 'r', number: 7 }
  const issue = { number: 7, id: 7, title: 'Bug', state: 'open', html_url: 'https://github.com/o/r/issues/7', updated_at: '2026-01-01', user: null, labels: [], assignees: [], milestone: null, body: '' }
  const relations = { issueType: { name: 'Bug' }, parent: null, subIssues: { totalCount: 0, nodes: [] }, blockedBy: { totalCount: 2, nodes: [{ title: 'Blocker', url: 'https://github.com/o/r/issues/8', state: 'OPEN' }] } }
  const fetchImpl = async (url) => new Response(JSON.stringify(url.endsWith('/graphql') ? { data: { repository: { issue: relations } } } : issue))
  const result = await new GitHubService({ token: 'test', fetchImpl }).getIssue(ref, 0)
  const markdown = buildIssueContextMarkdown(result, ref)
  assert.match(markdown, /Type: Bug/)
  assert.match(markdown, /\[Blocker\]\(https:\/\/github.com\/o\/r\/issues\/8\)/)
  assert.match(markdown, /showing 1 of 2/)
})

test('panel script parses and warns before stacked merges', () => {
  const panel = readFileSync('panel.html', 'utf8')
  new Script(panel.match(/<script>([\s\S]*?)<\/script>/)[1])
  const operations = readFileSync('dist/host/panel-operations.js', 'utf8')
  assert.match(operations, /may merge other open pull requests below it in a stack/)
})

test('PR status is attached only to the same head commit', async () => {
  const { applyDashboardStatus } = await import('../dist/github/client.js')
  const prs = [{ number: 1, headSha: 'same' }, { number: 2, headSha: 'old' }, { number: 3 }]
  const rich = (number, headRefOid) => ({ number, headRefOid, mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED', reviewRequests: { nodes: [{ requestedReviewer: { login: 'me' } }], pageInfo: { hasNextPage: false } }, reviewThreads: { nodes: [{ isResolved: false }], pageInfo: { hasNextPage: true } }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] }, mergeQueueEntry: null })
  applyDashboardStatus(prs, { viewer: { login: 'me' }, repository: { pullRequests: { nodes: [rich(1, 'same'), rich(2, 'new')] } } })
  assert.deepEqual({ checks: prs[0].status.checks, requested: prs[0].status.requested, unresolved: prs[0].status.unresolved, partial: prs[0].status.threadsPartial }, { checks: 'FAILURE', requested: true, unresolved: 1, partial: true })
  assert.equal(prs[1].status, undefined)
  assert.equal(prs[2].status, undefined)
})

test('dashboard query errors do not look like an empty dashboard', async () => {
  const gh = new GitHubService({ token: 'test', fetchImpl: async () => new Response(JSON.stringify({ errors: [{ message: 'denied' }] })) })
  await assert.rejects(gh.getDashboardStatus({ owner: 'o', repo: 'r' }), /unavailable/)
})

test('dashboard visual categories preserve unknown and failed states', () => {
  const panel = readFileSync('panel.html', 'utf8')
  const run = panel.match(/function runVisualStatus\(label\) \{([\s\S]*?)\n      \}/)[1]
  const review = panel.match(/function reviewVisualStatus\(decision\) \{([\s\S]*?)\n      \}/)[1]
  const runBucket = new Function('label', run)
  const reviewBucket = new Function('decision', review)
  assert.equal(runBucket('timed_out'), 'failure')
  assert.equal(runBucket('cancelled'), 'other')
  assert.equal(runBucket('running'), 'running')
  assert.equal(reviewBucket('APPROVED'), 'approved')
  assert.equal(reviewBucket(null), 'unknown')
  assert.equal(reviewBucket('REVIEW_REQUIRED'), 'required')
})


test('GitHub service status is cached, reports incidents, and preserves stale data on failure', async () => {
  const { githubHealth } = await import('../dist/host/plugin-runtime.js')
  let calls = 0
  const fetchStatus = async () => { calls++; return new Response(JSON.stringify({ status: { description: 'Minor outage', indicator: 'minor' }, incidents: [{ name: 'Actions delayed' }] })) }
  const health = await githubHealth({ owner: 'o', repo: 'r' }, null, fetchStatus)
  assert.deepEqual(health.incidents, ['Actions delayed'])
  assert.equal((await githubHealth({ owner: 'o', repo: 'r' }, health, fetchStatus)).description, 'Minor outage')
  assert.equal(calls, 1)
  const stale = await githubHealth({ owner: 'o', repo: 'r' }, { ...health, attemptedAt: '2020-01-01' }, async () => { throw new Error('offline') })
  assert.equal(stale.error, true)
  assert.equal(stale.checkedAt, health.checkedAt)
  assert.equal(await githubHealth({ host: 'enterprise.example', owner: 'o', repo: 'r' }, null, fetchStatus), null)
})

test('dashboard statistics preserve incomplete PR data and compare run periods', () => {
  const panel = readFileSync('panel.html', 'utf8')
  const source = panel.match(/function dashboardStats\(runs, prs, issues, viewer, now\) \{[\s\S]*?\n      \}/)[0]
  const stats = new Function('return ' + source)()
  const now = Date.parse('2026-12-17T12:00:00Z')
  const run = (days, conclusion) => ({ status: 'completed', conclusion, createdAt: new Date(now - days * 86400000).toISOString() })
  const result = stats([run(1, 'success'), run(2, 'failure'), run(3, 'cancelled'), run(8, 'success'), { status: 'queued', createdAt: new Date(now).toISOString() }], [{ status: { requested: true, checks: 'FAILURE' } }, { draft: true }], [{ assignees: ['Me'] }], 'me', now)
  assert.equal(result.active, 1)
  assert.equal(result.failed, 1)
  assert.equal(result.reviewRequests, 1)
  assert.equal(result.incompleteReviews, true)
  assert.equal(result.incompleteChecks, true)
  assert.equal(result.current.rate, 50)
  assert.equal(result.previous.rate, 100)
  assert.equal(result.assigned, 1)
  assert.equal(stats([], [], [], null, now).current.rate, null)
  assert.equal(stats([], [], [], null, now).assigned, null)
})

test('workflow history groups paginated runs and marks the GitHub 1000-run limit', async () => {
  const urls = []
  const fetchImpl = async (url) => {
    urls.push(url)
    const page = Number(new URL(url).searchParams.get('page'))
    const run = (created_at, status, conclusion) => ({ created_at, status, conclusion })
    const workflow_runs = page === 1
      ? [run('2026-12-17T10:00:00Z', 'completed', 'success'), run('2026-12-17T11:00:00Z', 'queued', null)]
      : [run('2026-12-04T00:00:00Z', 'completed', 'failure'), run('2026-12-04T12:00:00Z', 'completed', 'cancelled'), run('2026-12-03T23:59:59Z', 'completed', 'success')]
    return new Response(JSON.stringify({ total_count: 1001, workflow_runs }), { headers: page === 1 ? { link: '<https://api.github.com/next>; rel="next"' } : {} })
  }
  const history = await new GitHubService({ token: 'test', fetchImpl }).getWorkflowHistory({ owner: 'o', repo: 'r' }, Date.parse('2026-12-17T12:00:00Z'))
  assert.equal(urls.length, 2)
  assert.equal(new URL(urls[0]).searchParams.get('created'), '>=2026-12-04')
  assert.deepEqual(history.days[0], { date: '2026-12-04', passed: 0, failed: 1, cancelled: 1, other: 0 })
  assert.deepEqual(history.days[13], { date: '2026-12-17', passed: 1, failed: 0, cancelled: 0, other: 1 })
  assert.equal(history.incomplete, true)
})

test('attention includes only the latest failed run for each workflow', () => {
  const panel = readFileSync('panel.html', 'utf8')
  const source = panel.match(/function latestFailedRuns\(runs\) \{[\s\S]*?\n      \}/)[0]
  const latestFailedRuns = new Function('return ' + source)()
  const rows = [
    { workflowId: 1, createdAt: '2026-12-15T00:00:00Z', status: 'completed', conclusion: 'failure' },
    { workflowId: 1, createdAt: '2026-12-16T00:00:00Z', status: 'completed', conclusion: 'success' },
    { workflowId: 2, createdAt: '2026-12-17T00:00:00Z', status: 'completed', conclusion: 'timed_out' },
    { workflowId: 3, createdAt: '2026-12-17T00:00:00Z', status: 'queued', conclusion: null }
  ]
  assert.deepEqual(latestFailedRuns(rows), [rows[2]])
})
