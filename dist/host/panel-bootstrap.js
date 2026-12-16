import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
const BOOTSTRAP_ATTR = 'data-orca-gh-bootstrap';
/** Orca may reset panel.html on load; storage keeps the last good bootstrap. */
export const PANEL_BOOTSTRAP_STORAGE_KEY = 'panel_bootstrap_v1';
/** Writable plugin folder (Development path) while worker runs from a hashed install. */
export const PANEL_MIRROR_ROOT_STORAGE_KEY = 'panel_mirror_root_v1';
/** Orca plugin storage value cap (see plugin-host-api). */
export const PANEL_BOOTSTRAP_STORAGE_MAX_BYTES = 256 * 1024;
/** Target size before persisting; trim bodies/jobs to stay under the hard cap. */
export const PANEL_BOOTSTRAP_STORAGE_TRIM_BYTES = 200 * 1024;
/** Job detail embedded in panel.html (newest runs only). */
export const PANEL_BOOTSTRAP_PANEL_JOBS_MAX = 8;
/** Target JSON size for panel.html bootstrap embed (100 runs, light payloads). */
export const PANEL_BOOTSTRAP_PANEL_TARGET_BYTES = 140 * 1024;
const STORAGE_BODY_MAX_CHARS = 2_000;
/** Issue/PR bodies embedded in panel.html (full markdown for detail view). */
export const PANEL_BODY_MAX_CHARS = 14_000;
function truncateText(text, max) {
    const chars = [...text];
    if (chars.length <= max)
        return text;
    return chars.slice(0, max).join('') + '…';
}
function truncateRecordValues(record, max) {
    const out = {};
    for (const [key, value] of Object.entries(record)) {
        out[key] = truncateText(value, max);
    }
    return out;
}
/** Panel iframe embed — never drop workflowRuns; trim bodies and job maps. */
export function trimBootstrapForPanel(bootstrap) {
    if (!bootstrap.repo)
        return bootstrap;
    const keepJobRunIds = new Set(bootstrap.workflowRuns.slice(0, PANEL_BOOTSTRAP_PANEL_JOBS_MAX).map((run) => String(run.id)));
    const jobsByRunId = {};
    for (const [runId, jobs] of Object.entries(bootstrap.jobsByRunId)) {
        if (!keepJobRunIds.has(runId))
            continue;
        jobsByRunId[runId] = jobs.map((job) => ({
            ...job,
            annotations: job.annotations?.slice(0, 8)
        }));
    }
    let out = {
        ...bootstrap,
        issueBodyByNumber: truncateRecordValues(bootstrap.issueBodyByNumber, PANEL_BODY_MAX_CHARS),
        prBodyByNumber: truncateRecordValues(bootstrap.prBodyByNumber, PANEL_BODY_MAX_CHARS),
        contextByNumber: truncateRecordValues(bootstrap.contextByNumber, STORAGE_BODY_MAX_CHARS),
        jobsByRunId
    };
    // Keep contextByNumber (≤ CONTEXT_PREFETCH × 2k chars): dropping it made "Copy context" a no-op.
    let size = JSON.stringify(out).length;
    const dropJobIds = Object.keys(out.jobsByRunId);
    while (size > PANEL_BOOTSTRAP_PANEL_TARGET_BYTES && dropJobIds.length) {
        const id = dropJobIds.pop();
        if (id)
            delete out.jobsByRunId[id];
        size = JSON.stringify(out).length;
    }
    return out;
}
/** Storage copy only — panel.html uses trimBootstrapForPanel on sync. */
export function trimBootstrapForStorage(bootstrap) {
    if (!bootstrap.repo)
        return bootstrap;
    const out = {
        ...bootstrap,
        issueBodyByNumber: truncateRecordValues(bootstrap.issueBodyByNumber, STORAGE_BODY_MAX_CHARS),
        prBodyByNumber: truncateRecordValues(bootstrap.prBodyByNumber, STORAGE_BODY_MAX_CHARS),
        contextByNumber: truncateRecordValues(bootstrap.contextByNumber, STORAGE_BODY_MAX_CHARS),
        jobsByRunId: { ...bootstrap.jobsByRunId }
    };
    const size = () => Buffer.byteLength(JSON.stringify(out));
    if (size() <= PANEL_BOOTSTRAP_STORAGE_TRIM_BYTES)
        return out;
    for (const run of [...out.workflowRuns].reverse()) {
        delete out.jobsByRunId[String(run.id)];
        if (size() <= PANEL_BOOTSTRAP_STORAGE_TRIM_BYTES)
            return out;
    }
    // Prefer complete lists to long descriptions when the host storage budget is tight.
    for (const details of [out.issueBodyByNumber, out.prBodyByNumber, out.contextByNumber]) {
        for (const key of Object.keys(details).reverse()) {
            delete details[key];
            if (size() <= PANEL_BOOTSTRAP_STORAGE_TRIM_BYTES)
                return out;
        }
    }
    out.workflowRuns = out.workflowRuns.slice();
    out.pullRequests = out.pullRequests.slice();
    out.issues = out.issues.slice();
    out.workflows = out.workflows.slice();
    while (size() > PANEL_BOOTSTRAP_STORAGE_TRIM_BYTES) {
        const largest = [out.workflowRuns, out.pullRequests, out.issues, out.workflows].sort((a, b) => b.length - a.length)[0];
        if (!largest?.length)
            break;
        largest.pop();
    }
    return out;
}
const ACTIVE_RUN_STATUSES = new Set(['in_progress', 'queued', 'pending', 'waiting']);
export function bootstrapHasActiveWorkflowRuns(bootstrap) {
    if (!bootstrap?.workflowRuns?.length)
        return false;
    return bootstrap.workflowRuns.some((run) => ACTIVE_RUN_STATUSES.has(run.status));
}
export function isStoredPanelBootstrap(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const row = value;
    return typeof row.generatedAt === 'string' && Array.isArray(row.issues);
}
export function readPanelBootstrapFromHtml(html) {
    const match = html.match(new RegExp(`<div id="orca-gh-bootstrap" ${BOOTSTRAP_ATTR}="([^"]*)"`, 'u'));
    if (!match?.[1])
        return null;
    try {
        const json = Buffer.from(match[1], 'base64url').toString('utf8');
        return JSON.parse(json);
    }
    catch {
        return null;
    }
}
/** Dev / non-hashed installs may embed bootstrap in panel.html; hashed installs must not. */
export function normalizePanelMirrorRoot(path) {
    const trimmed = path.trim();
    return trimmed ? trimmed.replace(/\/+$/, '') : null;
}
export function publishPanelBootstrap(panelHtmlPath, mutableInstall, bootstrap) {
    if (!panelHtmlPath || !mutableInstall)
        return;
    writePanelBootstrap(panelHtmlPath, trimBootstrapForPanel(bootstrap));
}
export function panelMirrorHtmlPath(mirrorRoot) {
    return `${normalizePanelMirrorRoot(mirrorRoot)}/panel.html`;
}
export function writePanelBootstrap(panelHtmlPath, bootstrap) {
    let html = readFileSync(panelHtmlPath, 'utf8');
    const encoded = Buffer.from(JSON.stringify(bootstrap), 'utf8').toString('base64url');
    const block = `<div id="orca-gh-bootstrap" ${BOOTSTRAP_ATTR}="${encoded}" hidden></div>`;
    if (html.includes('id="orca-gh-bootstrap"')) {
        html = html.replace(/<div id="orca-gh-bootstrap"[^>]*><\/div>/u, block);
    }
    else {
        html = html.replace('</body>', `${block}\n</body>`);
    }
    const tmp = `${panelHtmlPath}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, html, 'utf8');
    try {
        renameSync(tmp, panelHtmlPath);
    }
    finally {
        rmSync(tmp, { force: true });
    }
}
export const PANEL_BOOTSTRAP_LOADING_MESSAGE = 'Loading GitHub data for the focused worktree…';
export function loadingBootstrap() {
    return emptyBootstrap(PANEL_BOOTSTRAP_LOADING_MESSAGE);
}
export function panelHtmlHasBootstrap(html) {
    return readPanelBootstrapFromHtml(html) !== null;
}
export function emptyBootstrap(error) {
    return {
        generatedAt: new Date().toISOString(),
        authSource: 'none',
        repo: null,
        error,
        issues: [],
        pullRequests: [],
        workflows: [],
        workflowRuns: [],
        contextByNumber: {},
        issueBodyByNumber: {},
        prBodyByNumber: {},
        jobsByRunId: {}
    };
}
export function buildPanelBootstrap(authSource, ctx, data) {
    const fullName = `${ctx.ref.owner}/${ctx.ref.repo}`;
    return {
        generatedAt: new Date().toISOString(),
        authSource,
        ...(ctx.focusScope ? { focusScope: ctx.focusScope } : {}),
        repo: {
            fullName,
            ref: ctx.ref,
            orcaRepoId: ctx.orcaRepo.id,
            displayName: ctx.orcaRepo.displayName,
            branch: ctx.branch,
            worktreePath: ctx.orcaRepo.path
        },
        viewer: data.viewer ?? null,
        defaultBranch: data.defaultBranch ?? null,
        dashboardAt: data.dashboardAt ?? null,
        issues: data.issues,
        pullRequests: data.pullRequests,
        workflows: data.workflows,
        workflowRuns: data.workflowRuns,
        contextByNumber: data.contextByNumber,
        issueBodyByNumber: data.issueBodyByNumber,
        prBodyByNumber: data.prBodyByNumber,
        jobsByRunId: data.jobsByRunId
    };
}
/** @deprecated use buildPanelBootstrap */
export function bootstrapFromRepo(authSource, ctx, issues, contextByNumber) {
    return buildPanelBootstrap(authSource, ctx, {
        issues,
        pullRequests: [],
        workflows: [],
        workflowRuns: [],
        contextByNumber,
        issueBodyByNumber: {},
        prBodyByNumber: {},
        jobsByRunId: {}
    });
}
//# sourceMappingURL=panel-bootstrap.js.map