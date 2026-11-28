import { PluginRuntime } from './plugin-runtime.js';
import { bootstrapHasActiveWorkflowRuns, isStoredPanelBootstrap, PANEL_BOOTSTRAP_STORAGE_KEY } from './panel-bootstrap.js';
import { parseWorkspaceHostResult, readWorktreeFromOrca, resolveFocusedWorkspace, worktreeFocusScope } from './orca-workspace.js';
const SYNC_ACTIVE_MS = 8_000;
const SYNC_IDLE_MS = 30_000;
const WORKTREE_POLL_MS = 3_000;
let syncLoopTimer = null;
let worktreePollTimer = null;
let syncInFlight = false;
let lastWorktreeScope = '';
let autoSyncTicks = 0;
function scheduleAutoSync(runtime, storage, delayMs, log) {
    if (syncLoopTimer)
        clearTimeout(syncLoopTimer);
    syncLoopTimer = setTimeout(() => {
        void runAutoSync(runtime, storage, log);
    }, delayMs);
}
async function runAutoSync(runtime, storage, log) {
    if (syncInFlight) {
        scheduleAutoSync(runtime, storage, SYNC_ACTIVE_MS, log);
        return;
    }
    syncInFlight = true;
    let nextMs = SYNC_IDLE_MS;
    try {
        autoSyncTicks += 1;
        if (autoSyncTicks % 5 === 0)
            await runtime.syncPanel();
        else
            await runtime.syncPanelRunsOnly();
        const stored = await storage.get(PANEL_BOOTSTRAP_STORAGE_KEY);
        if (isStoredPanelBootstrap(stored) && bootstrapHasActiveWorkflowRuns(stored))
            nextMs = SYNC_ACTIVE_MS;
    }
    catch (e) {
        log(e instanceof Error ? e.message : String(e));
    }
    finally {
        syncInFlight = false;
        scheduleAutoSync(runtime, storage, nextMs, log);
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
    // Orca reaps idle workers ~5 min after the last command/event; this wakes it on demand.
    orca.commands.register('refresh', async () => {
        await runtime.syncPanel();
        return { ok: true };
    });
    if (orca.events) {
        const bumpSync = () => {
            if (syncInFlight)
                return;
            syncInFlight = true;
            void runtime
                .syncPanel()
                .catch((e) => orca.log(e instanceof Error ? e.message : String(e)))
                .finally(() => {
                syncInFlight = false;
            });
        };
        orca.events.on('workspace.created', bumpSync);
        orca.events.on('workspace.removed', bumpSync);
    }
    await runtime.preparePanelBootstrap();
    lastWorktreeScope = worktreeFocusScope(await readWorkspace());
    syncInFlight = true;
    try {
        await runtime.syncPanel();
    }
    catch (e) {
        orca.log(e instanceof Error ? e.message : String(e));
    }
    finally {
        syncInFlight = false;
    }
    scheduleAutoSync(runtime, storage, SYNC_IDLE_MS, orca.log.bind(orca));
    worktreePollTimer = setInterval(async () => {
        try {
            const scope = worktreeFocusScope(await readWorkspace());
            if (!scope || scope === lastWorktreeScope)
                return;
            lastWorktreeScope = scope;
            if (syncInFlight) {
                scheduleAutoSync(runtime, storage, SYNC_ACTIVE_MS, orca.log.bind(orca));
                return;
            }
            syncInFlight = true;
            await runtime.syncPanel();
        }
        catch (e) {
            orca.log(e instanceof Error ? e.message : String(e));
        }
        finally {
            syncInFlight = false;
        }
    }, WORKTREE_POLL_MS);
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