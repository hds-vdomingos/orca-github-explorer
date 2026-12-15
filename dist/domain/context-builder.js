export function issueRefKey(ref) {
    const host = ref.host ?? 'github.com';
    return `${host}/${ref.owner}/${ref.repo}#${ref.number}`;
}
/** Structured Markdown export with attribution and source links. */
export function buildIssueContextMarkdown(issue, ref, options) {
    const lines = [];
    lines.push(`# ${issue.title}`);
    lines.push('');
    lines.push(`- Source: ${issue.url}`);
    lines.push(`- Repository: ${ref.owner}/${ref.repo}`);
    lines.push(`- Issue: #${issue.number}`);
    lines.push(`- State: ${issue.state}`);
    if (issue.labels.length)
        lines.push(`- Labels: ${issue.labels.join(', ')}`);
    if (issue.assignees.length)
        lines.push(`- Assignees: ${issue.assignees.join(', ')}`);
    if (issue.milestone)
        lines.push(`- Milestone: ${issue.milestone}`);
    if (issue.relations) {
        const rel = issue.relations;
        if (rel.issueType?.name) lines.push(`- Type: ${rel.issueType.name}`);
        if (rel.parent) lines.push(`- Parent: [${rel.parent.title}](${rel.parent.url}) (${rel.parent.state})`);
        for (const [label, group] of [['Sub-issues', rel.subIssues], ['Blocked by', rel.blockedBy]]) {
            for (const item of group.nodes) lines.push(`- ${label}: [${item.title}](${item.url}) (${item.state})`);
            if (group.totalCount > group.nodes.length) lines.push(`- ${label}: showing ${group.nodes.length} of ${group.totalCount}; see GitHub for the rest`);
        }
    } else if (issue.relations === null) lines.push('- Issue relationships unavailable; check GitHub for parent issues and blockers.');
    lines.push('');
    lines.push('## Description');
    lines.push('');
    lines.push(issue.body.trim() || '_No description._');
    lines.push('');
    if (issue.comments.length) {
        lines.push('## Comments');
        lines.push('');
        if (options?.commentsTruncated || issue.commentsTruncated) {
            lines.push(`_Comment list truncated at ${issue.comments.length} items; fetch the issue on GitHub for the full thread._`);
            lines.push('');
        }
        for (const comment of issue.comments) {
            const who = comment.authorLogin ?? 'unknown';
            lines.push(`### ${who} (${comment.createdAt})`);
            lines.push(`[comment link](${comment.url})`);
            lines.push('');
            lines.push(comment.body.trim());
            lines.push('');
        }
    }
    return lines.join('\n');
}
//# sourceMappingURL=context-builder.js.map