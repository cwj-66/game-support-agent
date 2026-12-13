const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});try{
for(const width of [390]){
 const context=await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce'}),page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 let failed=false;
 await page.route('https://portfolio.test/**',async route=>{
  const p=new URL(route.request().url()).pathname;
  if(p==='/auth/login'){failed=true;return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:'密码不正确'})});}
  const name=p==='/login'?'login.html':p==='/'?'index.html':path.basename(p);const file=path.join(root,'deploy/portfolio',name);
  await route.fulfill({contentType:name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':'text/html',body:fs.existsSync(file)?fs.readFileSync(file):''});
 });
 await page.goto('https://portfolio.test/login?next=%2Fchat');await page.locator('.pin-digit').first().fill('1234');await page.locator('[type=submit]').click();await page.getByText('密码不正确',{exact:true}).waitFor();
 assert.ok(failed);assert.deepEqual(await page.locator('.pin-digit').evaluateAll(nodes=>nodes.map(n=>n.value)),['','','','']);
 await page.goto('https://portfolio.test/');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 if(width<=768){assert.equal(await page.locator('[data-next]').evaluate(el=>getComputedStyle(el).position),'static');const stage=await page.locator('.home-screen-stage').boundingBox(),arrow=await page.locator('[data-next]').boundingBox();assert.ok(arrow.y>=stage.y+stage.height-1);}
 await page.addInitScript(()=>{sessionStorage.setItem('gsa_player_token','test');sessionStorage.setItem('gsa_player_profile',JSON.stringify({uid:'10002',nickname:'玩家2',status:'banned'}));});
 await page.route('**/api/v1/**',async route=>{const p=new URL(route.request().url()).pathname;let data={};
 if(p.endsWith('/access/status'))data={authenticated:true,portal_managed:true};else if(p.endsWith('/demo/players'))data=[{uid:'10002',nickname:'玩家2',status:'banned'}];
 else if(p.endsWith('/access/quota'))data={remaining:40};
 else if(p.endsWith('/chat/stream')){const done={type:'done',response:'完成任务后从珍贵宝箱获得。',sources:[{source:'wiki.txt',text:'Complete the quest. Open the Precious Chest.'}],metadata:{execution_time_ms:1000,execution_trace:{stages:[],tools:[],source_count:1},knowledge_evidence:{status:'verified',quote:'Open the Precious Chest.'}}};return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify(done)+'\n\n'});}
 await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});});
 await page.goto('http://127.0.0.1:18189/chat');await page.locator('textarea[placeholder]').fill('海报怎么获得');await page.getByRole('button',{name:/发\s*送/}).click();await page.getByText('完成任务后从珍贵宝箱获得。',{exact:true}).waitFor();
 await page.getByText('片段 1 · wiki.txt',{exact:true}).click();assert.ok(await page.getByText('Complete the quest. Open the Precious Chest.',{exact:true}).isVisible());
 if(width<=1200)await page.locator('.chat-examples-fold > summary').click();
 const group=page.locator('.example-group').filter({has:page.getByRole('heading',{name:'工单与人工接待',exact:true})});assert.ok(await group.locator('.example-question').count()>0);assert.ok(await page.locator('.example-boundary-note').isVisible());
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);await context.close();console.log('PASS',width,'wrong-password reset, arrows outside content, streamed evidence expansion, player2 handoff examples');
}
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1});


