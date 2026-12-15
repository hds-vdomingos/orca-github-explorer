import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveGitHubToken } from './gh-auth.js';
import { handleActionsOperation } from '../github/actions-operations.js';
import { handleCollaborationOperation } from '../github/collaboration-operations.js';
const CONFIRM_TTL_MS = 60_000;
const MAX_PENDING_CONFIRMATIONS = 256;
const CONFIRM_REQUIRED = new Set(['dispatch', 'rerun', 'cancel', 'mergePullRequest', 'closeIssue']);
const pendingConfirmations = new Map();
export async function handlePanelOperation(kind, payload, readActive, secrets, signal) {
    if (!payload || typeof payload !== 'object')
        throw new Error('Operation request must be an object');
    const request = payload;
    if (typeof request.operation !== 'string' || !request.operation.trim())
        throw new Error('Operation is required');
    if (!request.repo || typeof request.repo.owner !== 'string' || typeof request.repo.repo !== 'string' || typeof request.repo.branch !== 'string') {
        throw new Error('Repository context is missing; refresh the panel and try again.');
    }
    const active = await readActive();
    if (active.status !== 'ready' || !active.ref || active.branch === undefined) {
        throw new Error('Focus a mapped GitHub worktree before using this action.');
    }
    if (active.ref.host && active.ref.host.toLowerCase() !== 'github.com') {
        throw new Error('This operation supports github.com repositories only.');
    }
    if (request.repo.host && request.repo.host.toLowerCase() !== 'github.com') {
        throw new Error('This operation supports github.com repositories only.');
    }
    const sameRef = active.ref.owner.toLowerCase() === request.repo.owner.toLowerCase() &&
        active.ref.repo.toLowerCase() === request.repo.repo.toLowerCase() &&
        (active.ref.host ?? '').toLowerCase() === (request.repo.host ?? '').toLowerCase();
    if (!sameRef || (kind === 'actions' && active.branch !== request.repo.branch)) {
        throw new Error('The focused repository or branch changed. Refresh the panel before continuing.');
    }
    const params = request.params && typeof request.params === 'object' ? request.params : {};
    if (requiresConfirmation(kind, request.operation)) {
        const fingerprint = confirmationFingerprint(kind, request.operation, active.ref, request.repo, params);
        if (request.confirmToken === undefined)
            return createConfirmation(request.operation, params, fingerprint);
        if (typeof request.confirmToken !== 'string' || !request.confirmToken) {
            throw new Error('Confirmation token is invalid or expired. Start the confirmation again.');
        }
        const pending = pendingConfirmations.get(request.confirmToken);
        if (!pending || pending.expiresAt <= Date.now()) {
            pendingConfirmations.delete(request.confirmToken);
            throw new Error('Confirmation token is invalid or expired. Start the confirmation again.');
        }
        if (pending.fingerprint !== fingerprint) {
            throw new Error('The operation changed after confirmation was prepared. Start the confirmation again.');
        }
        // Delete synchronously before any further await so double submits cannot both mutate.
        pendingConfirmations.delete(request.confirmToken);
    }
    const { token } = await resolveGitHubToken(secrets);
    const fetchImpl = signal
        ? (input, init = {}) => fetch(input, {
            ...init,
            signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal
        })
        : undefined;
    const context = { ref: active.ref, token, ...(fetchImpl ? { fetchImpl } : {}) };
    if (kind === 'actions' && request.operation === 'downloadArtifact') {
        const artifact = await handleActionsOperation(context, request.operation, params);
        if (typeof artifact.contentBase64 !== 'string')
            throw new Error('The artifact download did not contain file data.');
        const name = safeFilename(artifact.name || 'artifact.zip');
        const downloads = join(homedir(), 'Downloads');
        await mkdir(downloads, { recursive: true });
        const target = join(downloads, `${Date.now()}-${randomUUID()}-${name}`);
        const temporary = `${target}.partial`;
        try {
            await writeFile(temporary, Buffer.from(artifact.contentBase64, 'base64'), { flag: 'wx' });
            await rename(temporary, target);
        }
        catch (error) {
            await rm(temporary, { force: true }).catch(() => { });
            throw error;
        }
        return { name, path: target };
    }
    return kind === 'actions'
        ? handleActionsOperation(context, request.operation, params)
        : handleCollaborationOperation(context, request.operation, params);
}
function requiresConfirmation(kind, operation) {
    return CONFIRM_REQUIRED.has(operation) && ((kind === 'actions' && ['dispatch', 'rerun', 'cancel'].includes(operation)) ||
        (kind === 'collaboration' && ['mergePullRequest', 'closeIssue'].includes(operation)));
}
function createConfirmation(operation, params, fingerprint) {
    pruneConfirmations();
    if (pendingConfirmations.size >= MAX_PENDING_CONFIRMATIONS) {
        const oldest = pendingConfirmations.keys().next().value;
        if (oldest)
            pendingConfirmations.delete(oldest);
    }
    const confirmToken = randomUUID().replaceAll('-', '');
    const expiresAt = Date.now() + CONFIRM_TTL_MS;
    pendingConfirmations.set(confirmToken, { expiresAt, fingerprint });
    return {
        confirmationRequired: true,
        confirmToken,
        expiresAt,
        operation,
        target: confirmationTarget(operation, params),
        message: operation === 'mergePullRequest' ? `Confirm merge request for ${confirmationTarget(operation, params)}. This may merge other open pull requests below it in a stack or add it to a merge queue.` : `Confirm ${operationLabel(operation)} for ${confirmationTarget(operation, params)}.`
    };
}
function pruneConfirmations() {
    const now = Date.now();
    for (const [token, value] of pendingConfirmations)
        if (value.expiresAt <= now)
            pendingConfirmations.delete(token);
}
function confirmationFingerprint(kind, operation, activeRef, displayedRepo, params) {
    return createHash('sha256').update(canonicalJson([kind, operation, activeRef, displayedRepo, params])).digest('hex');
}
function canonicalJson(value) {
    if (Array.isArray(value))
        return `[${value.map(canonicalJson).join(',')}]`;
    if (value && typeof value === 'object') {
        const record = value;
        return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}
function confirmationTarget(operation, params) {
    switch (operation) {
        case 'dispatch': return `workflow ${String(params.workflowId ?? '?')} on ${String(params.ref ?? '?')}`;
        case 'rerun': return `run ${String(params.runId ?? '?')}`;
        case 'cancel': return `run ${String(params.runId ?? '?')}`;
        case 'mergePullRequest': return `pull request #${String(params.number ?? '?')}`;
        case 'closeIssue': return `issue #${String(params.number ?? '?')}`;
        default: return operation;
    }
}
function operationLabel(operation) {
    switch (operation) {
        case 'dispatch': return 'dispatch workflow';
        case 'rerun': return 'rerun workflow';
        case 'cancel': return 'cancel workflow';
        case 'mergePullRequest': return 'merge';
        case 'closeIssue': return 'close';
        default: return operation;
    }
}
function safeFilename(value) {
    const safe = value.replace(/[/\\\0-\x1f]/g, '_').trim().slice(0, 160) || 'artifact';
    return /\.zip$/iu.test(safe) ? safe : `${safe}.zip`;
}
//# sourceMappingURL=panel-operations.js.map