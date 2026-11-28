import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRpcBody } from './bridge.js';
import { rpcErrorFromUnknown } from './rpc-error.js';
import { RPC_BODY_MAX_BYTES, rpcAuthHeader, verifyRpcToken } from './rpc-auth.js';
const __dirname = dirname(fileURLToPath(import.meta.url));
export const LOCAL_UI_CSP = "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
export async function startLocalExplorerServer(runtime, options) {
    const uiPath = existsSync(join(__dirname, 'ui.html'))
        ? join(__dirname, 'ui.html')
        : join(__dirname, '../webview/ui.html');
    const uiHtml = readFileSync(uiPath, 'utf8');
    const preferredPort = options.port ?? 0;
    const rpcToken = options.rpcToken;
    const sessionExchange = options.sessionExchange;
    let boundPort = preferredPort;
    const server = http.createServer(async (req, res) => {
        try {
            assertLocalHost(req.headers.host, boundPort);
            if (req.method === 'GET' && (req.url === '/' || req.url?.startsWith('/?'))) {
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Content-Security-Policy': LOCAL_UI_CSP
                });
                res.end(uiHtml);
                return;
            }
            if (req.method === 'POST' && req.url === '/session/exchange') {
                const body = (await readJson(req, RPC_BODY_MAX_BYTES));
                const code = typeof body.code === 'string' ? body.code.trim() : '';
                if (!code) {
                    writeJson(res, 400, { ok: false, error: 'code is required' });
                    return;
                }
                const token = sessionExchange.exchange(code);
                if (!token) {
                    writeJson(res, 401, { ok: false, error: 'invalid or expired code' });
                    return;
                }
                writeJson(res, 200, { ok: true, value: { token } });
                return;
            }
            if (req.method === 'POST' && req.url === '/rpc') {
                const provided = rpcAuthHeader(req.headers);
                if (!verifyRpcToken(provided, rpcToken)) {
                    writeJson(res, 401, { ok: false, error: 'unauthorized', code: 'unauthorized' });
                    return;
                }
                const body = await readJson(req, RPC_BODY_MAX_BYTES);
                const rpc = parseRpcBody(body);
                const value = await runtime.handleRpc(rpc.method, rpc.params ?? {});
                writeJson(res, 200, { ok: true, value });
                return;
            }
            res.writeHead(404);
            res.end('not found');
        }
        catch (error) {
            const mapped = rpcErrorFromUnknown(error);
            writeJson(res, mapped.status, mapped.body);
        }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(preferredPort, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    boundPort = typeof address === 'object' && address ? address.port : preferredPort;
    return {
        port: boundPort,
        url: `http://127.0.0.1:${boundPort}/`,
        close: () => new Promise((resolve, reject) => {
            sessionExchange.dispose();
            server.close((err) => (err ? reject(err) : resolve()));
        })
    };
}
function assertLocalHost(hostHeader, port) {
    if (!hostHeader)
        return;
    const allowed = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!allowed.has(hostHeader)) {
        throw new Error('invalid host');
    }
}
function readJson(req, maxBytes) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(new Error('body too large'));
                req.destroy();
                return;
            }
            chunks.push(Buffer.from(chunk));
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            }
            catch {
                reject(new Error('invalid JSON body'));
            }
        });
        req.on('error', reject);
    });
}
function writeJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}
//# sourceMappingURL=local-server.js.map