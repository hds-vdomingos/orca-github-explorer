export function parseIssueRefParams(params) {
    const owner = String(params.owner ?? '').trim();
    const repo = String(params.repo ?? '').trim();
    const numberRaw = params.number;
    const number = typeof numberRaw === 'number' ? numberRaw : Number(numberRaw);
    if (!owner || !repo || !Number.isInteger(number) || number <= 0) {
        throw new Error('owner, repo, and positive integer number are required');
    }
    const host = params.host === undefined ? undefined : String(params.host).trim() || undefined;
    return host ? { owner, repo, number, host } : { owner, repo, number };
}
export function parsePageParam(params, key, fallback) {
    if (params[key] === undefined)
        return fallback;
    const page = Number(params[key]);
    if (!Number.isInteger(page) || page < 1) {
        throw new Error(`${key} must be a positive integer`);
    }
    return page;
}
export function isIssueRef(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const row = value;
    return (typeof row.owner === 'string' &&
        row.owner.length > 0 &&
        typeof row.repo === 'string' &&
        row.repo.length > 0 &&
        typeof row.number === 'number' &&
        Number.isInteger(row.number) &&
        row.number > 0);
}
//# sourceMappingURL=issue-ref.js.map