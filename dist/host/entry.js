import { PluginRuntime } from './plugin-runtime.js';
import { bootstrapHasActiveWorkflowRuns, isStoredPanelBootstrap, PANEL_BOOTSTRAP_STORAGE_KEY } from './panel-bootstrap.js';
import { parseWorkspaceHostResult, readWorktreeFromOrca, resolveFocusedWorkspace, worktreeFocusScope } from './orca-workspace.js';
import { createSyncCoordinator } from './sync-coordinator.js';
const SYNC_ACTIVE_MS = 8_000;
const SYNC_IDLE_MS = 30_000;
const SYNC_HIDDEN_MS = 120_000;
const WORKTREE_POLL_MS = 3_000;
let syncLoopTimer = null;
let worktreePollTimer = null;
let lastWorktreeScope = '';
let autoSyncTicks = 0;
let lastPanelWake = Date.now();
function scheduleAutoSync(runtime, storage, delayMs, log, sync) {
    if (syncLoopTimer)
        clearTimeout(syncLoopTimer);
    syncLoopTimer = setTimeout(() => {
        void runAutoSync(runtime, storage, log, sync);
    }, delayMs);
}
async function runAutoSync(runtime, storage, log, sync) {
    if (sync.isRunning()) {
        scheduleAutoSync(runtime, storage, SYNC_ACTIVE_MS, log, sync);
        return;
    }
    let nextMs = SYNC_IDLE_MS;
    try {
        autoSyncTicks += 1;
        if (autoSyncTicks % 5 === 0)
            await sync.request('full');
        else
            await sync.request('runs');
        const stored = await storage.get(PANEL_BOOTSTRAP_STORAGE_KEY);
        if (stored?.syncError || Date.now() - lastPanelWake > 90_000)
            nextMs = SYNC_HIDDEN_MS;
        else if (isStoredPanelBootstrap(stored) && bootstrapHasActiveWorkflowRuns(stored))
            nextMs = SYNC_ACTIVE_MS;
    }
    catch (e) {
        log(e instanceof Error ? e.message : String(e));
    }
    finally {
        scheduleAutoSync(runtime, storage, nextMs, log, sync);
    }
}
const HOST_CALL_TIMEOUT_MS = 15_000;
/** Host IPC can drop a reply (sleep/wake); without a timeout syncInFlight stays true forever. */
function callHost(orca, method, params) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${method} timed out`)), HOST_CALL_TIMEOUT_MS);
    });
    return Promise.race([orca.host.call(method, params), timeout]).finally(() => clearTimeout(timer));
}
export default async function activate(orca) {
    const readWorkspace = async () => {
        const fromHost = parseWorkspaceHostResult(await callHost(orca, 'workspace.readContext'));
        const resolved = await resolveFocusedWorkspace(fromHost);
        if (resolved)
            return resolved;
        return readWorktreeFromOrca('active');
    };
    const storage = {
        get: async (key) => {
            const res = (await callHost(orca, 'storage.get', { key }));
            return res?.value;
        },
        set: async (key, value) => {
            await callHost(orca, 'storage.set', { key, value });
        },
        delete: async (key) => {
            await callHost(orca, 'storage.delete', { key });
        }
    };
    const runtime = new PluginRuntime({
        readWorkspace,
        storage,
        secrets: {
            get: async (key) => {
                const res = (await callHost(orca, 'secrets.get', { key }));
                return res?.value ?? null;
            },
            set: async (key, value) => {
                await callHost(orca, 'secrets.set', { key, value });
            }
        },
        notify: async (title, body) => {
            await callHost(orca, 'notifications.show', { title, body });
        }
    });
    const sync = createSyncCoordinator(kind => kind === 'full' ? runtime.syncPanel() : runtime.syncPanelRunsOnly(), (message) => orca.log(message));
    orca.commands.register('set-token', async (args) => {
        const token = typeof args === 'object' && args && 'token' in args ? String(args.token) : '';
        if (!token)
            throw new Error('token is required');
        await runtime.setToken(token);
        return { ok: true };
    });
    orca.commands.register('clear-token', async () => {
        await runtime.clearToken();
        return { ok: true };
    });
    orca.commands.register('work-on-issue-preview', async (args) => {
        return runtime.handleRpc('workOnIssuePreview', (args ?? {}));
    });
    orca.commands.register('copy-context', async (args) => {
        return runtime.handleRpc('copyContext', (args ?? {}));
    });
    const requestRefresh = () => {
        void sync.request('full');
    };
    orca.panels.handle('focused-cache', () => runtime.focusedCache());
    // Panel mutations and on-demand reads always resolve the currently focused repo in the worker.
    // The sandboxed panel never receives a GitHub token or a network-capable transport.
    orca.panels.handle('actions-operation', async (payload, context) => {
        const result = await runtime.handlePanelOperation('actions', payload, context?.signal);
        const operation = payload && typeof payload === 'object' ? payload.operation : null;
        if (!isConfirmationChallenge(result) && (operation === 'dispatch' || operation === 'rerun' || operation === 'cancel')) {
            void sync.request('runs');
        }
        return result;
    });
    orca.panels.handle('collaboration-operation', async (payload, context) => {
        const result = await runtime.handlePanelOperation('collaboration', payload, context?.signal);
        const operation = payload && typeof payload === 'object' ? payload.operation : null;
        if (!isConfirmationChallenge(result) && (operation === 'createIssue' || operation === 'commentOnIssue' || operation === 'assignIssue' || operation === 'setIssueLabels' || operation === 'closeIssue' || operation === 'mergePullRequest' || operation === 'submitPullRequestReview' || operation === 'createPullRequestReviewComment')) {
            void sync.request('full');
        }
        return result;
    });
    orca.panels.handle('wake', () => {
        const wasHidden = Date.now() - lastPanelWake > 90_000;
        lastPanelWake = Date.now();
        if (wasHidden) {
            void sync.request('runs');
            scheduleAutoSync(runtime, storage, SYNC_ACTIVE_MS, orca.log.bind(orca), sync);
        }
        return { ok: true };
    });
    orca.panels.handle('refresh', () => {
        requestRefresh();
        return { ok: true };
    });
    orca.commands.register('refresh', async () => {
        await sync.request('full');
        return { ok: true };
    });
    orca.events?.on('workspace.created', requestRefresh);
    orca.events?.on('workspace.removed', requestRefresh);
    await runtime.preparePanelBootstrap();
    requestRefresh();
    scheduleAutoSync(runtime, storage, SYNC_IDLE_MS, orca.log.bind(orca), sync);
    worktreePollTimer = setInterval(async () => {
        try {
            const scope = worktreeFocusScope(await readWorkspace());
            if (!scope || scope === lastWorktreeScope)
                return;
            if (sync.isRunning())
                return;
            lastWorktreeScope = scope;
            requestRefresh();
        }
        catch (e) {
            orca.log(e instanceof Error ? e.message : String(e));
        }
    }, WORKTREE_POLL_MS);
}
function isConfirmationChallenge(value) {
    return Boolean(value && typeof value === 'object' && value.confirmationRequired === true);
}
export async function deactivate() {
    if (syncLoopTimer) {
        clearTimeout(syncLoopTimer);
        syncLoopTimer = null;
    }
    if (worktreePollTimer) {
        clearInterval(worktreePollTimer);
        worktreePollTimer = null;
    }
}
//# sourceMappingURL=entry.js.map