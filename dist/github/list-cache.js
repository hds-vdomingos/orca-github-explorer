// GitHub remains authoritative for removals, pagination and permission changes.
export function conditionalListFetch(fetchImpl = fetch) {
    const pages = new Map();
    return async (input, init) => {
        const url = String(input);
        if (!/\/(issues|pulls|actions\/runs|actions\/workflows)\?/.test(url))
            return fetchImpl(input, init);
        const cached = pages.get(url);
        const headers = new Headers(init?.headers);
        if (cached)
            headers.set('If-None-Match', cached.etag);
        const response = await fetchImpl(input, { ...init, headers });
        if (response.status === 304 && cached)
            return new Response(cached.body, { headers: cached.headers });
        pages.delete(url);
        const etag = response.headers.get('etag');
        if (response.ok && etag && !response.headers.get('cache-control')?.includes('no-store')) {
            const body = await response.arrayBuffer();
            if (body.byteLength <= 2 * 1024 * 1024) {
                if (pages.size >= 16)
                    pages.delete(pages.keys().next().value);
                pages.set(url, { etag, body, headers: new Headers(response.headers) });
            }
            return new Response(body, { status: response.status, headers: response.headers });
        }
        return response;
    };
}
//# sourceMappingURL=list-cache.js.map