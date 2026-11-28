import { isAbsolute } from 'node:path';
import { sameRepoPath } from './active-repo.js';
import { defaultOrcaCommand, spawnWithTimeout } from './spawn-with-timeout.js';
/** Worker `host.call('workspace.readContext')` may return `{ value }` or the payload directly. */
export function parseWorkspaceHostResult(res) {
    if (res === null || res === undefined || typeof res !== 'object')
        return null;
    const record = res;
    const candidate = record.value !== undefined && record.value !== null && typeof record.value === 'object'
        ? record.value
        : record;
    if (typeof candidate.displayName !== 'string' || !candidate.displayName.trim())
        return null;
    const branch = typeof candidate.branch === 'string' && candidate.branch.trim()
        ? candidate.branch.trim()
        : 'unknown';
    const terminals = Array.isArray(candidate.terminals)
        ? candidate.terminals
            .map((row) => {
            if (typeof row !== 'object' || row === null)
                return null;
            const id = row.id;
            return typeof id === 'string' && id.trim() ? { id: id.trim() } : null;
        })
            .filter((row) => row !== null)
        : undefined;
    const repoPath = pickRepoPath(candidate);
    return {
        displayName: candidate.displayName.trim(),
        branch: normalizeBranch(branch),
        ...(repoPath ? { repoPath } : {}),
        ...(terminals?.length ? { terminals } : {})
    };
}
function pickRepoPath(record) {
    const id = record.workspaceId;
    if (typeof id === 'string' && id.includes('::')) {
        const path = id.slice(id.indexOf('::') + 2);
        if (isAbsolute(path))
            return path;
    }
    const direct = record.path;
    if (typeof direct === 'string' && direct.trim())
        return direct.trim();
    const git = record.git;
    if (typeof git === 'object' && git !== null) {
        const gitPath = git.path;
        if (typeof gitPath === 'string' && gitPath.trim())
            return gitPath.trim();
    }
    return undefined;
}
export function resolveWorktreeSelector(explicit) {
    const fromEnv = process.env.ORCA_SYNC_WORKTREE?.trim();
    if (explicit?.trim())
        return explicit.trim();
    if (fromEnv)
        return fromEnv;
    return 'active';
}
/** Worker `workspace.readContext` often returns null; Orca CLI knows the worktree. */
export async function readWorktreeFromOrca(selector = 'active', options = {}) {
    const orca = options.orcaCommand ?? defaultOrcaCommand();
    const timeoutMs = options.commandTimeoutMs ?? 30_000;
    const runOrca = options.runOrca ??
        (async (args) => spawnWithTimeout(orca, args, timeoutMs));
    const fromShow = await readWorktreeShow(runOrca, selector);
    if (fromShow)
        return fromShow;
    if (selector === 'active')
        return null;
    const byTabName = await readWorktreeByDisplayName(runOrca, selector);
    if (byTabName)
        return byTabName;
    return readWorktreeByRepoDisplayName(runOrca, selector);
}
async function readWorktreeShow(runOrca, selector) {
    const result = await runOrca(['worktree', 'show', '--worktree', selector, '--json']);
    if (!result.ok)
        return null;
    try {
        const parsed = JSON.parse(result.stdout);
        if (parsed.ok === false)
            return null;
        const wt = parsed.result?.worktree;
        if (!wt?.displayName)
            return null;
        const rawBranch = wt.branch || wt.git?.branch || '';
        const repoPath = wt.path?.trim() || wt.git?.path?.trim();
        return {
            displayName: wt.displayName,
            branch: normalizeBranch(rawBranch),
            ...(repoPath ? { repoPath } : {})
        };
    }
    catch {
        return null;
    }
}
async function readWorktreeByDisplayName(runOrca, selector) {
    const needle = selector.replace(/^name:/, '').trim().toLowerCase();
    if (!needle)
        return null;
    const result = await runOrca(['worktree', 'list', '--json']);
    if (!result.ok)
        return null;
    try {
        const parsed = JSON.parse(result.stdout);
        const match = parsed.result?.worktrees?.find((wt) => wt.displayName?.trim().toLowerCase() === needle);
        if (!match?.displayName)
            return null;
        const rawBranch = match.branch || match.git?.branch || '';
        const repoPath = match.path?.trim() || match.git?.path?.trim();
        return {
            displayName: match.displayName.trim(),
            branch: normalizeBranch(rawBranch),
            ...(repoPath ? { repoPath } : {})
        };
    }
    catch {
        return null;
    }
}
/** Orca repo displayName (e.g. `sample-app`) often differs from worktree tab name (e.g. `develop`). */
async function readWorktreeByRepoDisplayName(runOrca, selector) {
    const needle = selector.replace(/^name:/, '').trim().toLowerCase();
    if (!needle)
        return null;
    const repoResult = await runOrca(['repo', 'list', '--json']);
    if (!repoResult.ok)
        return null;
    let repoPath;
    try {
        const parsed = JSON.parse(repoResult.stdout);
        const repo = parsed.result?.repos?.find((r) => r.displayName?.trim().toLowerCase() === needle);
        repoPath = repo?.path?.trim();
    }
    catch {
        return null;
    }
    if (!repoPath)
        return null;
    const listResult = await runOrca(['worktree', 'list', '--json']);
    if (!listResult.ok)
        return null;
    try {
        const parsed = JSON.parse(listResult.stdout);
        const match = parsed.result?.worktrees?.find((wt) => {
            const p = wt.path?.trim() || wt.git?.path?.trim();
            return Boolean(p && sameRepoPath(p, repoPath));
        });
        if (!match?.displayName)
            return null;
        const rawBranch = match.branch || match.git?.branch || '';
        const wtPath = match.path?.trim() || match.git?.path?.trim() || repoPath;
        return {
            displayName: match.displayName.trim(),
            branch: normalizeBranch(rawBranch),
            repoPath: wtPath
        };
    }
    catch {
        return null;
    }
}
export async function readActiveWorktreeFromOrca(options = {}) {
    return readWorktreeFromOrca(resolveWorktreeSelector(), options);
}
export function worktreeFocusScope(ctx) {
    if (!ctx)
        return '';
    return `${ctx.displayName}\0${ctx.branch}\0${ctx.repoPath ?? ''}`;
}
/** Host readContext lacks clone path; Orca CLI worktree list supplies it for repo mapping. */
export async function resolveFocusedWorkspace(fromHost, options = {}) {
    if (!fromHost)
        return readWorktreeFromOrca('active', options);
    if (fromHost.repoPath?.trim())
        return fromHost;
    const byTab = await readWorktreeFromOrca(fromHost.displayName, options);
    if (byTab?.repoPath) {
        return {
            displayName: fromHost.displayName,
            branch: fromHost.branch !== 'unknown' ? fromHost.branch : byTab.branch,
            repoPath: byTab.repoPath,
            ...(fromHost.terminals?.length ? { terminals: fromHost.terminals } : {})
        };
    }
    return fromHost;
}
export function normalizeBranch(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        return 'unknown';
    return trimmed.replace(/^refs\/heads\//, '');
}
//# sourceMappingURL=orca-workspace.js.map