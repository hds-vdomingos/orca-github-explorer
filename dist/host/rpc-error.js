import { GitHubError } from '../github/client.js';
export function rpcErrorFromUnknown(error) {
    if (error instanceof GitHubError) {
        const status = error.code === 'auth' ? 401 : error.code === 'rate_limit' ? 429 : 502;
        return {
            status,
            body: { ok: false, error: error.message, code: error.code }
        };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('body too large')) {
        return { status: 413, body: { ok: false, error: message, code: 'payload_too_large' } };
    }
    if (message.includes('unauthorized') || message.includes('authentication')) {
        return { status: 401, body: { ok: false, error: message, code: 'unauthorized' } };
    }
    if (message.includes('orca ') || message.includes('timed out')) {
        return { status: 502, body: { ok: false, error: message, code: 'orca_cli' } };
    }
    if (message.includes('required') || message.includes('invalid')) {
        return { status: 400, body: { ok: false, error: message, code: 'invalid_request' } };
    }
    return { status: 500, body: { ok: false, error: message, code: 'internal' } };
}
//# sourceMappingURL=rpc-error.js.map