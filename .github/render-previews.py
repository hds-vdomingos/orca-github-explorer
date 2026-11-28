"""Render marketplace previews with Chrome's offline command-line renderer."""
import base64
import json
import re
import subprocess
import tempfile
from pathlib import Path

repo = Path.cwd()
panel = (repo / 'panel.html').read_text()
dataset = dict(generatedAt='2026-11-28T10:15:00Z', authSource='gh', repo=dict(fullName='hds-vdomingos/orca-github-explorer', displayName='github-explorer', branch='main'), workflows=[dict(id=1,name='Verify release')], pullRequests=[], issues=[], contextByNumber={}, issueBodyByNumber={}, prBodyByNumber={}, jobsByRunId={})
issue = dict(number=24, title='Keep the selected issue when refreshing', state='open', updatedAt=dataset['generatedAt'], labels=['sidebar','usability'], authorLogin='demo-contributor', url='https://example.invalid/issues/24')
dataset['issues'] = [issue]
dataset['issueBodyByNumber']['24'] = '## Current behavior\nRefreshing the Issues tab returns to the list.\n\n## Expected behavior\nKeep the selected issue open while its description updates.\n\n## Acceptance criteria\n- Preserve the selected issue.\n- Update its description and labels.'
dataset['contextByNumber']['24'] = 'Keep the selected issue when refreshing.'
titles = ['Verify the Windows launcher', 'Refresh the issue sidebar', 'Package the release archive', 'Check the empty panel cache', 'Validate the plugin manifest', 'Test repository matching']
dataset['workflowRuns'] = [dict(id=80-i,workflowId=1,runNumber=80-i,name='Verify release',displayTitle=t,status='completed',conclusion='failure' if i==0 else 'success',event='push',headBranch='fix/windows-launcher' if i==0 else 'main',headSha=['0a4cf37','407da8b','911fb53','2e97cab','29cc741','eca42bc'][i],createdAt=dataset['generatedAt'],updatedAt=dataset['generatedAt']) for i,t in enumerate(titles)]
# Use a fixed clock so the dated fixture never displays a stale-data warning.
panel=panel.replace("<script>", "<script>Date.now = () => Date.parse('2026-11-28T10:16:00Z');</script><script>",1)
encoded=base64.urlsafe_b64encode(json.dumps(dataset).encode()).decode().rstrip('=')
panel=re.sub(r'data-orca-gh-bootstrap="[^"]+"',f'data-orca-gh-bootstrap="{encoded}"',panel)
out=repo/'media'
out.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory() as tmp:
    for slug,headline,body in [
        ('actions','See the run that failed.','The Actions tab follows your focused worktree. Scan recent runs across branches and open one for job details.'),
        ('issue','Give your agent the issue context.','Read the issue, copy its context, or prepare a worktree command to review and run.')]:
        state=panel.replace('</body>',"""<script>
          window.addEventListener('load', () => setTimeout(() => {
            %s
            const ready = %s;
            parent.document.documentElement.dataset.preview = ready ? 'ready' : 'failed';
          }, 100))
        </script></body>""" % ("setTab('issues');enterIssueDetail(bootstrap.issues[0]);" if slug=='issue' else '',
           "!document.getElementById('item-detail-copy').hidden && !document.getElementById('item-detail-work').hidden" if slug=='issue' else "document.querySelectorAll('#panel-actions li').length === 6"))
        from html import escape
        page=f'''<!doctype html><meta charset="utf-8"><style>
        *{{box-sizing:border-box}}body{{margin:0;background:#122421;color:#f8f6eb;font-family:Arial,sans-serif;height:1000px;display:grid;grid-template-columns:610px 1fr;align-items:center;padding:54px;gap:50px}}
        header{{font-size:23px;letter-spacing:.04em;color:#a5d8bb;font-weight:600}}
        h1{{font-family:Georgia,serif;font-weight:400;letter-spacing:-4px;font-size:89px;line-height:1.01;margin:43px 0 27px}}
        p{{font-size:28px;line-height:1.45;color:#d1dfd4;max-width:530px}}
        small{{display:block;margin-top:86px;color:#aac4b6;font-size:17px;letter-spacing:.07em}}
        section{{height:843px;background:#222728;border:1px solid #59736b;border-radius:13px;padding:13px;overflow:hidden}}
        iframe{{transform-origin:top left;transform:scale(1.4);width:71.42857%;height:582px;border:0;display:block;background:#202426}}
        </style><main><header>GitHub Explorer for Orca</header><h1>{headline}</h1><p>{body}</p><small>Panel preview · illustrative data</small></main><section><iframe srcdoc="{escape(state,quote=True)}"></iframe></section>'''
        path=Path(tmp)/f'{slug}.html'
        path.write_text(page)
        chrome=['google-chrome','--headless','--no-sandbox','--disable-gpu','--hide-scrollbars','--virtual-time-budget=800','--window-size=1600,1000',f'--user-data-dir={tmp}/profile']
        dom=subprocess.check_output([*chrome,'--dump-dom',path.as_uri()],text=True)
        assert '<html data-preview="ready">' in dom, 'Preview missing expected panel content'
        subprocess.run([*chrome,f'--screenshot={out / (slug+".png")}',path.as_uri()],check=True)
