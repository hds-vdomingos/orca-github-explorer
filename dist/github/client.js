import { hostFromIssueUrl } from './remote-slug.js';
import { parseLinkNext } from './pagination.js';
export class GitHubService {
    apiBase;
    token;
    fetchImpl;
    constructor(options) {
        this.apiBase = (options.apiBase ?? 'https://api.github.com').replace(/\/$/, '');
        this.token = options.token;
        this.fetchImpl = options.fetchImpl ?? fetch;
    }
    async listUserRepos(query, page = 1) {
        if (query.trim()) {
            const login = await this.viewerLogin();
            const res = await this.request(`/search/repositories?q=${encodeURIComponent(`${query} in:name user:${login}`)}&per_page=30&page=${page}`);
            const body = (await res.json());
            const items = body.items.map((repo) => ({
                fullName: repo.full_name,
                ref: repoRefFromNames(repo.owner.login, repo.name, repo.html_url)
            }));
            return { items, nextCursor: parseLinkNext(res.headers.get('link')) };
        }
        const res = await this.request(`/user/repos?per_page=30&page=${page}&sort=updated`);
        const data = (await res.json());
        const items = data.map((repo) => ({
            fullName: repo.full_name,
            ref: repoRefFromNames(repo.owner.login, repo.name, repo.html_url)
        }));
        return { items, nextCursor: parseLinkNext(res.headers.get('link')) };
    }
    async viewerLogin() {
        const res = await this.request('/user');
        const body = (await res.json());
        if (!body.login)
            throw new GitHubError('http', 'missing viewer login', res.status);
        return body.login;
    }
    async listRepoWorkflows(ref) {
        const res = await this.request(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/actions/workflows?per_page=100`);
        const body = (await res.json());
        return (body.workflows ?? []).map((w) => ({
            id: w.id,
            name: w.name,
            path: w.path,
            state: w.state,
            url: w.html_url
        }));
    }
    async listWorkflowRuns(ref, page = 1, perPage = 100) {
        const res = await this.request(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/actions/runs?per_page=${perPage}&page=${page}`);
        const body = (await res.json());
        const items = (body.workflow_runs ?? []).map((run) => mapWorkflowRun(run));
        return { items, nextCursor: parseLinkNext(res.headers.get('link')) };
    }
    async listWorkflowRunsUpTo(ref, maxRuns) {
        const out = [];
        let page = 1;
        while (out.length < maxRuns) {
            const batch = await this.listWorkflowRuns(ref, page);
            if (!batch.items.length)
                break;
            out.push(...batch.items);
            if (!batch.nextCursor)
                break;
            page += 1;
        }
        return out.slice(0, maxRuns);
    }
    async getWorkflowHistory(ref, now = Date.now()) {
        const today = new Date(now).toISOString().slice(0, 10);
        const first = new Date(Date.parse(today + 'T00:00:00Z') - 13 * 86400000).toISOString().slice(0, 10);
        const days = Array.from({ length: 14 }, (_, i) => ({ date: new Date(Date.parse(first + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10), passed: 0, failed: 0, cancelled: 0, other: 0 }));
        let next = true;
        let total = 0;
        for (let page = 1; page <= 10 && next; page++) {
            const res = await this.request(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/actions/runs?created=${encodeURIComponent('>=' + first)}&per_page=100&page=${page}`);
            const body = await res.json();
            if (!Array.isArray(body.workflow_runs)) throw new Error('Workflow history unavailable');
            total = body.total_count ?? total;
            for (const run of body.workflow_runs) {
                const day = days.find(d => d.date === run.created_at?.slice(0, 10));
                if (!day) continue;
                const outcome = run.status !== 'completed' ? 'other' : run.conclusion === 'success' ? 'passed' : ['failure', 'timed_out', 'action_required'].includes(run.conclusion) ? 'failed' : run.conclusion === 'cancelled' ? 'cancelled' : 'other';
                day[outcome]++;
            }
            next = Boolean(parseLinkNext(res.headers.get('link')));
        }
        return { days, checkedAt: new Date(now).toISOString(), incomplete: next || total > 1000, error: false };
    }
    async listWorkflowRunJobs(ref, runId) {
        const res = await this.request(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/actions/runs/${runId}/jobs?per_page=100`);
        const body = (await res.json());
        return (body.jobs ?? []).map((job) => mapWorkflowJob(job));
    }
    async listCheckRunAnnotations(ref, checkRunId) {
        const res = await this.request(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/check-runs/${checkRunId}/annotations?per_page=100`);
        const rows = (await res.json());
        return rows.map((row) => ({
            path: row.path,
            startLine: row.start_line,
            endLine: row.end_line,
            level: row.annotation_level,
            message: row.message,
            title: row.title
        }));
    }
    async listRepoPullRequests(ref, page = 1, perPage = 100, bodies) {
        const res = await this.request(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls?state=open&per_page=${perPage}&page=${page}`);
        const data = (await res.json());
        if (bodies) {
            for (const row of data)
                bodies[row.number] = row.body ?? '';
        }
        const items = data.map((row) => mapPullRequestSummary(row, ref));
        return { items, nextCursor: parseLinkNext(res.headers.get('link')) };
    }
    async listRepoPullRequestsUpTo(ref, maxItems, bodies) {
        const out = [];
        let page = 1;
        while (out.length < maxItems) {
            const batch = await this.listRepoPullRequests(ref, page, 100, bodies);
            if (!batch.items.length)
                break;
            out.push(...batch.items);
            if (!batch.nextCursor)
                break;
            page += 1;
        }
        return out.slice(0, maxItems);
    }
    async getDashboardStatus(ref) {
        const query = `query($owner:String!,$repo:String!){viewer{login} repository(owner:$owner,name:$repo){defaultBranchRef{name} pullRequests(states:OPEN,first:100,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number headRefOid mergeStateStatus reviewDecision reviewRequests(first:20){nodes{requestedReviewer{... on User{login}}} pageInfo{hasNextPage}} reviewThreads(first:50){nodes{isResolved} pageInfo{hasNextPage}} mergeQueueEntry{position state} commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}`;
        const url = this.apiBase === 'https://api.github.com' ? `${this.apiBase}/graphql` : this.apiBase.replace(/\/v3$/, '') + '/graphql';
        const response = await this.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { owner: ref.owner, repo: ref.repo } }) });
        const result = await response.json();
        if (result.errors || !result.data?.repository || !result.data.viewer?.login) throw new Error('PR status unavailable');
        return result.data;
    }
    async getPullRequest(ref) {
        const res = await this.request(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls/${ref.number}`);
        const pr = (await res.json());
        return {
            ...mapPullRequestSummary(pr, ref),
            body: pr.body ?? '',
            baseBranch: pr.base.ref
        };
    }
    async listRepoIssues(ref, page = 1, perPage = 100, bodies) {
        const res = await this.request(`/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/issues?state=open&per_page=${perPage}&page=${page}`);
        const data = (await res.json());
        if (bodies) {
            for (const row of data)
                if (!('pull_request' in row))
                    bodies[row.number] = row.body ?? '';
        }
        const items = data
            .filter((row) => row.pull_request === undefined)
            .map((row) => mapIssueSummary(row, ref));
        return { items, nextCursor: parseLinkNext(res.headers.get('link')) };
    }
    async listRepoIssuesUpTo(ref, maxItems, bodies) {
        const out = [];
        let page = 1;
        while (out.length < maxItems) {
            const batch = await this.listRepoIssues(ref, page, 100, bodies);
            out.push(...batch.items);
            if (!batch.nextCursor)
                break;
            page += 1;
        }
        return out.slice(0, maxItems);
    }
    async searchIssues(query) {
        const params = new URLSearchParams({
            q: query.q,
            per_page: String(query.perPage ?? 30)
        });
        if (query.cursor) {
            const cursorUrl = new URL(query.cursor);
            for (const [key, value] of cursorUrl.searchParams) {
                params.set(key, value);
            }
        }
        const res = await this.request(`/search/issues?${params.toString()}`);
        const body = (await res.json());
        const items = body.items.map((item) => mapSearchIssueSummary(item));
        return { items, nextCursor: parseLinkNext(res.headers.get('link')) };
    }
    async getIssue(ref, commentsCap = 500) {
        const res = await this.request(repoIssuePath(ref.owner, ref.repo, ref.number));
        const issue = (await res.json());
        const { comments, truncated } = commentsCap > 0
            ? await this.listAllIssueComments(ref, commentsCap)
            : { comments: [], truncated: false };
        const summary = mapIssueSummary(issue, ref);
        let relations = null;
        try {
            const query = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue(number:$number){issueType{name} parent{number title url state} subIssues(first:50){totalCount nodes{number title url state}} blockedBy(first:50){totalCount nodes{number title url state}}}}}`;
            const url = this.apiBase === 'https://api.github.com' ? `${this.apiBase}/graphql` : this.apiBase.replace(/\/v3$/, '') + '/graphql';
            const response = await this.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { owner: ref.owner, repo: ref.repo, number: ref.number } }) });
            const result = await response.json();
            if (result.errors || !result.data?.repository?.issue) throw new Error('Issue relationships unavailable');
            relations = result.data.repository.issue;
        } catch { /* Older servers or insufficient access may not expose relationships. */ }
        return {
            ...summary,
            body: issue.body ?? '',
            assignees: issue.assignees.map((a) => a.login),
            milestone: issue.milestone?.title ?? null,
            comments,
            commentsTruncated: truncated,
            relations
        };
    }
    async listAllIssueComments(ref, cap) {
        const all = [];
        let cursor;
        let lastHadNext = false;
        while (true) {
            const page = await this.listIssueComments(ref, cursor);
            all.push(...page.items);
            lastHadNext = Boolean(page.nextCursor);
            if (all.length >= cap)
                break;
            if (!page.nextCursor || page.items.length === 0)
                break;
            cursor = page.nextCursor;
        }
        const truncated = all.length > cap || (all.length >= cap && lastHadNext);
        return { comments: all.slice(0, cap), truncated };
    }
    async listIssueComments(ref, cursor) {
        let path = `${repoIssuePath(ref.owner, ref.repo, ref.number)}/comments?per_page=100`;
        if (cursor) {
            const cursorUrl = new URL(cursor);
            path = cursorUrl.pathname.replace(/^\/api\/v\d+/, '') + cursorUrl.search;
            if (!path.startsWith('/'))
                path = `/${path}`;
        }
        const res = await this.request(path);
        const data = (await res.json());
        const items = data.map((row) => ({
            id: row.id,
            authorLogin: row.user?.login ?? null,
            body: row.body,
            createdAt: row.created_at,
            url: row.html_url
        }));
        return { items, nextCursor: parseLinkNext(res.headers.get('link')) };
    }
    async request(pathOrUrl, init) {
        const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${this.apiBase}${pathOrUrl}`;
        const res = await this.fetchImpl(url, {
            // A hung request (e.g. after sleep/wake) would block the sync loop forever.
            signal: AbortSignal.timeout(20_000),
            ...init,
            headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${this.token}`,
                'X-GitHub-Api-Version': '2022-11-28',
                ...(init?.headers ?? {})
            }
        });
        if (res.status === 403) {
            const remaining = res.headers.get('x-ratelimit-remaining');
            const retryAfter = res.headers.get('retry-after');
            if (remaining === '0' || retryAfter) {
                const detail = retryAfter ? `retry after ${retryAfter}s` : 'GitHub rate limit exceeded';
                throw new GitHubError('rate_limit', detail, res.status);
            }
        }
        if (res.status === 401) {
            throw new GitHubError('auth', 'GitHub authentication failed', res.status);
        }
        if (!res.ok) {
            throw new GitHubError('http', `GitHub API error (${res.status})`, res.status);
        }
        return res;
    }
}
export class GitHubError extends Error {
    code;
    status;
    constructor(code, message, status) {
        super(message);
        this.code = code;
        this.status = status;
        this.name = 'GitHubError';
    }
}
function repoIssuePath(owner, repo, number) {
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`;
}
function repoRefFromNames(owner, repo, htmlUrl) {
    const host = htmlUrl ? hostFromIssueUrl(htmlUrl) : undefined;
    return host ? { owner, repo, host } : { owner, repo };
}
function mapSearchIssueSummary(item) {
    const repo = item.repository != null
        ? repoRefFromNames(item.repository.owner.login, item.repository.name, item.repository.html_url)
        : repoFromRepositoryUrl(item.repository_url) ?? repoFromIssueHtmlUrl(item.html_url);
    if (!repo) {
        throw new GitHubError('http', 'search result missing repository metadata', 502);
    }
    return mapIssueSummary(item, repo);
}
function repoFromIssueHtmlUrl(htmlUrl) {
    try {
        const u = new URL(htmlUrl);
        const parts = u.pathname.split('/').filter(Boolean);
        if (parts.length >= 3 && parts[0] && parts[1]) {
            return { owner: parts[0], repo: parts[1], host: u.hostname.toLowerCase() };
        }
    }
    catch {
        return null;
    }
    return null;
}
function repoFromRepositoryUrl(repositoryUrl) {
    if (!repositoryUrl)
        return null;
    try {
        const parts = new URL(repositoryUrl).pathname.split('/').filter(Boolean);
        const reposIdx = parts.indexOf('repos');
        if (reposIdx >= 0 && parts[reposIdx + 1] && parts[reposIdx + 2]) {
            return { owner: parts[reposIdx + 1], repo: parts[reposIdx + 2] };
        }
    }
    catch {
        return null;
    }
    return null;
}
export function parseCheckRunId(checkRunUrl) {
    if (!checkRunUrl)
        return null;
    const match = checkRunUrl.match(/\/check-runs\/(\d+)\/?$/u);
    return match ? Number(match[1]) : null;
}
function mapWorkflowStep(step) {
    return {
        number: step.number,
        name: step.name,
        status: step.status,
        conclusion: step.conclusion,
        startedAt: step.started_at,
        completedAt: step.completed_at
    };
}
function mapWorkflowJob(job) {
    return {
        id: job.id,
        name: job.name,
        status: job.status,
        conclusion: job.conclusion,
        startedAt: job.started_at,
        completedAt: job.completed_at,
        url: job.html_url,
        checkRunId: parseCheckRunId(job.check_run_url),
        steps: (job.steps ?? []).map(mapWorkflowStep)
    };
}
function mapWorkflowRun(run) {
    return {
        id: run.id,
        workflowId: run.workflow_id,
        name: run.name,
        runNumber: run.run_number,
        displayTitle: run.display_title?.trim() || run.name,
        status: run.status,
        conclusion: run.conclusion,
        event: run.event,
        headBranch: run.head_branch,
        headSha: run.head_sha,
        url: run.html_url,
        createdAt: run.created_at,
        updatedAt: run.updated_at
    };
}
export function applyDashboardStatus(pullRequests, dashboard) {
    const richByNumber = new Map((dashboard?.repository.pullRequests.nodes ?? []).map(pr => [pr.number, pr]));
    for (const pr of pullRequests) {
        const rich = richByNumber.get(pr.number);
        if (!rich || !pr.headSha || rich.headRefOid !== pr.headSha) continue;
        pr.status = { merge: rich.mergeStateStatus, review: rich.reviewDecision, checks: rich.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null, requested: rich.reviewRequests.nodes.some(node => node.requestedReviewer?.login === dashboard.viewer.login), requestsPartial: rich.reviewRequests.pageInfo.hasNextPage, unresolved: rich.reviewThreads.nodes.filter(thread => !thread.isResolved).length, threadsPartial: rich.reviewThreads.pageInfo.hasNextPage, queue: rich.mergeQueueEntry };
    }
}
function mapPullRequestSummary(pr, repository) {
    return {
        number: pr.number,
        title: pr.title,
        state: pr.state === 'open' ? 'open' : 'closed',
        draft: Boolean(pr.draft),
        url: pr.html_url,
        updatedAt: pr.updated_at,
        authorLogin: pr.user?.login ?? null,
        headBranch: pr.head.ref,
        headRepository: pr.head.repo?.full_name ?? null,
        headSha: pr.head.sha,
        repository
    };
}
function mapIssueSummary(issue, repository) {
    const host = hostFromIssueUrl(issue.html_url);
    const repo = {
        owner: repository.owner,
        repo: repository.repo,
        host: repository.host ?? host
    };
    return {
        id: issue.id ?? issue.number,
        number: issue.number,
        title: issue.title,
        state: issue.state === 'open' ? 'open' : 'closed',
        url: issue.html_url,
        updatedAt: issue.updated_at,
        labels: issue.labels.map((l) => l.name),
        authorLogin: issue.user?.login ?? null,
        assignees: (issue.assignees ?? []).map((a) => a.login),
        repository: repo
    };
}
//# sourceMappingURL=client.js.map