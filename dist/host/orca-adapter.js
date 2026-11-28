import { parseGitHubSlugFromRemote } from '../github/remote-slug.js';
import { defaultOrcaCommand, spawnWithTimeout } from './spawn-with-timeout.js';
const DEFAULT_TIMEOUT_MS = 30_000;
export function createOrcaAdapter(options = {}) {
    const orca = options.orcaCommand ?? defaultOrcaCommand();
    const timeoutMs = options.commandTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const runOrca = options.runOrca ??
        (async (args) => spawnWithTimeout(orca, args, timeoutMs));
    const readOriginRemote = options.readOriginRemote ??
        (async (repoPath) => {
            const result = await spawnWithTimeout('git', ['-C', repoPath, 'remote', 'get-url', 'origin'], timeoutMs);
            return result.ok ? result.stdout.trim() : null;
        });
    const slugCache = options.slugCache;
    return {
        async listRepos() {
            const result = await runOrca(['repo', 'list', '--json']);
            if (!result.ok) {
                throw new Error(result.stderr.trim() || 'orca repo list failed');
            }
            try {
                const parsed = JSON.parse(result.stdout);
                return parsed.result?.repos ?? [];
            }
            catch {
                throw new Error('orca repo list returned invalid JSON');
            }
        },
        async resolveWorkspace(ref) {
            const repos = await this.listRepos();
            const cache = slugCache ? await slugCache.load() : {};
            const slugByRepo = await Promise.all(repos.map(async (repo) => {
                const cached = cache[repo.id];
                if (cached)
                    return { repo, slug: cached };
                const remote = await readOriginRemote(repo.path);
                const slug = remote ? parseGitHubSlugFromRemote(remote) : null;
                if (slug)
                    cache[repo.id] = slug;
                return { repo, slug };
            }));
            if (slugCache)
                await slugCache.save(cache);
            const remoteMatches = [];
            for (const { repo, slug } of slugByRepo) {
                if (!slug)
                    continue;
                if (slug.owner.toLowerCase() !== ref.owner.toLowerCase() || slug.repo.toLowerCase() !== ref.repo.toLowerCase()) {
                    continue;
                }
                if (ref.host && slug.host !== ref.host.toLowerCase())
                    continue;
                remoteMatches.push(repo);
            }
            if (remoteMatches.length === 1) {
                return { status: 'resolved', repo: remoteMatches[0], ref };
            }
            if (remoteMatches.length > 1) {
                return { status: 'ambiguous', candidates: remoteMatches };
            }
            return { status: 'not_found' };
        },
        async prepareIssueTask(issue, repo) {
            const name = `issue-${issue.number}-${slugify(issue.repo)}`.slice(0, 48);
            const args = worktreeCreateArgs(repo.id, name, issue.number);
            return {
                issue,
                repo,
                suggestedWorktreeName: name,
                orcaCommand: [orca, ...args].join(' '),
                summary: `Create worktree "${name}" for ${issue.owner}/${issue.repo}#${issue.number} (no agent until you run one).`
            };
        },
        async createIssueTask(input) {
            const args = worktreeCreateArgs(input.repo.id, input.suggestedWorktreeName, input.issue.number);
            const result = await runOrca(args);
            if (!result.ok) {
                throw new Error(result.stderr.trim() || 'orca worktree create failed');
            }
            let parsed;
            try {
                parsed = JSON.parse(result.stdout);
            }
            catch {
                throw new Error('orca worktree create returned invalid JSON');
            }
            const worktreeId = parsed.result?.id;
            const path = parsed.result?.path;
            if (!worktreeId || !path) {
                throw new Error('orca worktree create returned unexpected JSON');
            }
            return { worktreeId, path, branch: parsed.result?.branch };
        }
    };
}
function worktreeCreateArgs(repoId, name, issueNumber) {
    return [
        'worktree',
        'create',
        '--repo',
        `id:${repoId}`,
        '--name',
        name,
        '--issue',
        String(issueNumber),
        '--json'
    ];
}
function slugify(value) {
    return value.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
}
//# sourceMappingURL=orca-adapter.js.map