const {chromium} = require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const browser = await chromium.launch({headless:true, executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  try {
    for (const width of [390, 1366]) {
      const page = await browser.newPage({viewport:{width,height:900}}), errors=[];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => { document.startViewTransition = undefined; });
      let listFails = false, releaseList;
      await page.route('**/api/v1/**', async route => {
        const p = new URL(route.request().url()).pathname;
        let data = {};
        if (p.endsWith('/access/status')) data = {authenticated:true,portal_managed:true,reviewer_authenticated:true};
        else if (p.endsWith('/ticket/stats')) data = {total:10,pending:3,processing:2,resolved:4,escalated:1};
        else if (p.endsWith('/ticket/admin/list')) {
          await new Promise(resolve => { releaseList = resolve; });
          if (listFails) return route.fulfill({status:500,contentType:'application/json',body:'{}'});
          data = {tickets:Array.from({length:10},(_,index)=>({ticket_id:`TK-demo-${index}`,player_uid:'10002',title:`示例工单${index}`,status:'escalated',priority:'P0',created_at:'2026-10-01T19:00:00'})),total:10};
        }
        await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
      });
      await page.goto('http://127.0.0.1:18189/admin/tickets');
      await page.getByRole('status').filter({hasText:'正在加载工单'}).waitFor();
      assert.equal(await page.locator('.ant-empty').count(), 0);
      assert.equal(await page.locator('.stat-value .ant-skeleton').count(), 5);
      assert.ok(!(await page.locator('body').innerText()).includes('support_tickets'));
      releaseList(); await page.getByText('示例工单0',{exact:true}).waitFor();
      assert.equal(await page.locator('.ant-table-tbody tr.ant-table-row').count(),10);
      assert.equal(await page.locator('.stat-value').first().innerText(),'10');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      listFails = true; await page.reload(); await page.getByRole('status').filter({hasText:'正在加载工单'}).waitFor();
      releaseList(); await page.getByRole('button',{name:'重新加载'}).waitFor();
      assert.equal(await page.locator('.ant-empty').count(),0);
      await page.route('https://portfolio.test/**', async route => {
        const p = new URL(route.request().url()).pathname;
        if (p === '/auth/logout') { await delay(500); return route.fulfill({status:200,body:'{}'}); }
        if (p === '/auth/login') return route.fulfill({status:200,contentType:'application/json',body:'{}'});
        const name = p === '/login' ? 'login.html' : p === '/' ? 'index.html' : p === '/experience/internship/' ? 'loading.html' : path.basename(p);
        const file = path.join(root,'deploy/portfolio',name);
        await route.fulfill({contentType:name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html',body:fs.existsSync(file)?fs.readFileSync(file):''});
      });
      await page.goto('https://portfolio.test/');
      await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowRight');
      await page.waitForFunction(()=>location.hash==='#work-2' && document.querySelector('[data-carousel]').getAttribute('aria-busy')==='false');
      await page.goto('https://portfolio.test/experience/internship/');
      assert.equal(await page.locator('[data-carousel="experience"]').count(), 1); {
        await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
        await page.waitForFunction(()=>location.hash==='#page-4' && document.querySelector('[data-carousel]').getAttribute('aria-busy')==='false');
      }
      await page.goto('https://portfolio.test/');
      await page.evaluate(()=>{sessionStorage.setItem('gsa_player_token','old');sessionStorage.setItem('gsa_player_profile','{}');sessionStorage.setItem('demo-chat:10002','old conversation');sessionStorage.setItem('unrelated','keep');});
      await page.locator('[data-logout]').first().click();
      await page.getByText('正在退出…',{exact:true}).waitFor();
      await page.waitForURL(url=>url.pathname==='/login');
      assert.deepEqual(await page.evaluate(()=>[sessionStorage.getItem('gsa_player_token'),sessionStorage.getItem('demo-chat:10002'),sessionStorage.getItem('unrelated')]),[null,null,'keep']);
      await page.evaluate(()=>{sessionStorage.setItem('demo-chat:10002','stale');sessionStorage.setItem('gsa_player_token','stale');});
      await page.locator('.pin-digit').first().fill('1234'); await page.locator('[type=submit]').click();
      await page.waitForURL(url=>url.pathname==='/');
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('demo-chat:10002')),null);
      assert.deepEqual(errors,[]);
      await page.close(); console.log('PASS',width,'delayed list, loading statistics, list error, rapid arrows, logout feedback and fresh Demo');
    }
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
