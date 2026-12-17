import { dirname, join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { buildIssueContextMarkdown } from '../domain/context-builder.js';
import { parseIssueRefParams } from '../domain/issue-ref.js';
import { createRelationshipStore } from '../domain/relationships.js';
import { conditionalListFetch } from '../github/list-cache.js';
import { GitHubService, GitHubError, applyDashboardStatus } from '../github/client.js';
import { parseGitHubSlugFromRemote } from '../github/remote-slug.js';
import { resolveActiveRepo, sameRepoPath } from './active-repo.js';
import { TOKEN_KEY, resolveGitHubToken } from './gh-auth.js';
import { buildPanelBootstrap, emptyBootstrap, isStoredPanelBootstrap, loadingBootstrap, readPanelBootstrapFromHtml, PANEL_BOOTSTRAP_STORAGE_KEY, PANEL_BOOTSTRAP_STORAGE_MAX_BYTES, PANEL_MIRROR_ROOT_STORAGE_KEY, normalizePanelMirrorRoot, panelMirrorHtmlPath, publishPanelBootstrap, trimBootstrapForPanel, trimBootstrapForStorage } from './panel-bootstrap.js';
import { pluginInstallIsContentHashed } from './plugin-root.js';
import { createOrcaAdapter } from './orca-adapter.js';
import { isStoredTaskPreview } from './preview-validation.js';
import { createStorageLock } from './storage-lock.js';
import { readWorktreeFromOrca, worktreeFocusScope } from './orca-workspace.js';
import { spawnWithTimeout } from './spawn-with-timeout.js';
import { handlePanelOperation } from './panel-operations.js';
const PREVIEW_KEY = 'work_on_issue_preview';
const SLUG_CACHE_KEY = 'repo_slug_cache';
const COMMENTS_CAP = 500;
const CONTEXT_PREFETCH = 8;
const ANNOTATIONS_PREFETCH_MAX = 5;
/** Sync pulls multiple GitHub pages (100/page) until these caps. */
const SYNC_RUNS_MAX = 100;
const SYNC_ISSUES_MAX = 100;
const SYNC_PRS_MAX = 100;
const RUNS_WITH_JOBS = 8;
const HISTORY_MS = 15 * 60_000;
const ACTIVE_RUNS = new Set(['in_progress', 'queued', 'pending', 'waiting', 'requested']);
export async function githubHealth(ref, previous, fetchImpl = fetch) {
    if (ref.host && ref.host.toLowerCase() !== 'github.com') return null;
    if (previous?.attemptedAt && Date.now() - Date.parse(previous.attemptedAt) < 60_000) return previous;
    try {
        const response = await fetchImpl('https://www.githubstatus.com/api/v2/summary.json', { signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error('Status service unavailable');
        const data = await response.json();
        if (typeof data.status?.description !== 'string' || typeof data.status?.indicator !== 'string') throw new Error('Invalid status response');
        return { description: data.status.description, indicator: data.status.indicator, incidents: (data.incidents ?? []).slice(0, 3).map(incident => String(incident.name)), checkedAt: new Date().toISOString(), attemptedAt: new Date().toISOString(), error: false };
    } catch {
        return { ...(previous ?? {}), attemptedAt: new Date().toISOString(), error: true };
    }
}
/**
 * Orca remounts the panel iframe on every panel.html change (resetting the user's tab), and workers
 * restart often, so compare against the file on disk rather than in-memory state.
 */
function panelEmbedUnchanged(panelHtmlPath, payload) {
    try {
        const current = readPanelBootstrapFromHtml(readFileSync(panelHtmlPath, 'utf8'));
        if (!current)
            return false;
        return samePanelBootstrapData(current, payload);
    }
    catch {
        return false;
    }
}
function samePanelBootstrapData(a, b) {
    const left = { ...trimBootstrapForPanel(a), generatedAt: '', delivery: undefined };
    const right = { ...trimBootstrapForPanel(b), generatedAt: '', delivery: undefined };
    return JSON.stringify(left) === JSON.stringify(right);
}
function repositoryCacheKey(token, ref) {
    return 'repo_cache_v1_' + createHash('sha256').update(JSON.stringify([token, ref])).digest('hex');
}
export class PluginRuntime {
    listClient;
    syncClient(token) {
        if (this.listClient?.credential !== token) {
            this.listClient = { credential: token, gh: new GitHubService({ token, fetchImpl: conditionalListFetch() }) };
        }
        return this.listClient.gh;
    }
    async saveRepositoryCache(key, data) {
        await this.withStorageLock(async () => {
            const index = await this.storage.get('repo_cache_index_v1');
            const keys = Array.isArray(index) ? index.filter(k => typeof k === 'string' && k.startsWith('repo_cache_v1_') && k !== key) : [];
            keys.unshift(key);
            for (const old of keys.splice(3))
                await this.storage.delete(old);
            await this.storage.set(key, trimBootstrapForStorage(data));
            await this.storage.set('repo_cache_index_v1', keys);
        });
    }
    storage;
    secrets;
    notify;
    relationships;
    orca;
    withStorageLock = createStorageLock();
    readWorkspace;
    panelHtmlPath;
    panelHtmlMutable;
    panelMirrorRoot;
    constructor(options) {
        this.storage = options.storage;
        this.secrets = options.secrets;
        this.notify = options.notify ?? (async () => { });
        this.relationships = createRelationshipStore(this.storage);
        this.orca =
            options.orcaAdapter ??
                createOrcaAdapter({
                    slugCache: this.createSlugCacheStore()
                });
        this.readWorkspace = options.readWorkspace ?? (async () => null);
        this.panelHtmlPath = options.panelHtmlPath ?? null;
        this.panelHtmlMutable =
            options.panelHtmlMutable ??
                (options.panelHtmlPath
                    ? !pluginInstallIsContentHashed(dirname(options.panelHtmlPath))
                    : false);
        this.panelMirrorRoot = normalizePanelMirrorRoot(options.panelMirrorRoot ?? '') ?? null;
    }
    async setPanelMirrorRoot(rawPath) {
        const root = normalizePanelMirrorRoot(rawPath);
        if (!root)
            throw new Error('path is required');
        const manifest = join(root, 'orca-plugin.json');
        if (!existsSync(manifest)) {
            throw new Error(`not a plugin folder (missing orca-plugin.json): ${root}`);
        }
        await this.storage.set(PANEL_MIRROR_ROOT_STORAGE_KEY, root);
        this.panelMirrorRoot = root;
        return { ok: true, path: root };
    }
    async resolvePanelMirrorRoot() {
        if (this.panelHtmlMutable)
            return null;
        if (this.panelMirrorRoot)
            return this.panelMirrorRoot;
        const stored = await this.storage.get(PANEL_MIRROR_ROOT_STORAGE_KEY);
        if (typeof stored === 'string') {
            const root = normalizePanelMirrorRoot(stored);
            if (root && existsSync(join(root, 'orca-plugin.json'))) {
                this.panelMirrorRoot = root;
                return root;
            }
        }
        return null;
    }
    async focusScopeIsCurrent(scope) {
        return worktreeFocusScope(await this.readWorkspace()) === scope;
    }
    async readCachedBootstrap() {
        const stored = await this.storage.get(PANEL_BOOTSTRAP_STORAGE_KEY);
        if (isStoredPanelBootstrap(stored))
            return stored;
        if (!this.panelHtmlPath || !this.panelHtmlMutable)
            return null;
        try {
            return readPanelBootstrapFromHtml(readFileSync(this.panelHtmlPath, 'utf8'));
        }
        catch {
            return null;
        }
    }
    readPanelEmbed() {
        if (!this.panelHtmlPath || !this.panelHtmlMutable)
            return null;
        try {
            return readPanelBootstrapFromHtml(readFileSync(this.panelHtmlPath, 'utf8'));
        }
        catch {
            return null;
        }
    }
    async deliverBootstrap(bootstrap, expectedScope) {
        const stored = await this.readCachedBootstrap();
        const embedded = this.readPanelEmbed();
        const storageUnchanged = stored ? samePanelBootstrapData(stored, bootstrap) : false;
        const current = embedded ?? stored;
        const panelUnchanged = current ? samePanelBootstrapData(current, bootstrap) : false;
        const payload = panelUnchanged && current?.generatedAt
            ? { ...bootstrap, generatedAt: current.generatedAt }
            : bootstrap;
        if (expectedScope !== undefined && !(await this.focusScopeIsCurrent(expectedScope)))
            return;
        if (!storageUnchanged)
            await this.persistPanelBootstrap(payload);
        if (expectedScope !== undefined && !(await this.focusScopeIsCurrent(expectedScope)))
            return;
        if (!this.panelHtmlPath)
            return;
        let delivery = this.panelHtmlMutable ? 'mutable' : 'frozen';
        const mirrorRoot = await this.resolvePanelMirrorRoot();
        if (mirrorRoot)
            delivery = 'mirror';
        const delivered = { ...payload, delivery };
        if (this.panelHtmlPath && !panelEmbedUnchanged(this.panelHtmlPath, delivered)) {
            publishPanelBootstrap(this.panelHtmlPath, this.panelHtmlMutable, delivered);
        }
        if (mirrorRoot && !panelEmbedUnchanged(panelMirrorHtmlPath(mirrorRoot), delivered)) {
            publishPanelBootstrap(panelMirrorHtmlPath(mirrorRoot), true, delivered);
        }
        // Never write into a content-hashed install: Orca refuses to start the worker on hash mismatch.
    }
    async setToken(token) {
        await this.secrets.set(TOKEN_KEY, token.trim());
    }
    async clearToken() {
        await this.secrets.set(TOKEN_KEY, '');
    }
    async github() {
        const { token } = await resolveGitHubToken(this.secrets);
        return new GitHubService({ token });
    }
    async resolveActiveRepository() {
        const workspace = await this.readWorkspace();
        if (!workspace)
            return { status: 'no_worktree' };
        const repos = await this.orca.listRepos();
        const active = await resolveActiveRepo(workspace, repos, readGitOriginRemote);
        if (!active) {
            const byName = repos.filter((r) => r.displayName === workspace.displayName);
            if (byName.length > 1)
                return { status: 'ambiguous', displayName: workspace.displayName };
            return { status: 'unmapped', displayName: workspace.displayName };
        }
        return {
            status: 'ready',
            ref: active.ref,
            branch: active.branch,
            displayName: active.orcaRepo.displayName,
            orcaRepoId: active.orcaRepo.id
        };
    }
    async preparePanelBootstrap() {
        const cached = await this.readCachedBootstrap();
        if (cached) {
            await this.deliverBootstrap(cached);
            return;
        }
        await this.deliverBootstrap(loadingBootstrap());
    }
    async restorePanelFromStorage() {
        return (await this.readCachedBootstrap()) != null;
    }
    async prefetchFailedJobAnnotations(gh, ref, runs, jobsByRunId) {
        let budget = ANNOTATIONS_PREFETCH_MAX;
        for (const run of runs) {
            if (budget <= 0)
                break;
            for (const job of jobsByRunId[String(run.id)] ?? []) {
                if (budget <= 0)
                    break;
                if (job.conclusion !== 'failure' && job.conclusion !== 'timed_out' && job.conclusion !== 'action_required') {
                    continue;
                }
                if (job.checkRunId == null || job.annotations)
                    continue;
                try {
                    job.annotations = await gh.listCheckRunAnnotations(ref, job.checkRunId);
                }
                catch {
                    /* Retry annotations on the next full sync. */
                }
                budget -= 1;
            }
        }
    }
    async persistPanelBootstrap(bootstrap) {
        const forStorage = bootstrap.repo ? trimBootstrapForStorage(bootstrap) : bootstrap;
        if (Buffer.byteLength(JSON.stringify(forStorage)) > PANEL_BOOTSTRAP_STORAGE_MAX_BYTES)
            return;
        try {
            await this.storage.set(PANEL_BOOTSTRAP_STORAGE_KEY, forStorage);
        }
        catch {
            /* storage full or quota */
        }
    }
    /** Fast path: refresh workflow runs (up to SYNC_RUNS_MAX) and keep other bootstrap fields. */
    async syncPanelRunsOnly(worktreeSelector) {
        try {
            const hostWorkspace = await this.readWorkspace();
            const workspace = worktreeSelector
                ? await readWorktreeFromOrca(worktreeSelector)
                : hostWorkspace;
            const repos = await this.orca.listRepos();
            const active = workspace
                ? await resolveActiveRepo(workspace, repos, readGitOriginRemote)
                : null;
            if (!active) {
                const message = workspace ? await unmappedSyncMessage(workspace, repos, readGitOriginRemote)
                    : 'Focus an Orca workspace to load GitHub data.';
                if (!(await this.focusScopeIsCurrent(worktreeFocusScope(workspace))))
                    return;
                await this.deliverBootstrap({
                    ...emptyBootstrap(message),
                    focusScope: worktreeFocusScope(workspace)
                }, worktreeFocusScope(workspace));
                return;
            }
            const scope = worktreeFocusScope(workspace);
            const fullName = `${active.ref.owner}/${active.ref.repo}`;
            // Prefer the panel embed: storage holds truncated bodies, so merging from it would flip-flop
            // panel.html against the full sync and remount the panel.
            const existing = this.readPanelEmbed() ?? (await this.readCachedBootstrap());
            if (existing?.focusScope !== scope || existing?.repo?.fullName !== fullName)
                return this.syncPanel(worktreeSelector);
            const { token, source } = await resolveGitHubToken(this.secrets);
            const gh = this.syncClient(token);
            const prBodyByNumber = {};
            const [workflowRuns, prResult, health] = await Promise.all([
                gh.listWorkflowRunsUpTo(active.ref, SYNC_RUNS_MAX),
                Promise.all([gh.listRepoPullRequestsUpTo(active.ref, SYNC_PRS_MAX, prBodyByNumber), gh.getDashboardStatus(active.ref)])
                    .then(([pullRequests, dashboard]) => { applyDashboardStatus(pullRequests, dashboard); return { pullRequests, dashboard, prBodyByNumber }; })
                    .catch(() => null),
                githubHealth(active.ref, existing.githubHealth)
            ]);
            const jobsByRunId = { ...existing.jobsByRunId };
            await Promise.all(workflowRuns.slice(0, RUNS_WITH_JOBS).filter(run => {
                const old = existing.workflowRuns.find(row => row.id === run.id);
                return ACTIVE_RUNS.has(run.status) || !jobsByRunId[run.id] || old?.status !== run.status || old?.updatedAt !== run.updatedAt;
            }).map(async run => {
                try { jobsByRunId[run.id] = await gh.listWorkflowRunJobs(active.ref, run.id); }
                catch { delete jobsByRunId[run.id]; }
            }));
            const merged = {
                ...existing,
                generatedAt: new Date().toISOString(),
                authSource: source,
                repo: { ...existing.repo, branch: active.branch },
                workflowRuns,
                jobsByRunId,
                runsAt: new Date().toISOString(),
                pullRequests: prResult?.pullRequests ?? existing.pullRequests,
                prBodyByNumber: prResult?.prBodyByNumber ?? existing.prBodyByNumber,
                dashboardAt: prResult ? new Date().toISOString() : existing.dashboardAt,
                prRefreshError: !prResult,
                viewer: prResult?.dashboard.viewer.login ?? existing.viewer,
                defaultBranch: prResult?.dashboard.repository.defaultBranchRef?.name ?? existing.defaultBranch,
                githubHealth: health,
                syncError: null
            };
            if (!(await this.focusScopeIsCurrent(scope)))
                return;
            await this.deliverBootstrap(merged, scope);
        }
        catch (e) {
            console.error('[github-explorer] syncPanelRunsOnly', e);
            const cached = await this.readCachedBootstrap();
            if (cached?.repo && await this.focusScopeIsCurrent(cached.focusScope))
                await this.deliverBootstrap({ ...cached, generatedAt: new Date().toISOString(), syncError: 'GitHub refresh failed. Showing last successful data.' }, cached.focusScope);
        }
    }
    // The panel can locate its snapshot while the previous workspace is still syncing.
    async focusedCache() {
        const [workspace, repos, auth] = await Promise.all([
            this.readWorkspace(), this.orca.listRepos(), resolveGitHubToken(this.secrets)
        ]);
        if (!workspace)
            return null;
        const active = await resolveActiveRepo(workspace, repos, readGitOriginRemote);
        if (!active)
            return null;
        return {
            key: repositoryCacheKey(auth.token, active.ref),
            focusScope: worktreeFocusScope(workspace),
            repo: { orcaRepoId: active.orcaRepo.id, displayName: active.orcaRepo.displayName,
                worktreePath: active.orcaRepo.path, branch: active.branch }
        };
    }
    async syncPanel(worktreeSelector) {
        let scope = '';
        let cacheKey;
        try {
            const hostWorkspace = await this.readWorkspace();
            const workspace = worktreeSelector
                ? await readWorktreeFromOrca(worktreeSelector)
                : hostWorkspace;
            scope = worktreeFocusScope(workspace);
            const repos = await this.orca.listRepos();
            const active = workspace
                ? await resolveActiveRepo(workspace, repos, readGitOriginRemote)
                : null;
            if (!active) {
                const message = workspace ? await unmappedSyncMessage(workspace, repos, readGitOriginRemote)
                    : 'Focus an Orca workspace to load GitHub data.';
                if (!(await this.focusScopeIsCurrent(scope)))
                    return;
                await this.deliverBootstrap({
                    ...emptyBootstrap(message),
                    focusScope: worktreeFocusScope(workspace)
                }, scope);
                return;
            }
            const { token, source } = await resolveGitHubToken(this.secrets);
            const gh = this.syncClient(token);
            cacheKey = repositoryCacheKey(token, active.ref);
            const saved = await this.storage.get(cacheKey);
            const previous = isStoredPanelBootstrap(saved) && saved.repo ? saved : undefined;
            if (previous?.repo && (await this.readCachedBootstrap())?.focusScope !== scope) {
                if (!(await this.focusScopeIsCurrent(scope)))
                    return;
                await this.deliverBootstrap({ ...previous, focusScope: scope, repo: {
                        ...previous.repo, orcaRepoId: active.orcaRepo.id, displayName: active.orcaRepo.displayName,
                        worktreePath: active.orcaRepo.path, branch: active.branch
                    } }, scope);
            }
            const issueBodyByNumber = {};
            const prBodyByNumber = {};
            const previousHistory = previous?.workflowHistory;
            const historyDue = !previousHistory?.checkedAt || Date.now() - Date.parse(previousHistory.checkedAt) > HISTORY_MS;
            const [issues, pullRequests, workflows, workflowRuns, dashboard, history] = await Promise.all([
                gh.listRepoIssuesUpTo(active.ref, SYNC_ISSUES_MAX, issueBodyByNumber),
                gh.listRepoPullRequestsUpTo(active.ref, SYNC_PRS_MAX, prBodyByNumber),
                gh.listRepoWorkflows(active.ref).catch(() => previous?.workflows ?? []),
                gh.listWorkflowRunsUpTo(active.ref, SYNC_RUNS_MAX),
                gh.getDashboardStatus(active.ref).catch(() => null),
                historyDue ? gh.getWorkflowHistory(active.ref).catch(() => ({ ...(previousHistory ?? {}), error: true })) : previousHistory
            ]);
            applyDashboardStatus(pullRequests, dashboard);
            const contextByNumber = {};
            const jobsByRunId = {};
            const missingIssues = issues.slice(0, CONTEXT_PREFETCH).filter(issue => {
                const old = previous?.issues.find(row => row.number === issue.number);
                const context = previous?.contextByNumber[issue.number];
                if (!context || old?.updatedAt !== issue.updatedAt)
                    return true;
                contextByNumber[issue.number] = context;
                return false;
            });
            const missingJobs = workflowRuns.slice(0, RUNS_WITH_JOBS).filter(run => {
                const old = previous?.workflowRuns.find(row => row.id === run.id);
                const jobs = previous?.jobsByRunId[run.id];
                if (!jobs?.length || run.status !== 'completed' || old?.updatedAt !== run.updatedAt || old.status !== run.status || old.conclusion !== run.conclusion)
                    return true;
                jobsByRunId[run.id] = jobs;
                return false;
            });
            const health = await githubHealth(active.ref, previous?.githubHealth);
            const bootstrap = buildPanelBootstrap(source, { ...active, focusScope: scope }, {
                issues, pullRequests, workflows, workflowRuns, contextByNumber, issueBodyByNumber, prBodyByNumber, jobsByRunId, viewer: dashboard?.viewer.login ?? null, defaultBranch: dashboard?.repository.defaultBranchRef?.name ?? null, dashboardAt: dashboard ? new Date().toISOString() : null
            });
            bootstrap.workflowHistory = history;
            bootstrap.githubHealth = health;
            bootstrap.runsAt = new Date().toISOString();
            bootstrap.prRefreshError = !dashboard;
            if (missingIssues.length || missingJobs.length) {
                if (!(await this.focusScopeIsCurrent(scope)))
                    return;
                await this.deliverBootstrap(bootstrap, scope);
            }
            await Promise.all([
                ...missingIssues.map(async (issue) => {
                    const ref = { ...active.ref, number: issue.number };
                    try {
                        contextByNumber[issue.number] = buildIssueContextMarkdown(await gh.getIssue(ref, COMMENTS_CAP), ref);
                    }
                    catch { /* Retry on the next full sync. */ }
                }),
                ...missingJobs.map(async (run) => {
                    try {
                        jobsByRunId[run.id] = await gh.listWorkflowRunJobs(active.ref, run.id);
                    }
                    catch { /* Retry on the next full sync. */ }
                })
            ]);
            await this.prefetchFailedJobAnnotations(gh, active.ref, workflowRuns.slice(0, RUNS_WITH_JOBS), jobsByRunId);
            if (!(await this.focusScopeIsCurrent(scope)))
                return;
            bootstrap.generatedAt = new Date().toISOString();
            await this.deliverBootstrap(bootstrap, scope);
            await this.saveRepositoryCache(cacheKey, bootstrap);
        }
        catch (e) {
            if (!(await this.focusScopeIsCurrent(scope).catch(() => false)))
                return;
            const message = e instanceof Error ? e.message : String(e);
            const cached = await this.readCachedBootstrap();
            const denied = e instanceof GitHubError && e.code !== 'rate_limit' && [401, 403, 404].includes(e.status);
            if (denied && cacheKey)
                await this.storage.delete(cacheKey);
            if (denied || !cached?.repo || cached.focusScope !== scope)
                await this.deliverBootstrap({ ...emptyBootstrap(message), focusScope: scope }, scope);
            else
                await this.deliverBootstrap({ ...cached, generatedAt: new Date().toISOString(), syncError: 'GitHub refresh failed. Showing last successful data.' }, scope);
        }
    }
    async handleRpc(method, params) {
        switch (method) {
            case 'health':
                return { ok: true };
            case 'listRepos': {
                const active = await this.resolveActiveRepository();
                if (active.status !== 'ready') {
                    return { items: [], nextCursor: null, scope: 'worktree', active };
                }
                return {
                    items: [{ fullName: `${active.ref.owner}/${active.ref.repo}`, ref: active.ref }],
                    nextCursor: null,
                    scope: 'worktree',
                    active
                };
            }
            case 'searchIssues': {
                const active = await this.requireActiveRepo();
                const gh = await this.github();
                const extra = String(params.q ?? '').trim();
                const q = extra
                    ? `repo:${active.ref.owner}/${active.ref.repo} is:issue ${extra}`
                    : `repo:${active.ref.owner}/${active.ref.repo} is:issue is:open`;
                return gh.searchIssues({ q, perPage: 30, cursor: params.cursor });
            }
            case 'getIssue':
            case 'copyContext': {
                const ref = await this.issueRefFromParams(params);
                const gh = await this.github();
                const issue = await gh.getIssue(ref, COMMENTS_CAP);
                if (method === 'copyContext') {
                    return { markdown: buildIssueContextMarkdown(issue, ref) };
                }
                return issue;
            }
            case 'workOnIssuePreview': {
                const ref = await this.issueRefFromParams(params);
                const resolution = await this.orca.resolveWorkspace(ref);
                if (resolution.status === 'ambiguous') {
                    return {
                        status: 'ambiguous',
                        candidates: resolution.candidates.map((c) => ({ id: c.id, path: c.path, displayName: c.displayName }))
                    };
                }
                if (resolution.status === 'not_found') {
                    return { status: 'not_found' };
                }
                const prep = await this.orca.prepareIssueTask(ref, resolution.repo);
                const confirmNonce = randomBytes(24).toString('hex');
                await this.storage.set(PREVIEW_KEY, { ...prep, confirmNonce });
                return { status: 'ready', preview: prep, confirmNonce };
            }
            case 'workOnIssueConfirm': {
                const nonce = String(params.confirmNonce ?? '');
                if (!nonce) {
                    throw new Error('confirmNonce is required');
                }
                return this.withStorageLock(async () => {
                    const stored = await this.storage.get(PREVIEW_KEY);
                    if (!isStoredTaskPreview(stored) || stored.confirmNonce !== nonce) {
                        throw new Error('Invalid or expired preview. Run Work on issue (preview) again.');
                    }
                    await this.storage.delete(PREVIEW_KEY);
                    const created = await this.orca.createIssueTask({ ...stored, confirmed: true });
                    await this.relationships.upsert({
                        issue: stored.issue,
                        orcaWorktreeId: created.worktreeId,
                        branch: created.branch,
                        provenance: 'user-confirmed',
                        updatedAt: new Date().toISOString()
                    });
                    await this.notify('Worktree created', created.path);
                    return { created };
                });
            }
            case 'listRelationships':
                return this.relationships.list();
            default:
                throw new Error(`unknown method ${method}`);
        }
    }
    async handlePanelOperation(kind, payload, signal) {
        return handlePanelOperation(kind, payload, () => this.resolveActiveRepository(), this.secrets, signal);
    }
    async requireActiveRepo() {
        const active = await this.resolveActiveRepository();
        if (active.status !== 'ready') {
            throw new Error(active.status === 'no_worktree'
                ? 'Focus a worktree first.'
                : `Worktree "${active.displayName}" is not mapped to a GitHub repo in Orca.`);
        }
        return active;
    }
    async issueRefFromParams(params) {
        const owner = String(params.owner ?? '').trim();
        const repo = String(params.repo ?? '').trim();
        const numberRaw = params.number;
        if (owner && repo && numberRaw !== undefined) {
            return parseIssueRefParams(params);
        }
        const active = await this.requireActiveRepo();
        const number = typeof numberRaw === 'number' ? numberRaw : Number(numberRaw);
        if (!Number.isInteger(number) || number <= 0) {
            throw new Error('number is required (owner/repo default to the focused worktree repo)');
        }
        const host = active.ref.host;
        return host
            ? { owner: active.ref.owner, repo: active.ref.repo, number, host }
            : { owner: active.ref.owner, repo: active.ref.repo, number };
    }
    createSlugCacheStore() {
        return {
            load: async () => {
                const raw = (await this.storage.get(SLUG_CACHE_KEY));
                return raw ?? {};
            },
            save: async (map) => {
                await this.withStorageLock(async () => {
                    await this.storage.set(SLUG_CACHE_KEY, map);
                });
            }
        };
    }
}
async function readGitOriginRemote(path) {
    const result = await spawnWithTimeout('git', ['-C', path, 'remote', 'get-url', 'origin'], 30_000);
    return result.ok ? result.stdout.trim() : null;
}
async function unmappedSyncMessage(workspace, repos, readOrigin) {
    const pathNeedle = workspace.repoPath?.trim();
    let match = pathNeedle
        ? repos.filter((r) => sameRepoPath(r.path, pathNeedle))
        : [];
    if (match.length !== 1) {
        match = repos.filter((r) => r.displayName === workspace.displayName);
    }
    const repo = match.length === 1 ? match[0] : undefined;
    if (repo?.kind === 'folder') {
        return 'This folder needs one registered Git checkout inside it. For folders with multiple repositories, focus the checkout you want.';
    }
    if (repo) {
        const remote = await readOrigin(repo.path);
        if (!remote) {
            return `Orca repo "${repo.displayName}" at ${repo.path} has no git origin (not a GitHub clone). Focus a worktree that is a GitHub clone; Explorer syncs within a few seconds.`;
        }
        if (!parseGitHubSlugFromRemote(remote)) {
            return `git origin for "${repo.displayName}" is not a GitHub URL: ${remote}`;
        }
    }
    return `Worktree "${workspace.displayName}" is not linked to GitHub in Orca. Focus a GitHub clone worktree tab; Explorer updates automatically when the tab changes.`;
}
//# sourceMappingURL=plugin-runtime.js.map