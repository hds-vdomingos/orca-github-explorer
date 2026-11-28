import { relative, isAbsolute, sep } from 'node:path';
import { spawnWithTimeout } from './spawn-with-timeout.js';
import { parseGitHubSlugFromRemote } from '../github/remote-slug.js';
export async function resolveActiveRepo(workspace, repos, readOriginRemote) {
    if (!workspace || repos.length === 0)
        return null;
    const path = workspace.repoPath;
    if (!path) {
        const matches = repos.filter(r => r.displayName === workspace.displayName);
        return matches.length === 1 ? activeFromOrcaRepo(matches[0], workspace.branch, readOriginRemote) : null;
    }
    const exact = repos.find(r => sameRepoPath(r.path, path));
    if (exact?.kind === 'folder') {
        const children = repos.filter(r => {
            const child = relative(path, r.path);
            return r.kind !== 'folder' && child && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
        });
        if (children.length !== 1)
            return null;
        const child = children[0];
        const branch = await spawnWithTimeout('git', ['-C', child.path, 'branch', '--show-current'], 5000);
        return activeFromOrcaRepo(child, branch.stdout.trim() || 'unknown', readOriginRemote);
    }
    if (exact)
        return activeFromOrcaRepo(exact, workspace.branch, readOriginRemote);
    // Linked worktrees can be outside the clone. Match their own origin to a registered repo.
    const remote = await readOriginRemote(path);
    const ref = remote && parseGitHubSlugFromRemote(remote);
    if (!ref)
        return null;
    const matches = [];
    for (const repo of repos) {
        const candidate = await slugForRepo(repo, readOriginRemote);
        if (candidate && candidate.host === ref.host && candidate.owner.toLowerCase() === ref.owner.toLowerCase()
            && candidate.repo.toLowerCase() === ref.repo.toLowerCase())
            matches.push(repo);
    }
    if (matches.length === 1)
        return { orcaRepo: matches[0], ref, branch: workspace.branch };
    return null;
}
export function sameRepoPath(a, b) {
    if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(a) || /^(?:[A-Za-z]:[\\/]|\\\\)/.test(b)) {
        const normalize = (p) => p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        return normalize(a) === normalize(b);
    }
    return a.trim().replace(/\/+$/, '') === b.trim().replace(/\/+$/, '');
}
async function activeFromOrcaRepo(orcaRepo, branch, readOriginRemote) {
    const slug = await slugForRepo(orcaRepo, readOriginRemote);
    if (!slug)
        return null;
    return {
        orcaRepo,
        ref: { owner: slug.owner, repo: slug.repo, host: slug.host },
        branch
    };
}
async function slugForRepo(repo, readOriginRemote) {
    const remote = await readOriginRemote(repo.path);
    return remote ? parseGitHubSlugFromRemote(remote) : null;
}
//# sourceMappingURL=active-repo.js.map