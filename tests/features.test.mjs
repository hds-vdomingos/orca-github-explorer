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
