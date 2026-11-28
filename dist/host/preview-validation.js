import { isIssueRef } from '../domain/issue-ref.js';
const WORKTREE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
export function isStoredTaskPreview(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const row = value;
    if (!isIssueRef(row.issue))
        return false;
    if (typeof row.repo?.id !== 'string' || row.repo.id.length < 1 || row.repo.id.length > 128)
        return false;
    if (typeof row.repo.path !== 'string' || row.repo.path.length < 1)
        return false;
    if (typeof row.suggestedWorktreeName !== 'string' || !WORKTREE_NAME_RE.test(row.suggestedWorktreeName)) {
        return false;
    }
    if (typeof row.confirmNonce !== 'string' || row.confirmNonce.length < 16 || row.confirmNonce.length > 128) {
        return false;
    }
    return true;
}
//# sourceMappingURL=preview-validation.js.map