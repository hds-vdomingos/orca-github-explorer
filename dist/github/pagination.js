export function parseLinkNext(header) {
    if (!header)
        return null;
    for (const part of header.split(',')) {
        const match = part.match(/<([^>]+)>;\s*rel="next"/);
        if (match?.[1])
            return match[1];
    }
    return null;
}
//# sourceMappingURL=pagination.js.map