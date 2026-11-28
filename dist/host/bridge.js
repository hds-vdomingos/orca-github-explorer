const METHODS = [
    'health',
    'listRepos',
    'searchIssues',
    'getIssue',
    'copyContext',
    'workOnIssuePreview',
    'workOnIssueConfirm',
    'listRelationships'
];
export function parseRpcBody(body) {
    if (typeof body !== 'object' || body === null) {
        throw new Error('body must be an object');
    }
    const record = body;
    if (typeof record.method !== 'string' || !METHODS.includes(record.method)) {
        throw new Error('invalid method');
    }
    if (record.params !== undefined && (typeof record.params !== 'object' || record.params === null)) {
        throw new Error('params must be an object');
    }
    return {
        method: record.method,
        params: record.params ?? undefined
    };
}
//# sourceMappingURL=bridge.js.map