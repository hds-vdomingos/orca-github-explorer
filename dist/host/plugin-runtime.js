import { dirname, join } from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { buildIssueContextMarkdown } from '../domain/context-builder.js';
import { parseIssueRefParams } from '../domain/issue-ref.js';
import { createRelationshipStore } from '../domain/relationships.js';
import { GitHubService } from '../github/client.js';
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
/** Rewrite unchanged panel.html at most this often (each write makes Orca remount the panel). */
const PANEL_HEARTBEAT_MS = 10 * 60_000;
/**
 * Orca remounts the panel iframe on every panel.html change (resetting the user's tab), and workers
 * restart often, so compare against the file on disk rather than in-memory state.
 */
function panelEmbedUnchanged(panelHtmlPath, payload) {
    try {
        if (Date.now() - statSync(panelHtmlPath).mtimeMs >= PANEL_HEARTBEAT_MS)
            return false;
        const current = readPanelBootstrapFromHtml(readFileSync(panelHtmlPath, 'utf8'));
        if (!current)
            return false;
        const next = trimBootstrapForPanel(payload);
        return JSON.stringify({ ...current, generatedAt: '' }) === JSON.stringify({ ...next, generatedAt: '' });
    }
    catch {
        return false;
    }
}
export class PluginRuntime {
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
    async deliverBootstrap(bootstrap) {
        await this.persistPanelBootstrap(bootstrap);
        if (!this.panelHtmlPath)
            return;
        let delivery = this.panelHtmlMutable ? 'mutable' : 'frozen';
        const mirrorRoot = await this.resolvePanelMirrorRoot();
        if (mirrorRoot)
            delivery = 'mirror';
        const payload = { ...bootstrap, delivery };
        if (this.panelHtmlPath && !panelEmbedUnchanged(this.panelHtmlPath, payload)) {
            publishPanelBootstrap(this.panelHtmlPath, this.panelHtmlMutable, payload);
        }
        if (mirrorRoot && !panelEmbedUnchanged(panelMirrorHtmlPath(mirrorRoot), payload)) {
            publishPanelBootstrap(panelMirrorHtmlPath(mirrorRoot), true, payload);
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
                if (job.checkRunId == null)
                    continue;
                try {
                    job.annotations = await gh.listCheckRunAnnotations(ref, job.checkRunId);
                }
                catch {
                    job.annotations = [];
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
                if (!workspace)
                    return;
                // Keep the last GitHub repo on screen; rewriting would remount the panel and reset its tab.
                if ((await this.readCachedBootstrap())?.repo)
                    return;
                const message = await unmappedSyncMessage(workspace, repos, readGitOriginRemote);
                await this.deliverBootstrap({
                    ...emptyBootstrap(message),
                    focusScope: worktreeFocusScope(workspace)
                });
                return;
            }
            const scope = worktreeFocusScope(workspace);
            const fullName = `${active.ref.owner}/${active.ref.repo}`;
            // Prefer the panel embed: storage holds truncated bodies, so merging from it would flip-flop
            // panel.html against the full sync and remount the panel.
            const existing = this.readPanelEmbed() ?? (await this.readCachedBootstrap());
            const { token, source } = await resolveGitHubToken(this.secrets);
            const gh = new GitHubService({ token });
            const [workflows, workflowRuns] = await Promise.all([
                gh.listRepoWorkflows(active.ref).catch(() => existing?.workflows ?? []),
                gh.listWorkflowRunsUpTo(active.ref, SYNC_RUNS_MAX)
            ]);
            const merged = existing?.repo?.fullName === fullName
                ? {
                    ...existing,
                    generatedAt: new Date().toISOString(),
                    authSource: source,
                    repo: {
                        fullName,
                        ref: active.ref,
                        orcaRepoId: active.orcaRepo.id,
                        displayName: active.orcaRepo.displayName,
                        branch: active.branch,
                        worktreePath: active.orcaRepo.path
                    },
                    workflows,
                    workflowRuns,
                    focusScope: scope
                }
                : buildPanelBootstrap(source, { ...active, focusScope: scope }, {
                    issues: [],
                    pullRequests: [],
                    workflows,
                    workflowRuns,
                    contextByNumber: {},
                    issueBodyByNumber: {},
                    prBodyByNumber: {},
                    jobsByRunId: {}
                });
            await this.deliverBootstrap(merged);
        }
        catch (e) {
            console.error('[github-explorer] syncPanelRunsOnly', e);
        }
    }
    async syncPanel(worktreeSelector) {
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
                if (!workspace) {
                    // Host not ready or no focused worktree yet — keep last panel bootstrap.
                    return;
                }
                // Keep the last GitHub repo on screen; rewriting would remount the panel and reset its tab.
                if ((await this.readCachedBootstrap())?.repo)
                    return;
                const message = await unmappedSyncMessage(workspace, repos, readGitOriginRemote);
                await this.deliverBootstrap({
                    ...emptyBootstrap(message),
                    focusScope: worktreeFocusScope(workspace)
                });
                return;
            }
            const scope = worktreeFocusScope(workspace ?? hostWorkspace);
            const { token, source } = await resolveGitHubToken(this.secrets);
            const gh = new GitHubService({ token });
            const [issues, pullRequests, workflows, workflowRuns] = await Promise.all([
                gh.listRepoIssuesUpTo(active.ref, SYNC_ISSUES_MAX),
                gh.listRepoPullRequestsUpTo(active.ref, SYNC_PRS_MAX),
                gh.listRepoWorkflows(active.ref).catch(() => []),
                gh.listWorkflowRunsUpTo(active.ref, SYNC_RUNS_MAX)
            ]);
            const contextByNumber = {};
            const issueBodyByNumber = {};
            await Promise.all(issues.map(async (issue, idx) => {
                const ref = { ...active.ref, number: issue.number };
                const commentsCap = idx < CONTEXT_PREFETCH ? COMMENTS_CAP : 0;
                try {
                    const detail = await gh.getIssue(ref, commentsCap);
                    issueBodyByNumber[String(issue.number)] = detail.body;
                    if (commentsCap > 0) {
                        contextByNumber[String(issue.number)] = buildIssueContextMarkdown(detail, ref);
                    }
                }
                catch {
                    /* skip prefetch failures */
                }
            }));
            const prBodyByNumber = {};
            await Promise.all(pullRequests.map(async (pr) => {
                try {
                    const detail = await gh.getPullRequest({ ...active.ref, number: pr.number });
                    prBodyByNumber[String(pr.number)] = detail.body;
                }
                catch {
                    /* skip */
                }
            }));
            const jobsByRunId = {};
            const runsForJobs = workflowRuns.slice(0, RUNS_WITH_JOBS);
            await Promise.all(runsForJobs.map(async (run) => {
                try {
                    jobsByRunId[String(run.id)] = await gh.listWorkflowRunJobs(active.ref, run.id);
                }
                catch {
                    jobsByRunId[String(run.id)] = [];
                }
            }));
            await this.prefetchFailedJobAnnotations(gh, active.ref, runsForJobs, jobsByRunId);
            const bootstrap = buildPanelBootstrap(source, {
                ...active,
                focusScope: scope
            }, {
                issues,
                pullRequests,
                workflows,
                workflowRuns,
                contextByNumber,
                issueBodyByNumber,
                prBodyByNumber,
                jobsByRunId
            });
            await this.deliverBootstrap(bootstrap);
        }
        catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            const cached = await this.readCachedBootstrap();
            if (!cached?.repo)
                await this.deliverBootstrap(emptyBootstrap(message));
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