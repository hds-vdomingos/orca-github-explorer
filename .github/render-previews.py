"""Render marketplace previews with Chrome's offline command-line renderer."""
import base64
import json
import os
import sys
import re
import subprocess
import tempfile
from datetime import date, timedelta
from pathlib import Path

repo = Path.cwd()
panel = (repo / 'panel.html').read_text()
dataset = dict(generatedAt='2026-11-28T10:15:00Z', authSource='gh', repo=dict(ref=dict(owner='hds-vdomingos',repo='orca-github-explorer'),fullName='hds-vdomingos/orca-github-explorer', displayName='github-explorer', branch='main'), workflows=[dict(id=1,name='Verify release')], pullRequests=[], issues=[], contextByNumber={}, issueBodyByNumber={}, prBodyByNumber={}, jobsByRunId={})
issue = dict(number=24, title='Keep the selected issue when refreshing', state='open', updatedAt=dataset['generatedAt'], labels=['sidebar','usability'], authorLogin='demo-contributor', url='https://example.invalid/issues/24')
dataset['issues'] = [issue]
dataset['issueBodyByNumber']['24'] = '## Current behavior\nRefreshing the Issues tab returns to the list.\n\n## Expected behavior\nKeep the selected issue open while its description updates.\n\n## Acceptance criteria\n- Preserve the selected issue.\n- Update its description and labels.'
dataset['contextByNumber']['24'] = 'Keep the selected issue when refreshing.'
titles = ['Verify the Windows launcher', 'Refresh the issue sidebar', 'Package the release archive', 'Check the empty panel cache', 'Validate the plugin manifest', 'Test repository matching']
dataset['workflowRuns'] = [dict(id=80-i,workflowId=1,runNumber=80-i,name='Verify release',displayTitle=t,status='completed',conclusion='failure' if i==0 else 'success',event='push',headBranch='fix/windows-launcher' if i==0 else 'main',headSha=['0a4cf37','407da8b','911fb53','2e97cab','29cc741','eca42bc'][i],createdAt=dataset['generatedAt'],updatedAt=dataset['generatedAt']) for i,t in enumerate(titles)]
pr = dict(number=37, title='Preserve the selected issue after refresh', headBranch='fix/issue-selection',
          state='open', draft=False, authorLogin='demo-contributor', updatedAt=dataset['generatedAt'],
          url='https://example.invalid/pull/37')
pr.update(headRepository='hds-vdomingos/orca-github-explorer', headSha='407da8b', status=dict(merge='BLOCKED',review='REVIEW_REQUIRED',checks='PENDING',requested=True,requestsPartial=False,unresolved=1,threadsPartial=False,queue=None))
dataset.update(viewer='demo-reviewer', defaultBranch='main', dashboardAt=dataset['generatedAt'], runsAt=dataset['generatedAt'], githubHealth=dict(indicator='none', description='All Systems Operational', checkedAt=dataset['generatedAt'], incidents=[]))
dataset['workflowRuns'][0].update(status='in_progress', conclusion=None)
dataset['workflowRuns'][1].update(conclusion='failure')
start = date(2026, 11, 15)
dataset['workflowHistory'] = dict(checkedAt=dataset['generatedAt'], incomplete=False, error=False, days=[dict(date=str(start + timedelta(days=i)), passed=(i * 3) % 8, failed=1 if i in (4, 10) else 0, cancelled=1 if i == 7 else 0, other=1 if i == 13 else 0) for i in range(14)])
dataset['pullRequests'] = [pr, dict(number=36,title='Improve workflow summaries',headBranch='feature/workflows',headRepository='hds-vdomingos/orca-github-explorer',headSha='911fb53',state='open',draft=False,authorLogin='demo-contributor',updatedAt=dataset['generatedAt'],url='https://example.invalid/pull/36',status=dict(merge='CLEAN',review='APPROVED',checks='SUCCESS',requested=False,requestsPartial=False,unresolved=0,threadsPartial=False,queue=None))]
dataset['prBodyByNumber']['37'] = '## Summary\nKeep the issue detail open when a new snapshot arrives.\n\n## Verification\nSelect an issue, refresh the panel, and confirm the selection is preserved.'
dataset['jobsByRunId']['80'] = [
    dict(name='Windows · launcher tests', status='completed', conclusion='failure', steps=[
        dict(number=1, name='Check out sources', conclusion='success'),
        dict(number=2, name='Resolve the CLI path', conclusion='failure')],
        annotations=[dict(level='failure', path='tests/launcher.test.ts', startLine=42,
                          message='Expected the workspace path to retain its spaces.')]),
    dict(name='Ubuntu · package checks', status='in_progress', conclusion=None)]
