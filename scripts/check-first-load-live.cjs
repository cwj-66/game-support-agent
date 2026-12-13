const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
const base='https://chenwj.click';
(async()=>{
  assert.ok(process.env.PORTFOLIO_TEST_PIN,'Missing test PIN environment variable');
  const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const context=await browser.newContext({viewport:{width:390,height:844}}),results=[],errors=[];
  try {
    const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
      window.__display=[];let last='';
      const capture=()=>{const text=document.body?.innerText?.trim()||'';const stage=text.includes('选一个角色')?'accounts':text.includes('正在连接演示')?'access-loading':text.includes('正在打开演示')?'bootstrap':text?'other':'blank';if(stage!==last){window.__display.push({ms:Math.round(performance.now()),stage});last=stage;}};
      new MutationObserver(capture).observe(document,{childList:true,subtree:true,characterData:true});addEventListener('DOMContentLoaded',capture);
    });
    const cdp=await context.newCDPSession(page);await cdp.send('Network.enable');
    const slow={offline:false,latency:150,downloadThroughput:75*1024,uploadThroughput:256*1024};
    await cdp.send('Network.emulateNetworkConditions',slow);
    await page.goto(base+'/chat');await page.waitForURL(url=>url.pathname==='/login');
    await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);
    let start=Date.now();await page.locator('[type=submit]').click();await page.waitForURL('**/accounts',{timeout:30000});await page.locator('.account-card button').first().waitFor({timeout:30000});
    results.push({run:'login then chat then accounts, slow network with portfolio preload',ms:Date.now()-start});
    for(const width of [390,1366]){
      await page.setViewportSize({width,height:900});await cdp.send('Network.clearBrowserCache');
      start=Date.now();await page.goto(base+'/chat',{waitUntil:'domcontentloaded'});await page.waitForURL('**/accounts',{timeout:30000});await page.locator('.account-card button').first().waitFor({timeout:30000});
      const metrics=await page.evaluate(()=>({display:window.__display,resources:performance.getEntriesByType('resource').filter(entry=>/\/assets\/|\/api\//.test(entry.name)).map(entry=>({path:new URL(entry.name).pathname,startMs:Math.round(entry.startTime),durationMs:Math.round(entry.duration),encoded:entry.encodedBodySize,decoded:entry.decodedBodySize,transfer:entry.transferSize}))}));
      results.push({run:'true cold direct chat, 75 KiB/s and 150ms',width,ms:Date.now()-start,...metrics});
      assert.equal(await page.locator('.account-card').count(),5);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    const conversationStart=await page.evaluate(()=>performance.now());
    start=Date.now();await page.locator('.account-card').filter({hasText:'UID 10002'}).getByRole('button').click();await page.waitForURL('**/chat');await page.locator('textarea[placeholder]').waitFor({timeout:30000});
    results.push({run:'first open conversation UI on slow network, no message sent',ms:Date.now()-start,resources:await page.evaluate(since=>performance.getEntriesByType('resource').filter(entry=>entry.startTime>=since).map(entry=>({path:new URL(entry.name).pathname,durationMs:Math.round(entry.duration),encoded:entry.encodedBodySize,protocol:entry.nextHopProtocol})),conversationStart)});
    await page.locator('.logout-button').click();await page.waitForURL('**/accounts');
    await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});await cdp.send('Network.clearBrowserCache');
    start=Date.now();await page.goto(base+'/chat',{waitUntil:'domcontentloaded'});await page.waitForURL('**/accounts');await page.locator('.account-card button').first().waitFor();
    results.push({run:'normal network cold direct chat',ms:Date.now()-start,resources:await page.evaluate(()=>performance.getEntriesByType('resource').filter(entry=>/\/assets\/|\/api\//.test(entry.name)).map(entry=>({path:new URL(entry.name).pathname,durationMs:Math.round(entry.duration),encoded:entry.encodedBodySize,protocol:entry.nextHopProtocol})))});
    fs.writeFileSync('deploy/vultr/first-load-live-results.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));
    const html=await (await context.request.get(base+'/chat')).text();const js=[...html.matchAll(/(?:src|href)="(\/assets\/[^" ]+\.js)"/g)].map(match=>match[1]);
    const compressed=await context.request.get(base+js[0],{headers:{'Accept-Encoding':'gzip'}});assert.equal(compressed.headers()['content-encoding'],'gzip');assert.match(compressed.headers()['cache-control'],/immutable/);
    assert.deepEqual(errors,[]);
    assert.ok(results.every(result=>result.ms<5000),'A first-load measurement exceeded the 5 second target');
    console.log('PASS 5-second account-page target, true cold cache, desktop/mobile widths, gzip and immutable cache; zero model calls');
  } finally {
    await context.request.post(base+'/auth/logout',{headers:{Origin:base,'X-Portfolio-Request':'1'}}).catch(()=>{});await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1});
