"""Run with the manufacturing-mode Vite server on port 5196. Replay frozen responses in the real UI."""
import json
import re
import subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
out = root / 'outputs/能效助手-第四阶段B整改'
out.mkdir(exist_ok=True)
base = 'http://localhost:5196/Generic_Energy_Carbon_Platform/'
old = root / 'outputs/20261125-balance-release'
sample = root / 'outputs/能效助手-第四阶段A加'
scenes = [('原六月', '六月', 6), ('新六月','6月',6), ('新九月','9月',9), ('新十月','10月',10),
          ('新年度','年度',12), ('新三月','3月',3), ('原多发现','多项发现',6), ('原局部不足','局部不足',6), ('原数据不足','数据不足',6)]
def replay(key):
    code = """import {BalanceAiService} from './server/balance-ai/service.ts';
import fs from 'node:fs';const s=new BalanceAiService();
const snap=JSON.parse(fs.readFileSync(process.argv[1],'utf8')).snapshot;
const r=s.diagnose({...snap,attachmentIds:[]}); console.log(JSON.stringify(s.readDiagnosis(r.analysisId,0)));s.close();"""
    run = subprocess.run(['node','--input-type=module','-e',code,str(old/(key+'-输入.json'))],cwd=root,capture_output=True,check=True)
    return json.loads(run.stdout)

index=[]
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',headless=True)
    for i,(name,key,month) in enumerate(scenes):
        version = replay(key) if name.startswith('原') else json.loads((sample/(key+'-基础版.json')).read_text('utf-8'))
        result=version['result']
        period=result['period']
        diagnosis=result['diagnosis']
        page=browser.new_page(viewport={'width':1440,'height':900},device_scale_factor=1)
        page.set_default_timeout(15000)
        page.route('**/api/balance-ai/diagnose',lambda r:r.fulfill(json={'analysis':{'diagnosis':diagnosis,'analysisId':result['analysisId'],'conversation':{'mode':'local'}}}))
        page.route('**/api/balance-ai/diagnosis-version',lambda r:r.fulfill(json={'result':result,'pending':False}))
        page.goto(base+'asset-strategy/balance?year='+str(period['year'])+'&month='+str(period['month'])+'&grain='+period['grain'])
        page.get_by_role('button',name='开始智能分析').click()
        drawer=page.get_by_role('dialog').first
        drawer.locator('.energy-lead').wait_for()
        report=page.get_by_role('button',name='查看基础报告')
        report.wait_for()
        row={'场景':name,'来源':key+('-输入' if name.startswith('原') else '-基础版'),'analysisId':result['analysisId'],'revision':result['revision']}
        if i<5:
            for width,height in ([(1440,900),(1280,800),(390,844)] if i==0 else [(1440,900)]):
                page.set_viewport_size({'width':width,'height':height})
                page.screenshot(path=out/(name+'-'+str(width)+'.png'))
                row[str(width)]=drawer.evaluate('(d)=>({width:d.clientWidth,overflow:d.scrollWidth>d.clientWidth,headline:getComputedStyle(d.querySelector(".energy-lead h3")).fontSize})')
            page.set_viewport_size({'width':1440,'height':900})
            if i==0:
                content=drawer.locator('[class*="conversation"]').first
                extra=content.evaluate('e=>e.scrollHeight-e.clientHeight')
                page.set_viewport_size({'width':1440,'height':900+extra+50})
                drawer.screenshot(path=out/'原六月-完整展开.png')
                page.set_viewport_size({'width':1440,'height':900})
        report.click()
        article=page.locator('article.energy-report')
        article.wait_for()
        assert article.locator(':scope > .report-section').count()==5
        text=article.inner_text()
        assert article.get_attribute('data-analysis-id') == result['analysisId'] and result['analysisId'] not in text
        primary = next((t for t in diagnosis['analysis']['themes'] if t['id']==diagnosis['analysis'].get('primaryThemeId')),None)
        if primary:
            assert primary['conclusion'] in text
        for item in diagnosis['highlights']:
            for finding in item.get('reportFindings',[]):
                assert finding['title'] in text and finding['action'] in text
        if name=='新六月':
            assert '10.61%' in text and '15.14' in text and '规模贡献' in text
        if name=='新九月':
            assert '510,000' in text and '可追溯' in text
        if name=='新年度':
            assert '2026年与2025年1—10月同期' in text
        if name=='新十月':
            assert '0 项正式发现' in text and '-3.93' in text
        if name=='原六月':
            assert '蒸汽消费偏高' in text and '4.85' in text and '430.94' in text and '95.44%' in text
            assert '（产量变化影响）' in text and '（综合能耗变化）' in text
            assert article.locator('.diagnosis-card').filter(has_text='动力中心 · 蒸汽消费偏高').count()==1
        if i<5:
            html=page.evaluate("""async()=>{const a=document.querySelector('article.energy-report');const css=await import('/Generic_Energy_Carbon_Platform/src/pages/newPrototype/balanceReportPage.css?raw');const banner=await import('/Generic_Energy_Carbon_Platform/src/pages/newPrototype/balanceReportBanner.webp?inline');return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+a.querySelector('h1').textContent+'</title><style>'+css.default.replaceAll('./balanceReportBanner.webp',banner.default)+'</style><div class="balance-report-page"><div class="workspace">'+document.querySelector('.balance-report-page .sidebar').outerHTML+'<main class="main">'+a.outerHTML+'</main></div></div></html>'}""")
            (out/(name+'.html')).write_text(html,encoding='utf-8')
        if i in (0,3,4):
            for button,ext in [('Word','docx'),('PDF','pdf')]:
                with page.expect_download(timeout=60000) as download:
                    page.get_by_role('button',name='导出 '+button).click()
                download.value.save_as(out/(name+'.'+ext))
        index.append(row)
        (out/'版本与视口.json').write_text(json.dumps(index,ensure_ascii=False,indent=2),encoding='utf-8')
        page.close()
        print(name,flush=True)
    browser.close()
