/** Parse owner/repo/host from GitHub.com, Enterprise, and common SSH remotes. */
export function parseGitHubSlugFromRemote(url) {
    const trimmed = url.trim();
    const ssh = trimmed.match(/^git@([^:]+):([^/]+)\/(.+?)(?:\.git)?$/i);
    if (ssh) {
        return {
            host: ssh[1].toLowerCase(),
            owner: ssh[2],
            repo: stripGitSuffix(ssh[3])
        };
    }
    try {
        const parsed = new URL(trimmed);
        const parts = parsed.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
        if (parts.length < 2 || !parts[0] || !parts[1])
            return null;
        // shortcut: only treat two-segment paths as repos; deeper paths are ambiguous (GitLab groups)
        if (parts.length !== 2)
            return null;
        return {
            host: parsed.hostname.toLowerCase(),
            owner: parts[0],
            repo: stripGitSuffix(parts[1])
        };
    }
    catch {
        return null;
    }
}
export function hostFromIssueUrl(url) {
    try {
        return new URL(url).hostname.toLowerCase();
    }
    catch {
        return undefined;
    }
}
function stripGitSuffix(name) {
    return name.endsWith('.git') ? name.slice(0, -4) : name;
}
//# sourceMappingURL=remote-slug.js.map