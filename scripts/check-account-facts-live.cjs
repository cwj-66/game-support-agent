const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
(async()=>{
 assert.ok(process.env.PORTFOLIO_TEST_PIN);const base='https://chenwj.click';
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
 const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'}),records=[];
 try{
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/chat');await page.waitForURL(url=>url.pathname==='/login');
  await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);await page.locator('[type=submit]').click();await page.waitForURL('**/accounts');
  const players=await(await context.request.get(base+'/api/v1/demo/players')).json(),player=players.find(p=>p.uid==='10003');
  assert.equal(player.level,52);assert.equal(player.vip_level,3);assert.equal(player.recharge_total,5000);
  await page.locator('.account-card').filter({hasText:'UID 10003'}).getByRole('button').click();await page.waitForURL('**/chat');
  for(const question of ['我的等级和VIP是多少？','充值了648怎么没到账','我的等级是多少？']){
   await page.locator('textarea[placeholder]').fill(question);
   const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/chat/stream'),{timeout:30000}),started=Date.now();
   await page.getByRole('button',{name:/发\s*送/}).click();const response=await pending;assert.equal(response.status(),200);
   const events=(await response.text()).split('\n').filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5)));
   const done=events.findLast(e=>e.type==='done');assert.ok(done);
   const record={question,seconds:(Date.now()-started)/1000,response:done.response,trace:done.metadata?.execution_trace};records.push(record);
   fs.writeFileSync('deploy/vultr/account-facts-live-results.json',JSON.stringify(records,null,2));
   assert.ok(record.trace.tools.some(t=>t.name==='lookup_account'&&t.status==='completed'));
   assert.ok(record.trace.tools.some(t=>t.name==='check_ticket'&&t.status==='completed'));
   assert.ok(done.response.includes('TK-20261003-3001')&&done.response.includes('处理中'));
   assert.ok(!/recharge_abnormal|5000\.0|没有工单/.test(done.response));
   if(question.includes('648'))assert.ok(done.response.includes('648 元是您提供的信息')&&done.response.includes('¥5,000'));
   else{assert.ok(done.response.includes('52 级'));assert.ok(!done.response.includes('648'));if(question.includes('VIP'))assert.ok(done.response.includes('VIP3'));}
   await page.getByRole('button',{name:/发\s*送/}).waitFor();
  }
  await page.getByRole('link',{name:'我的工单'}).click();await page.waitForURL('**/tickets');await page.getByText('TK-20261003-3001',{exact:true}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.setViewportSize({width:1366,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
  console.log(JSON.stringify(records,null,2));console.log('PASS player3 profile/amount provenance/existing ticket, three multi-turn requests, desktop/mobile layout; these fact queries use no LLM');
 }finally{await context.request.post(base+'/auth/logout',{headers:{Origin:base,'X-Portfolio-Request':'1'}}).catch(()=>{});await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
