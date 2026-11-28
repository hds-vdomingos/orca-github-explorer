import { parseGitHubSlugFromRemote } from '../github/remote-slug.js';
export async function resolveActiveRepo(workspace, repos, readOriginRemote) {
    if (!workspace || repos.length === 0)
        return null;
    const byName = repos.filter((r) => r.displayName === workspace.displayName);
    if (byName.length === 1) {
        return activeFromOrcaRepo(byName[0], workspace.branch, readOriginRemote);
    }
    const pathNeedle = workspace.repoPath?.trim();
    if (pathNeedle) {
        const byPath = repos.filter((r) => sameRepoPath(r.path, pathNeedle));
        if (byPath.length === 1) {
            return activeFromOrcaRepo(byPath[0], workspace.branch, readOriginRemote);
        }
    }
    const withSlug = [];
    for (const repo of repos) {
        const slug = await slugForRepo(repo, readOriginRemote);
        if (slug)
            withSlug.push({ repo, slug });
    }
    if (withSlug.length === 1) {
        const { repo, slug } = withSlug[0];
        return {
            orcaRepo: repo,
            ref: { owner: slug.owner, repo: slug.repo, host: slug.host },
            branch: workspace.branch
        };
    }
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