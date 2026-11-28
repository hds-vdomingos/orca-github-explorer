import { issueRefKey } from './context-builder.js';
import { isIssueRef } from './issue-ref.js';
const STORE_KEY = 'relationships';
export function createRelationshipStore(storage) {
    async function readAll() {
        const raw = await storage.get(STORE_KEY);
        if (!Array.isArray(raw))
            return [];
        return raw.filter(isRelationshipLink);
    }
    return {
        list: readAll,
        async upsert(link) {
            const all = await readAll();
            const key = link.issue ? issueRefKey(link.issue) : null;
            const next = key
                ? [...all.filter((row) => !(row.issue && issueRefKey(row.issue) === key)), link]
                : [...all, link];
            await storage.set(STORE_KEY, next);
        },
        async forIssue(ref) {
            const key = issueRefKey(ref);
            const all = await readAll();
            return all.find((row) => row.issue && issueRefKey(row.issue) === key) ?? null;
        }
    };
}
function isRelationshipLink(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const row = value;
    if (row.provenance !== 'verified' && row.provenance !== 'user-confirmed' && row.provenance !== 'inferred') {
        return false;
    }
    if (row.issue !== undefined && !isIssueRef(row.issue))
        return false;
    return true;
}
//# sourceMappingURL=relationships.js.map