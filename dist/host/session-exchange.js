export function createSessionExchange() {
    const entries = new Map();
    return {
        register(code, token, ttlMs) {
            entries.set(code, { token, expiresAt: Date.now() + ttlMs });
        },
        exchange(code) {
            const row = entries.get(code);
            if (!row || row.expiresAt < Date.now()) {
                entries.delete(code);
                return null;
            }
            entries.delete(code);
            return row.token;
        },
        dispose() {
            entries.clear();
        }
    };
}
//# sourceMappingURL=session-exchange.js.map