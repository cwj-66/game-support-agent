const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
(async()=>{
 const base='https://chenwj.click',records=[],single=process.env.DIALOGUE_SINGLE_REPLY==='1';
 const questions=['我现在的等级和累计充值是多少？','我现在的等级和累计充值是多少'];
 assert.ok(process.env.PORTFOLIO_TEST_PIN);
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
 const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
 try{
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/chat');await page.waitForURL(u=>u.pathname==='/login');
  await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);
  await page.locator('[type=submit]').click();await page.waitForURL('**/accounts');
  await page.locator('.account-card').filter({hasText:'UID 10001'}).getByRole('button').click();await page.waitForURL('**/chat');
  for(const question of single?questions.slice(0,1):questions){
   await page.locator('textarea[placeholder]').fill(question);
   const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/chat/stream'),{timeout:60000}),start=Date.now();
   await page.getByRole('button',{name:/发\s*送/}).click();const response=await pending;assert.equal(response.status(),200);
   const events=(await response.text()).split('\n').filter(l=>l.startsWith('data:')).map(l=>JSON.parse(l.slice(5)));
   const done=events.findLast(e=>e.type==='done');assert.ok(done);
   const record={question,seconds:(Date.now()-start)/1000,response:done.response,
    generation:done.metadata.reply_generation,trace:done.metadata.execution_trace,deltas:events.filter(e=>e.type==='delta').length};
   records.push(record);fs.writeFileSync(single?'deploy/vultr/customer-tone-live-results.json':'deploy/vultr/dialogue-polish-live-results.json',JSON.stringify(records,null,2));console.log(JSON.stringify(record));
   assert.equal(record.generation.mode,'grounded_llm');assert.ok(record.generation.model);
   assert.match(record.response,/45/);assert.match(record.response,/1,280/);
   assert.ok(!/工单|TK-|内部决策/.test(record.response));assert.ok(record.deltas>1);
   await page.getByRole('button',{name:/发\s*送/}).waitFor();
  }
  if(!single) assert.notEqual(records[0].response,records[1].response,'Repeated confirmation still copies the whole prior response');
  for(const width of [390,1366]){await page.setViewportSize({width,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  assert.deepEqual(errors,[]);console.log(`PASS ${records.length} real model replies, unchanged facts, phone/desktop layout`);
 }finally{await context.request.post(base+'/auth/logout',{headers:{Origin:base,'X-Portfolio-Request':'1'}}).catch(()=>{});await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
