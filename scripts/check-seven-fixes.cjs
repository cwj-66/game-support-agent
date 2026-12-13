const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
 try{
  for(const width of [390,768,1366]){
   const context=await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce'});
   const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('https://portfolio.test/**',async route=>{
    const p=new URL(route.request().url()).pathname;
    const name=p==='/login'?'login.html':p==='/experience/internship/'?'loading.html':path.basename(p);
    const file=path.join(root,'deploy/portfolio',name);
    await route.fulfill({contentType:name.endsWith('.js')?'application/javascript':name.endsWith('.html')?'text/html':'text/css',body:fs.existsSync(file)?fs.readFileSync(file):''});
   });
   await page.goto('https://portfolio.test/login');
   await page.locator('.pin-digit').first().fill('5385');
   assert.deepEqual(await page.locator('.pin-digit').evaluateAll(nodes=>nodes.map(n=>n.value)),['5','3','8','5']);
   await page.locator('.pin-digit').nth(2).evaluate(el=>{
    const clipboardData=new DataTransfer();clipboardData.setData('text/plain','5385');el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
   });
   assert.deepEqual(await page.locator('.pin-digit').evaluateAll(nodes=>nodes.map(n=>n.value)),['5','3','8','5']);
   assert.equal(await page.locator('form').evaluate(el=>el.checkValidity()),true);
   await page.goto('https://portfolio.test/experience/internship/');
   await page.keyboard.press('ArrowRight');await page.waitForURL('**/#page-2');
   await page.keyboard.press('ArrowLeft');await page.waitForURL('**/#page-1');
   await page.locator('[data-next]').click();await page.waitForURL('**/#page-2');
   if(width<1000){await page.locator('.slide-stage').evaluate(el=>{
    const start=new Event('touchstart',{bubbles:true});start.touches=[{clientX:220,clientY:200}];el.dispatchEvent(start);
    const end=new Event('touchend',{bubbles:true});end.changedTouches=[{clientX:80,clientY:200}];el.dispatchEvent(end);
   });await page.waitForURL('**/#page-3');}
   assert.deepEqual(errors,[]);await context.close();
   console.log('PASS portfolio',width,'whole password input/paste, unfocused arrows, buttons, touch');
  }
  for(const width of [390,768,1366]){
   const context=await browser.newContext({viewport:{width,height:844}});const page=await context.newPage();
   const errors=[];page.on('pageerror',e=>errors.push(e.message));let statusChecks=0,documents=0;
   const player={uid:'10003',nickname:'星辰法师',status:'recharge_abnormal'};
   await page.addInitScript(player=>{
    sessionStorage.setItem('gsa_player_token','test-token');sessionStorage.setItem('gsa_player_profile',JSON.stringify(player));
    sessionStorage.setItem('demo-chat:10003',JSON.stringify({sessionId:'10003_check',messages:[{id:1,role:'user',content:'查询充值问题'}]}));
   },player);
   await page.route('**/api/v1/**',async route=>{
    const p=new URL(route.request().url()).pathname;let data={items:[]};
    if(p.endsWith('/access/status')){statusChecks++;await new Promise(r=>setTimeout(r,3300));data={authenticated:true,portal_managed:true};}
    else if(p.endsWith('/demo/players'))data=[player];
    else if(p.endsWith('/access/quota'))data={remaining:45,limit:50,used:5};
    else if(p.endsWith('/ticket/list')){await new Promise(r=>setTimeout(r,2000));data={tickets:[{ticket_id:'TK-TEST',title:'充值问题',status:'processing',priority:'P0',created_at:'2026-10-05T10:00:00'}],total:50,page:1,page_size:10};}
    await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
   });
   page.on('request',r=>{if(r.isNavigationRequest()&&r.frame()===page.mainFrame())documents++;});
   await page.goto('http://127.0.0.1:18189/chat');
   await page.getByRole('heading',{name:'正在连接演示'}).waitFor();
   await page.getByText(/已等待 [1-9]/).waitFor();
   await page.locator('.message-item.user').waitFor();
   assert.equal(await page.locator('.message-item.user .message-sender').innerText(),'我');
   assert.equal(await page.locator('.message-item.user .message-avatar').innerText(),'');
   await page.getByRole('link',{name:'我的工单'}).click();
   await page.waitForTimeout(300);let text=await page.locator('body').innerText();assert.ok(!/No data|\/ page/.test(text));
   await page.getByText('充值问题',{exact:true}).waitFor();text=await page.locator('body').innerText();assert.ok(!/No data|\/ page/.test(text));
   if(width>=768)assert.ok((await page.locator('.ant-pagination-options').innerText()).includes('条/页'));
   await page.getByRole('link',{name:'客服工作台'}).click();await page.waitForURL('**/admin');
   await page.getByRole('heading',{name:'待接待会话',exact:true}).waitFor();
   assert.equal(context.pages().length,1);assert.equal(statusChecks,1);assert.equal(documents,1);
   await page.locator('.admin-topbar button').first().click();await page.waitForURL('**/accounts');
   assert.deepEqual(errors,[]);await context.close();console.log('PASS demo',width,'connection progress, single sender, Chinese tickets, workbench navigation');
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
