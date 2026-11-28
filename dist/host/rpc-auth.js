import { randomBytes, timingSafeEqual } from 'node:crypto';
export const RPC_BODY_MAX_BYTES = 64 * 1024;
export function createRpcToken() {
    return randomBytes(32).toString('hex');
}
export function rpcAuthHeader(headers) {
    const raw = headers.authorization;
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string' || !value.startsWith('Bearer '))
        return null;
    const token = value.slice('Bearer '.length).trim();
    return token.length > 0 ? token : null;
}
export function verifyRpcToken(provided, expected) {
    if (!provided || provided.length !== expected.length)
        return false;
    try {
        return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
    }
    catch {
        return false;
    }
}
//# sourceMappingURL=rpc-auth.js.map