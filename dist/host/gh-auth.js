import { spawnWithTimeout } from './spawn-with-timeout.js';
const TOKEN_KEY = 'github_token';
export async function resolveGitHubToken(secrets) {
    const gh = await spawnWithTimeout('gh', ['auth', 'token'], 5000);
    const fromGh = gh.ok ? gh.stdout.trim() : '';
    if (fromGh)
        return { token: fromGh, source: 'gh' };
    const stored = (await secrets.get(TOKEN_KEY))?.trim();
    if (stored)
        return { token: stored, source: 'secret' };
    throw new Error('No GitHub auth: run `gh auth login` (same as Orca Integrations), or set a plugin token via “GitHub Explorer: Set GitHub token”.');
}
export { TOKEN_KEY };
//# sourceMappingURL=gh-auth.js.map