views = {
    'cover': ("setTab('overview');", "document.querySelectorAll('.run-strip button').length === 6 && document.querySelector('.review-bar') !== null"),
    'insights': ("setTab('overview');document.querySelector('.history-chart').scrollIntoView({block:'center'});", "document.querySelectorAll('.history-column').length === 14"),
    'prs': ("setTab('prs');", "document.querySelectorAll('#list-prs li').length === 2"),
    'overview': ("setTab('prs');", "document.querySelectorAll('#list-prs li').length === 2"),
     'dispatch': ("setTab('actions');document.getElementById('workflow-load').click();", "document.querySelector('#dispatch-inputs select') !== null"),
    'actions': ("setTab('actions');", "document.querySelectorAll('#panel-actions li').length === 6"),
    'issue': ("setTab('issues');enterIssueDetail(bootstrap.issues[0]);document.getElementById('issue-reply-form').scrollIntoView({block:'center'});",
              "!document.getElementById('item-detail-copy').hidden && !document.getElementById('item-detail-work').hidden"),
    'run-detail': ("enterRunDetail(bootstrap.workflowRuns[0]);document.querySelector('.job-annotations').scrollIntoView({block:'center'});document.querySelector('#run-detail-view .detail-scroll').scrollTop -= 45;",
                   "document.querySelector('.job-annotations').textContent.includes('launcher.test.ts:42')"),
    'pr-detail': ("setTab('prs');enterPrDetail(bootstrap.pullRequests[0]);await loadPrReviewContext();await new Promise(r=>setTimeout(r,10));document.getElementById('pr-diff').scrollIntoView({block:'center'});",
                  "document.querySelector('#pr-files').textContent.includes('panel.html')"),
}
# Use a fixed clock so the dated fixture never displays a stale-data warning.
panel=panel.replace("<script>", "<script>window.onerror = (m) => parent.document.documentElement.dataset.error=m;window.orca = {host:{call: async name => name === 'workspace.readContext' ? {displayName:'github-explorer',branch:'main'} : {}},plugin:{request:async(n,p)=>({listWorkflows:{items:[{id:1,name:'Verify release',lastRunAt:'2026-11-28'}]},listBranches:{items:[{name:'main'}]},getWorkflowDetails:{supportsDispatch:true,dispatchInputs:[{name:'platform',type:'choice',options:['All platforms','Windows','macOS','Linux']}]},getPullRequestReviewContext:{headSha:'407da8b',files:[{filename:'panel.html',status:'modified',additions:1,deletions:1}],nextPage:null},getPullRequestDiff:{headSha:'407da8b',diff:'@@ -42 +42 @@\\n- renderList()\\n+ restoreSelection()'},getIssueEditContext:{labels:['sidebar','usability'],assignees:[]}}[p?.operation]||{})}};Date.now = () => Date.parse('2026-11-28T10:16:00Z');</script><script>",1)
encoded=base64.urlsafe_b64encode(json.dumps(dataset).encode()).decode().rstrip('=')
panel=re.sub(r'data-orca-gh-bootstrap="[^"]+"',f'data-orca-gh-bootstrap="{encoded}"',panel)
out=repo/'media'
out.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory() as tmp:
    for slug,headline,body in [
        ('cover','GitHub in your sidebar','Follow a workflow run, open a pull request or check an issue from your Orca worktree.'),
        ('overview','Open pull requests','See review decisions, checks and merge status before opening a PR.'),
        ('insights','Workflow history','See daily results for the past 14 days. Open the breakdown for the counts.'),
        ('dispatch','Run a workflow','Choose a branch and inputs, then review the dispatch.'),
        ('actions','Find a workflow run','Browse runs across branches and select one to see its jobs.'),
        ('issue','Work on an issue','Reply, change assignees or labels, and close an issue from the sidebar.'),
        ('run-detail','Find the failing step','Open a run to see its jobs, steps and check annotations.'),
        ('pr-detail','Review a pull request','Read changed files and comment on a line. Reviews and merges use the commit you inspected.')]:
        if sys.argv[1:] and slug not in sys.argv[1:]:
            continue
        from html import escape
        def state_for(view, total):
            action, ready_check = views[view]
            return panel.replace('</body>', """<script>
              window.addEventListener('load', () => setTimeout(async () => {
                %s
                await new Promise(r => setTimeout(r, 50)); const ready = %s;
                parent.__previewFailed = parent.__previewFailed || !ready;
                parent.__previewCount++;
                if (parent.__previewCount === %d) parent.document.documentElement.dataset.preview = parent.__previewFailed ? 'failed' : 'ready';
              }, 100))
            </script></body>""" % (action, ready_check, total))
        state = state_for(slug, 1)
        content = f'<main><header>GitHub Explorer for Orca</header><h1>{headline}</h1><p>{body}</p><small>Example data</small></main><section><iframe title="{headline}" srcdoc="{escape(state,quote=True)}"></iframe></section>'
        layout = """body{display:grid;grid-template-columns:minmax(0,515px) 845px;justify-content:space-between;align-items:center;padding:64px;gap:48px}section{height:844px;padding:12px}iframe{width:390px;height:390px;transform:scale(2.1)}"""
        if slug in ('cover', 'insights'):
            layout = """body{display:grid;grid-template-columns:minmax(0,600px) 745px;justify-content:space-between;align-items:center;padding:64px;gap:48px}section{height:838px;padding:12px}iframe{width:390px;height:440px;transform:scale(1.85)}"""
        page=f'''<!doctype html><meta charset="utf-8"><style>
        *{{box-sizing:border-box}}body{{margin:0;background:#122421;color:#f8f6eb;font-family:Arial,sans-serif;height:1000px}}
        header{{font-size:21px;color:#a5d8bb;font-weight:600}} h1{{font-family:Georgia,serif;font-weight:400;letter-spacing:-1.5px;font-size:56px;line-height:1.08;margin:26px 0 18px}}
        p{{font-size:27px;line-height:1.4;color:#d1dfd4}} small{{display:block;margin-top:64px;color:#aac4b6;font-size:16px}}
        section{{background:#222728;border:1px solid #59736b;border-radius:13px;overflow:hidden}}
        iframe{{transform-origin:top left;border:0;display:block;background:#202426}}
        {layout}
        </style><script>window.__previewCount=0;window.__previewFailed=false</script>{content}'''
        path=Path(tmp)/f'{slug}.html'
        path.write_text(page)
        chrome=[os.environ.get('CHROME_BIN', 'google-chrome'),'--headless','--no-sandbox','--disable-gpu','--hide-scrollbars','--virtual-time-budget=800','--window-size=1600,1000']
        dom=subprocess.check_output([*chrome,f'--user-data-dir={tmp}/{slug}-check','--dump-dom',path.as_uri()],text=True)
        assert '<html data-preview="ready">' in dom, slug + ': ' + dom[:500]
        subprocess.run([*chrome,f'--user-data-dir={tmp}/{slug}-capture',f'--screenshot={out / (slug+".png")}',path.as_uri()],check=True)
