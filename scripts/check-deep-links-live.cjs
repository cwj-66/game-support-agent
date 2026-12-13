const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict');
const base='https://chenwj.click';
(async()=>{
  assert.ok(process.env.PORTFOLIO_TEST_PIN,'Missing test PIN environment variable');
  const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  try {
    const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(base+'/chat');await page.waitForURL(url=>url.pathname==='/login');
    await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);await page.locator('[type=submit]').click();await page.waitForURL('**/accounts');
    for(const width of [390,1366]) {
      await page.setViewportSize({width,height:900});
      await page.locator('.account-card').filter({hasText:'UID 10002'}).getByRole('button').click();await page.waitForURL('**/chat');
      await page.locator('.logout-button').click();await page.locator('.player-notice').getByText('正在退出…',{exact:true}).waitFor();await page.waitForURL('**/accounts');
      console.log('PASS player logout feedback',width);
    }
    const document=await context.request.get(base+'/chat');assert.equal(document.status(),200);assert.match(document.headers()['cache-control'],/no-store/);
    const cachedHtml=await document.text();const assets=[...cachedHtml.matchAll(/(?:src|href)="(\/assets\/[^"\s]+)"/g)].map(match=>match[1]);assert.ok(assets.some(asset=>asset.endsWith('.js')));
    await page.goto(base+'/');
    await page.route('**/auth/logout',async route=>{
      const response=await route.fetch();await new Promise(resolve=>setTimeout(resolve,400));await route.fulfill({response});
    });
    await page.locator('[data-logout]').first().click();await page.getByText('正在退出…',{exact:true}).waitFor();await page.waitForURL(url=>url.pathname==='/login');
    for(const asset of assets){
      const response=await context.request.get(base+asset,{maxRedirects:0});assert.equal(response.status(),200);
      assert.match(response.headers()['content-type'],asset.endsWith('.js')?/javascript/:/css/);
      assert.ok(!(await response.text()).trimStart().startsWith('<!doctype'));
    }
    const missing=await context.request.get(base+'/assets/does-not-exist-regression.js',{maxRedirects:0});assert.equal(missing.status(),404);
    for(const path of ['/chat','/tickets','/accounts','/admin/tickets']){
      const response=await context.request.get(base+path,{maxRedirects:0});assert.equal(response.status(),303);
      assert.equal(new URL(response.headers().location,base).pathname,'/login');assert.match(response.headers()['cache-control'],/no-store/);
    }
    for(const width of [390,1366]){
      await page.setViewportSize({width,height:900});await page.goto(base+'/chat');await page.waitForURL(url=>url.pathname==='/login');
      await page.locator('.pin-digit').first().waitFor();assert.equal(new URL(page.url()).searchParams.get('next'),'/chat');
      // 强制模拟浏览器保留旧 HTML：公共脚本必须可加载，AccessGate 应整页跳登录。
      let used=false;
      await page.route('**/chat',async route=>{if(!used&&route.request().isNavigationRequest()){used=true;return route.fulfill({contentType:'text/html',body:cachedHtml});}await route.continue();});
      await page.goto(base+'/chat');await page.waitForURL(url=>url.pathname==='/login');await page.locator('.pin-digit').first().waitFor();
      await page.unroute('**/chat');assert.ok(used);console.log('PASS unauthenticated deep link and stale HTML',width);
    }
    const api=await context.request.get(base+'/api/v1/ticket/list',{maxRedirects:0});assert.equal(api.status(),401);assert.match(api.headers()['content-type'],/json/);
    assert.deepEqual(errors,[]);console.log('PASS public asset MIME, missing asset 404, private HTML no-store, portal logout feedback and API auth; zero model calls');
  } finally {
    await context.request.post(base+'/auth/logout',{headers:{Origin:base,'X-Portfolio-Request':'1'}}).catch(()=>{});
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1});
