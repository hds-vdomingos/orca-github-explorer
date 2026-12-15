export async function handleCollaborationOperation(context, operation, params) {
    const api = new CollaborationApi(context);
    switch (operation) {
        case 'listPullRequestFiles': {
            const number = positiveInt(params.number, 'number');
            const headSha = await api.pullHead(number);
            api.requireExpectedHead(params.expectedHeadSha, headSha);
            const page = positiveInt(params.page ?? 1, 'page');
            const perPage = Math.min(100, positiveInt(params.perPage ?? 30, 'perPage'));
            const { files, nextPage } = await api.pullFilePage(number, page, perPage);
            await api.assertHead(number, headSha);
            return { headSha, page, perPage, files, nextPage };
        }
        case 'getPullRequestFilePatch': {
            const number = positiveInt(params.number, 'number');
            const path = nonEmpty(params.path, 'path');
            const headSha = await api.pullHead(number);
            api.requireExpectedHead(params.expectedHeadSha, headSha);
            const result = await api.filePatch(number, path, params.page === undefined ? undefined : positiveInt(params.page, 'page'));
            await api.assertHead(number, headSha);
            return { headSha, path, patch: result.patch, ...(result.patch === null ? { omittedReason: 'GitHub did not provide a patch for this file' } : {}), ...(result.truncated ? { truncated: true } : {}) };
        }
        case 'getPullRequestDiff': {
            const number = positiveInt(params.number, 'number');
            const headSha = await api.pullHead(number);
            api.requireExpectedHead(params.expectedHeadSha, headSha);
            const diff = await api.diff(number);
            await api.assertHead(number, headSha);
            const bounded = boundedText(diff, DIFF_BUDGET);
            return { diff: bounded.text, truncated: bounded.truncated, headSha };
        }
        case 'getPullRequestReviewContext': {
            const number = positiveInt(params.number, 'number');
            const headSha = await api.pullHead(number);
            api.requireExpectedHead(params.expectedHeadSha, headSha);
            const page = positiveInt(params.page ?? 1, 'page');
            const perPage = Math.min(100, positiveInt(params.perPage ?? 30, 'perPage'));
            const { files, nextPage } = await api.pullFilePage(number, page, perPage);
            await api.assertHead(number, headSha);
            return { headSha, page, perPage, files, nextPage, diffAvailable: true };
        }
        case 'getIssueEditContext': {
            const number = positiveInt(params.number, 'number');
            const issue = await api.assertIssue(number);
            return { assignees: (issue.assignees ?? []).map((row) => row.login), labels: (issue.labels ?? []).map((row) => typeof row === 'string' ? row : row.name) };
        }
        case 'createPullRequestReviewComment': {
            const number = positiveInt(params.number, 'number');
            const commitSha = nonEmpty(params.commitSha, 'commitSha');
            await api.assertHead(number, commitSha);
            const payload = {
                body: nonEmpty(params.body, 'body'), commit_id: commitSha,
                path: nonEmpty(params.path, 'path'), line: positiveInt(params.line, 'line'),
                side: side(params.side)
            };
            if (params.startLine !== undefined) {
                payload.start_line = positiveInt(params.startLine, 'startLine');
                payload.start_side = side(params.startSide);
            }
            const comment = await api.json(`/pulls/${number}/comments`, 'POST', payload);
            return { id: comment.id, body: comment.body, path: comment.path, line: comment.line, side: comment.side, url: comment.html_url };
        }
        case 'submitPullRequestReview': {
            const number = positiveInt(params.number, 'number');
            const commitSha = nonEmpty(params.commitSha, 'commitSha');
            await api.assertHead(number, commitSha);
            const event = oneOf(params.event, 'event', ['APPROVE', 'REQUEST_CHANGES', 'COMMENT']);
            const payload = { commit_id: commitSha, event };
            if (params.body !== undefined)
                payload.body = string(params.body, 'body');
            const review = await api.json(`/pulls/${number}/reviews`, 'POST', payload);
            return { id: review.id, state: review.state, body: review.body, url: review.html_url, commitSha };
        }
        case 'mergePullRequest': {
            const number = positiveInt(params.number, 'number');
            const expectedHeadSha = nonEmpty(params.expectedHeadSha, 'expectedHeadSha');
            await api.assertHead(number, expectedHeadSha);
            const payload = { sha: expectedHeadSha };
            if (params.mergeMethod !== undefined)
                payload.merge_method = oneOf(params.mergeMethod, 'mergeMethod', ['merge', 'squash', 'rebase']);
            payload.merge_action = 'default';
            return api.json(`/pulls/${number}/merge-async`, 'PUT', payload);
        }
        case 'createIssue': {
            const payload = { title: nonEmpty(params.title, 'title') };
            if (params.body !== undefined)
                payload.body = string(params.body, 'body');
            if (params.assignees !== undefined)
                payload.assignees = stringArray(params.assignees, 'assignees');
            if (params.labels !== undefined)
                payload.labels = stringArray(params.labels, 'labels');
            const issue = await api.json('/issues', 'POST', payload);
            return issueResult(issue);
        }
        case 'commentOnIssue': {
            const number = positiveInt(params.number, 'number');
            await api.assertIssue(number);
            const comment = await api.json(`/issues/${number}/comments`, 'POST', { body: nonEmpty(params.body, 'body') });
            return { id: comment.id, body: comment.body, url: comment.html_url };
        }
        case 'assignIssue': {
            const number = positiveInt(params.number, 'number');
            await api.assertIssue(number);
            const original = stringArray(params.originalAssignees, 'originalAssignees');
            const desired = stringArray(params.assignees, 'assignees');
            const { additions, removals } = setDelta(original, desired);
            let issue;
            if (additions.length)
                issue = await api.json(`/issues/${number}/assignees`, 'POST', { assignees: additions });
            if (removals.length)
                issue = await api.json(`/issues/${number}/assignees`, 'DELETE', { assignees: removals });
            if (!issue)
                issue = await api.json(`/issues/${number}`);
            const actual = (issue.assignees ?? []).map((a) => a.login);
            const droppedAssignees = desired.filter(login => !hasName(actual, login));
            return { ...issueResult(issue), droppedAssignees, ...(droppedAssignees.length ? { warning: `GitHub did not assign: ${droppedAssignees.join(', ')}` } : {}) };
        }
        case 'setIssueLabels': {
            const number = positiveInt(params.number, 'number');
            await api.assertIssue(number);
            const original = stringArray(params.originalLabels, 'originalLabels');
            const desired = stringArray(params.labels, 'labels');
            const { additions, removals } = setDelta(original, desired);
            if (additions.length)
                await api.json(`/issues/${number}/labels`, 'POST', { labels: additions });
            for (const label of removals)
                await api.json(`/issues/${number}/labels/${encodeURIComponent(label)}`, 'DELETE');
            const labels = await api.json(`/issues/${number}/labels`);
            return labels.map((label) => ({ name: label.name, color: label.color }));
        }
        case 'closeIssue': {
            const number = positiveInt(params.number, 'number');
            await api.assertIssue(number);
            const stateReason = oneOf(params.stateReason ?? 'completed', 'stateReason', ['completed', 'not_planned']);
            const issue = await api.json(`/issues/${number}`, 'PATCH', { state: 'closed', state_reason: stateReason });
            return issueResult(issue);
        }
        default:
            throw new Error(`Unsupported collaboration operation: ${operation}`);
    }
}
const PATCH_BUDGET = 640 * 1024;
const DIFF_BUDGET = 640 * 1024;
const PAGE_PATCH_BUDGET = 640 * 1024;
function boundedText(text, maxBytes) {
    const bytes = new TextEncoder().encode(text);
    if (bytes.byteLength <= maxBytes)
        return { text, truncated: false };
    let end = maxBytes;
    while (end > 0 && (bytes[end] & 0xc0) === 0x80)
        end--;
    return { text: new TextDecoder().decode(bytes.slice(0, end)), truncated: true };
}
function setDelta(original, desired) {
    return {
        additions: desired.filter(value => !hasName(original, value)),
        removals: original.filter(value => !hasName(desired, value))
    };
}
function hasName(values, wanted) { return values.some(value => value.toLocaleLowerCase() === wanted.toLocaleLowerCase()); }
class CollaborationApi {
    context;
    base;
    fetcher;
    constructor(context) {
        this.context = context;
        this.base = (context.apiBase ?? 'https://api.github.com').replace(/\/$/u, '');
        this.fetcher = context.fetchImpl ?? fetch;
    }
    repoPath(suffix) {
        return `/repos/${encodeURIComponent(this.context.ref.owner)}/${encodeURIComponent(this.context.ref.repo)}${suffix}`;
    }
    async request(path, method = 'GET', body, accept = 'application/vnd.github+json') {
        const res = await this.fetcher(`${this.base}${this.repoPath(path)}`, {
            method, signal: AbortSignal.timeout(20_000),
            headers: { Accept: accept, Authorization: `Bearer ${this.context.token}`, 'X-GitHub-Api-Version': '2022-11-28', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        if (!res.ok) {
            const details = await readGitHubError(res);
            const message = res.status === 401 ? 'GitHub authentication failed' : details.message || `GitHub API error (${res.status})`;
            throw new GitHubOperationError(res.status, message, details.documentationUrl, details.errors);
        }
        return res;
    }
    async json(path, method = 'GET', body) { return this.request(path, method, body).then(res => res.json()); }
    async pullHead(number) {
        const pr = await this.json(`/pulls/${number}`);
        if (typeof pr.head?.sha !== 'string')
            throw new Error('GitHub response missing pull request head SHA');
        return pr.head.sha;
    }
    async assertHead(number, expected) {
        if (await this.pullHead(number) !== expected)
            throw new Error('Pull request head changed; retrieve the latest review context before submitting');
    }
    requireExpectedHead(expected, actual) {
        if (expected !== undefined && nonEmpty(expected, 'expectedHeadSha') !== actual) {
            throw new Error('Pull request head changed; reload the file list before continuing');
        }
    }
    async assertIssue(number) {
        const issue = await this.json(`/issues/${number}`);
        if (issue.pull_request)
            throw new Error(`Item #${number} is a pull request; this issue-only operation is not supported for pull requests`);
        return issue;
    }
    async pullFilePage(number, page, perPage) {
        const { rows, nextPage } = await this.rawPullFilePage(number, page, perPage);
        let remaining = PAGE_PATCH_BUDGET;
        const files = rows.map(row => {
            const common = { filename: row.filename, status: row.status, additions: row.additions, deletions: row.deletions, changes: row.changes, ...(row.previous_filename ? { previousFilename: row.previous_filename } : {}), ...(row.blob_url ? { blobUrl: row.blob_url } : {}) };
            if (row.patch === undefined)
                return { ...common, patchOmitted: true };
            const bytes = new TextEncoder().encode(row.patch);
            if (bytes.byteLength > remaining)
                return { ...common, patchOmitted: true };
            remaining -= bytes.byteLength;
            return { ...common, patch: row.patch };
        });
        return { files, nextPage };
    }
    async rawPullFilePage(number, page, perPage) {
        const res = await this.request(`/pulls/${number}/files?per_page=${perPage}&page=${page}`);
        const rows = await res.json();
        const link = res.headers.get('link');
        const next = link?.match(/[?&]page=(\d+)[^>]*>;\s*rel="next"/u)?.[1];
        return { rows, nextPage: next ? Number(next) : null };
    }
    async filePatch(number, filename, requestedPage) {
        let page = requestedPage ?? 1;
        while (page <= 30) {
            const { rows, nextPage } = await this.rawPullFilePage(number, page, 100);
            const file = rows.find(row => row.filename === filename);
            if (file)
                return file.patch === undefined ? { patch: null, truncated: false } : { patch: boundedText(file.patch, PATCH_BUDGET).text, truncated: boundedText(file.patch, PATCH_BUDGET).truncated };
            if (requestedPage !== undefined)
                return { patch: null, truncated: false };
            if (!nextPage)
                return { patch: null, truncated: false };
            page = nextPage;
        }
        return { patch: null, truncated: false };
    }
    async diff(number) { return this.request(`/pulls/${number}`, 'GET', undefined, 'application/vnd.github.diff').then(res => res.text()); }
}
export class GitHubOperationError extends Error {
    status;
    documentationUrl;
    errors;
    constructor(status, message, documentationUrl, errors) {
        super(message);
        this.status = status;
        this.documentationUrl = documentationUrl;
        this.errors = errors;
        this.name = 'GitHubOperationError';
    }
}
async function readGitHubError(res) {
    try {
        const body = await res.clone().json();
        return {
            ...(typeof body.message === 'string' ? { message: body.message } : {}),
            ...(typeof body.documentation_url === 'string' ? { documentationUrl: body.documentation_url } : {}),
            ...(body.errors === undefined ? {} : { errors: body.errors })
        };
    }
    catch {
        return {};
    }
}
function positiveInt(value, name) { if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${name} must be a positive integer`); return value; }
function nonEmpty(value, name) { if (typeof value !== 'string' || !value.trim())
    throw new Error(`${name} is required`); return value.trim(); }
function string(value, name) { if (typeof value !== 'string')
    throw new Error(`${name} must be a string`); return value; }
function stringArray(value, name) { if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !v.trim()))
    throw new Error(`${name} must be an array of non-empty strings`); return value.map(v => v.trim()); }
function side(value) { return oneOf(value, 'side', ['LEFT', 'RIGHT']); }
function oneOf(value, name, allowed) { if (typeof value !== 'string' || !allowed.includes(value))
    throw new Error(`${name} must be one of ${allowed.join(', ')}`); return value; }
function issueResult(issue) { return { number: issue.number, title: issue.title, state: issue.state, url: issue.html_url, assignees: (issue.assignees ?? []).map((a) => a.login), labels: (issue.labels ?? []).map((l) => typeof l === 'string' ? l : l.name) }; }
//# sourceMappingURL=collaboration-operations.js.map