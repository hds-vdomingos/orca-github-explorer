import { inflateRawSync } from 'node:zlib';
import { parse as parseYaml } from 'yaml';
const MAX_LOG_ARCHIVE = 32 * 1024 * 1024;
const MAX_UNCOMPRESSED = 64 * 1024 * 1024;
const MAX_MATCHES = 100;
const MAX_REDIRECTS = 3;
export async function handleActionsOperation(context, operation, params) {
    const api = new ActionsApi(context);
    switch (operation) {
        case 'listWorkflows': return api.listWorkflows(params);
        case 'getWorkflowDetails': return api.getWorkflowDetails(params);
        case 'listRuns': return api.listRuns(params);
        case 'listBranches': return api.listBranches(params);
        case 'dispatch': return api.dispatch(params);
        case 'rerun': return api.rerun(params);
        case 'cancel': return api.cancel(params);
        case 'listArtifacts': return api.listArtifacts(params);
        case 'searchLogs': return api.searchLogs(params);
        case 'downloadArtifact': return api.downloadArtifact(params);
        default: throw new Error(`Unknown Actions operation: ${operation}`);
    }
}
class ActionsApi {
    context;
    base;
    fetcher;
    constructor(context) {
        this.context = context;
        this.base = (context.apiBase ?? 'https://api.github.com').replace(/\/$/u, '');
        this.fetcher = context.fetchImpl ?? fetch;
    }
    repoPath(suffix) {
        return `/repos/${encodeURIComponent(this.context.ref.owner)}/${encodeURIComponent(this.context.ref.repo)}/${suffix}`;
    }
    actionsPath(suffix) {
        return this.repoPath(`actions/${suffix}`);
    }
    async request(path, init = {}) {
        const url = path.startsWith('http') ? path : this.base + path;
        const response = await this.fetcher(url, {
            signal: init.signal ?? AbortSignal.timeout(20_000),
            ...init,
            headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${this.context.token}`,
                'X-GitHub-Api-Version': '2022-11-28',
                ...(init.headers ?? {})
            }
        });
        if (!response.ok) {
            let message = `GitHub Actions API error (${response.status})`;
            try {
                const body = await response.clone().json();
                if (typeof body.message === 'string' && body.message.trim())
                    message = body.message;
            }
            catch { /* keep status text if GitHub returns a non-JSON error */ }
            throw new Error(message);
        }
        return response;
    }
    async fetchBinary(path, maxBytes) {
        let url = this.base + path;
        for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
            const response = await this.fetcher(url, {
                redirect: 'manual',
                signal: AbortSignal.timeout(30_000),
                headers: {
                    Accept: 'application/vnd.github+json',
                    ...(url.startsWith(this.base + '/') ? {
                        Authorization: `Bearer ${this.context.token}`,
                        'X-GitHub-Api-Version': '2022-11-28'
                    } : {})
                }
            });
            if ([301, 302, 303, 307, 308].includes(response.status)) {
                if (redirects === MAX_REDIRECTS)
                    throw new Error('Too many artifact download redirects');
                const location = response.headers.get('location');
                if (!location)
                    throw new Error('Download redirect did not include a location');
                const next = new URL(location, url);
                if (next.protocol !== 'https:')
                    throw new Error('Refusing non-HTTPS download redirect');
                url = next.toString();
                continue;
            }
            if (!response.ok)
                throw await this.apiError(response);
            const bytes = await readLimitedBody(response, maxBytes);
            return { response, bytes };
        }
        throw new Error('Unable to download archive');
    }
    async apiError(response) {
        let message = `GitHub Actions API error (${response.status})`;
        try {
            const body = await response.clone().json();
            if (typeof body.message === 'string' && body.message.trim())
                message = body.message;
        }
        catch { /* use status when error body is not JSON */ }
        return new Error(message);
    }
    async listWorkflows(params) {
        const page = positiveInt(params.page, 1);
        const perPage = Math.min(100, positiveInt(params.perPage, 30));
        const response = await this.request(this.actionsPath(`workflows?per_page=${perPage}&page=${page}`));
        const body = await response.json();
        const items = await Promise.all((body.workflows ?? []).map(async (workflow) => {
            let lastRunAt = null;
            try {
                const runs = await (await this.request(this.actionsPath(`workflows/${workflow.id}/runs?per_page=1`))).json();
                lastRunAt = runs.workflow_runs?.[0]?.created_at ?? null;
            }
            catch { /* leave summary available if run metadata is inaccessible */ }
            return {
                id: workflow.id,
                name: workflow.name,
                path: workflow.path,
                state: workflow.state,
                url: workflow.html_url,
                lastRunAt
            };
        }));
        return { items, page, nextPage: hasNext(response) ? page + 1 : null };
    }
    async getWorkflowDetails(params) {
        const workflowId = positiveInt(params.workflowId, 0);
        const requestedRef = typeof params.ref === 'string' && params.ref ? params.ref : null;
        const ref = requestedRef ?? await this.defaultBranch();
        const workflow = await (await this.request(this.actionsPath(`workflows/${workflowId}`))).json();
        const fileResponse = await this.request(`${this.repoPath(`contents/${workflow.path}`)}?ref=${encodeURIComponent(ref)}`);
        const file = await fileResponse.json();
        if (file.encoding !== 'base64' || !file.content) {
            return { workflowId, ref, supportsDispatch: false, dispatchInputs: [] };
        }
        let document;
        try {
            document = parseYaml(Buffer.from(file.content.replace(/\s/gu, ''), 'base64').toString('utf8'));
        }
        catch (error) {
            throw new Error(`Could not parse workflow YAML: ${error instanceof Error ? error.message : String(error)}`);
        }
        const root = asRecord(document);
        const on = root?.on;
        const hasDispatch = isRecord(on)
            ? Object.prototype.hasOwnProperty.call(on, 'workflow_dispatch')
            : Array.isArray(on)
                ? on.includes('workflow_dispatch')
                : on === 'workflow_dispatch';
        if (!hasDispatch)
            return { workflowId, ref, supportsDispatch: false, dispatchInputs: [] };
        const dispatch = isRecord(on) ? on.workflow_dispatch : true;
        const inputs = isRecord(dispatch) ? dispatch.inputs : undefined;
        return {
            workflowId,
            ref,
            supportsDispatch: true,
            dispatchInputs: isRecord(inputs) ? Object.entries(inputs).map(([name, value]) => mapDispatchInput(name, value)) : []
        };
    }
    async defaultBranch() {
        const repository = await (await this.request(this.repoPath(''))).json();
        if (typeof repository.default_branch !== 'string' || !repository.default_branch) {
            throw new Error('Repository response did not include a default branch');
        }
        return repository.default_branch;
    }
    async listRuns(params) {
        const page = positiveInt(params.page, 1);
        const perPage = Math.min(100, positiveInt(params.perPage, 30));
        const query = new URLSearchParams({ page: String(page), per_page: String(perPage) });
        if (typeof params.ref === 'string' && params.ref)
            query.set('branch', params.ref);
        const workflowId = params.workflowId === undefined ? null : positiveInt(params.workflowId, 0);
        const endpoint = workflowId === null
            ? this.actionsPath(`runs?${query}`)
            : this.actionsPath(`workflows/${workflowId}/runs?${query}`);
        const response = await this.request(endpoint);
        const body = await response.json();
        return {
            items: (body.workflow_runs ?? []).map(mapRun),
            page,
            nextPage: hasNext(response) ? page + 1 : null
        };
    }
    async listBranches(params) {
        const page = positiveInt(params.page, 1);
        const perPage = Math.min(100, positiveInt(params.perPage, 100));
        const response = await this.request(`${this.repoPath('branches')}?per_page=${perPage}&page=${page}`);
        const rows = await response.json();
        return {
            items: rows.map(row => ({ name: row.name, sha: row.commit.sha })),
            page,
            nextPage: hasNext(response) ? page + 1 : null
        };
    }
    async dispatch(params) {
        const workflowId = positiveInt(params.workflowId, 0);
        const ref = requiredString(params.ref, 'ref');
        const inputs = objectValue(params.inputs ?? {}, 'inputs');
        const response = await this.request(this.actionsPath(`workflows/${workflowId}/dispatches`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ref, inputs })
        });
        return { ok: true, status: response.status };
    }
    async rerun(params) {
        const runId = positiveInt(params.runId, 0);
        const route = params.failedOnly === true ? 'rerun-failed-jobs' : 'rerun';
        const response = await this.request(this.actionsPath(`runs/${runId}/${route}`), { method: 'POST' });
        return { ok: true, status: response.status };
    }
    async cancel(params) {
        const response = await this.request(this.actionsPath(`runs/${positiveInt(params.runId, 0)}/cancel`), { method: 'POST' });
        return { ok: true, status: response.status };
    }
    async listArtifacts(params) {
        const runId = positiveInt(params.runId, 0);
        const page = positiveInt(params.page, 1);
        const perPage = Math.min(100, positiveInt(params.perPage, 30));
        const response = await this.request(this.actionsPath(`runs/${runId}/artifacts?per_page=${perPage}&page=${page}`));
        const body = await response.json();
        return {
            items: (body.artifacts ?? []).map(mapArtifact),
            page,
            nextPage: hasNext(response) ? page + 1 : null
        };
    }
    async downloadArtifact(params) {
        const runId = positiveInt(params.runId, 0);
        const artifactId = positiveInt(params.artifactId, 0);
        let page = 1;
        let artifact;
        while (!artifact) {
            const response = await this.request(this.actionsPath(`runs/${runId}/artifacts?per_page=100&page=${page}`));
            const body = await response.json();
            artifact = body.artifacts?.find(row => row.id === artifactId);
            if (artifact || !hasNext(response))
                break;
            page++;
        }
        if (!artifact)
            throw new Error('Artifact not found for selected run');
        if (artifact.expired)
            throw new Error('Artifact has expired');
        const { response, bytes } = await this.fetchBinary(this.actionsPath(`artifacts/${artifactId}/zip`), this.archiveLimit());
        return {
            id: artifactId,
            name: artifact.name,
            contentType: response.headers.get('content-type') ?? 'application/zip',
            contentBase64: bytes.toString('base64')
        };
    }
    archiveLimit() {
        const requested = this.context.maxArchiveBytes ?? MAX_LOG_ARCHIVE;
        return Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, MAX_LOG_ARCHIVE) : MAX_LOG_ARCHIVE;
    }
    async searchLogs(params) {
        const runId = positiveInt(params.runId, 0);
        const query = requiredString(params.query, 'query');
        const { bytes } = await this.fetchBinary(this.actionsPath(`runs/${runId}/logs`), this.archiveLimit());
        return { runId, query, matches: searchZip(bytes, query) };
    }
}
async function readLimitedBody(response, limit) {
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > limit)
        throw new Error(`Download exceeds ${limit} byte limit`);
    if (!response.body)
        return Buffer.alloc(0);
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            length += value.byteLength;
            if (length > limit) {
                await reader.cancel();
                throw new Error(`Download exceeds ${limit} byte limit`);
            }
            chunks.push(value);
        }
    }
    finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks, length);
}
function hasNext(response) {
    return /rel="next"/u.test(response.headers.get('link') ?? '');
}
function mapDispatchInput(name, value) {
    const input = asRecord(value);
    const result = { name, required: input?.required === true };
    if (typeof input?.description === 'string')
        result.description = input.description;
    if (typeof input?.type === 'string')
        result.type = input.type;
    if (typeof input?.default === 'string' || typeof input?.default === 'number' || typeof input?.default === 'boolean')
        result.default = input.default;
    if (Array.isArray(input?.options))
        result.options = input.options.filter((item) => typeof item === 'string');
    return result;
}
function mapArtifact(artifact) {
    return { id: artifact.id, name: artifact.name, sizeInBytes: artifact.size_in_bytes, expired: artifact.expired, expiresAt: artifact.expires_at };
}
function asRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function requiredString(value, name) {
    if (typeof value !== 'string' || !value.trim())
        throw new Error(`${name} is required`);
    return value;
}
function positiveInt(value, fallback) {
    const number = Number(value ?? fallback);
    if (!Number.isSafeInteger(number) || number < 1)
        throw new Error('Expected a positive integer');
    return number;
}
function objectValue(value, name) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error(`${name} must be an object`);
    return value;
}
function mapRun(run) {
    return {
        id: run.id,
        workflowId: run.workflow_id,
        name: run.name,
        runNumber: run.run_number,
        displayTitle: run.display_title?.trim() || run.name,
        status: run.status,
        conclusion: run.conclusion,
        event: run.event,
        headBranch: run.head_branch,
        headSha: run.head_sha,
        url: run.html_url,
        createdAt: run.created_at,
        updatedAt: run.updated_at
    };
}
function searchZip(zip, query) {
    const matches = [];
    let total = 0;
    for (let eocd = zip.length - 22; eocd >= Math.max(0, zip.length - 65_558); eocd--) {
        if (zip.readUInt32LE(eocd) !== 0x06054b50)
            continue;
        const count = zip.readUInt16LE(eocd + 10);
        let offset = zip.readUInt32LE(eocd + 16);
        for (let index = 0; index < count; index++) {
            if (zip.readUInt32LE(offset) !== 0x02014b50)
                throw new Error('Invalid log archive');
            const method = zip.readUInt16LE(offset + 10);
            const compressedSize = zip.readUInt32LE(offset + 20);
            const nameLength = zip.readUInt16LE(offset + 28);
            const extraLength = zip.readUInt16LE(offset + 30);
            const commentLength = zip.readUInt16LE(offset + 32);
            const localOffset = zip.readUInt32LE(offset + 42);
            const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
            offset += 46 + nameLength + extraLength + commentLength;
            if (name.endsWith('/'))
                continue;
            const localNameLength = zip.readUInt16LE(localOffset + 26);
            const localExtraLength = zip.readUInt16LE(localOffset + 28);
            const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
            const compressed = zip.subarray(dataOffset, dataOffset + compressedSize);
            let raw;
            if (method === 0)
                raw = compressed;
            else if (method === 8) {
                const remaining = MAX_UNCOMPRESSED - total;
                if (remaining <= 0)
                    throw new Error('Expanded log archive exceeds 64 MiB limit');
                try {
                    raw = inflateRawSync(compressed, { maxOutputLength: remaining });
                }
                catch (error) {
                    throw new Error(error instanceof Error && error.message.includes('maxOutputLength') ? 'Expanded log archive exceeds 64 MiB limit' : 'Could not decompress log archive');
                }
            }
            else
                continue;
            total += raw.length;
            if (total > MAX_UNCOMPRESSED)
                throw new Error('Expanded log archive exceeds 64 MiB limit');
            const lines = raw.toString('utf8').split(/\r?\n/u);
            for (let line = 0; line < lines.length && matches.length < MAX_MATCHES; line++) {
                if (lines[line].toLocaleLowerCase().includes(query.toLocaleLowerCase())) {
                    matches.push({ file: name, line: line + 1, text: lines[line].slice(0, 2_000) });
                }
            }
        }
        return matches;
    }
    throw new Error('Invalid log archive');
}
//# sourceMappingURL=actions-operations.js.map