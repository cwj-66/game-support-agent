const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
(async()=>{
 assert.ok(process.env.PORTFOLIO_TEST_PIN);
 const base='https://chenwj.click',records=[];
 const output=process.env.EVIDENCE_ONLY_BAN?'deploy/vultr/evidence-pipeline-ban-results.json':'deploy/vultr/evidence-pipeline-live-results.json';
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
 const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
 try{
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400)console.log('HTTP failure',new URL(r.url()).pathname,r.status());});
  page.on('requestfailed',r=>console.log('Network failure',new URL(r.url()).pathname,r.failure()?.errorText));
  await page.goto(base+'/chat');await page.waitForURL(url=>url.pathname==='/login');
  await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);
  await page.locator('[type=submit]').click();
  try { await page.waitForURL('**/accounts'); }
  catch(error) { console.log('Entry diagnostics:',await page.locator('body').innerText(),errors);throw error; }
  async function select(uid){
   await page.locator('.account-card').filter({hasText:'UID '+uid}).getByRole('button').click();
   try{await page.waitForURL('**/chat');}catch(error){console.log('Selection diagnostics:',await page.locator('body').innerText(),errors);throw error;}
  }
  async function ask(question){
   await page.locator('textarea[placeholder]').fill(question);
   const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/chat/stream'),{timeout:60000}),started=Date.now();
   await page.getByRole('button',{name:/发\s*送/}).click();const response=await pending;assert.equal(response.status(),200);
   const events=(await response.text()).split('\n').filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5)));
   const done=events.findLast(e=>e.type==='done');assert.ok(done,JSON.stringify(events));
   const record={question,seconds:(Date.now()-started)/1000,response:done.response,deltas:events.filter(e=>e.type==='delta').length,trace:done.metadata?.execution_trace};
   records.push(record);fs.writeFileSync(output,JSON.stringify(records,null,2));
   console.log(JSON.stringify(record));
   assert.ok(record.trace.stages.some(s=>s.name==='generate'&&s.duration_ms>0));
   assert.ok(record.deltas>1,'Expected actual streamed model generation');
   assert.ok(!/recharge_abnormal|escalated|5000\.0/.test(record.response));
   await page.getByRole('button',{name:/发\s*送/}).waitFor();
   return record;
  }
  let r;
  if(!process.env.EVIDENCE_ONLY_BAN){
  await select('10003');
  if(!process.env.EVIDENCE_SKIP_PROFILE){
   r=await ask('现在的人物等级和VIP分别是多少？');
   assert.match(r.response,/52/);assert.match(r.response,/VIP[^。\n]*3/);assert.ok(!/TK-|工单/.test(r.response));
  }
  r=await ask('我刚充了328元还没收到，能查一下吗？');
  assert.match(r.response,/328/);assert.match(r.response,/您.{0,12}(提到|提供|反馈|说|表示)|根据您的描述/);
  assert.match(r.response,/TK-20261003-3001/);assert.match(r.response,/处理中/);
  assert.match(r.response,/无法|不能|未能|尚未|尚不能|暂未|未核实/);
  assert.ok(!/通过游戏内|前往.{0,8}客服|联系.{0,8}客服/.test(r.response));
  assert.ok(r.trace.tools.some(t=>t.name==='check_ticket'&&t.status==='completed'));
  assert.ok(!r.response.includes('TK-DEMO-DONE-10003'));
  r=await ask('那通常要等多久才能到账？');
  assert.ok(r.trace.tools.some(t=>t.name==='query_knowledge'&&t.status==='completed'));
  assert.match(r.response,/TK-20261003-3001/);assert.match(r.response,/P0/);
  assert.ok(!/通过游戏内|前往.{0,8}客服|联系.{0,8}客服/.test(r.response));
  assert.ok(!/保证.*到账|一定.*到账/.test(r.response));
  r=await ask('先不说充值，我的人物现在几级？');
  assert.match(r.response,/52/);assert.ok(!/TK-|工单|328/.test(r.response));
  await page.locator('.logout-button').click();await page.waitForURL('**/accounts');
  }
  await select('10002');
  r=await ask('为什么我的账号被封了？');
  assert.match(r.response,/外挂/);assert.match(r.response,/TK-20261001-2001/);assert.match(r.response,/已升级/);
  for(const width of [390,1366]){await page.setViewportSize({width,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  assert.deepEqual(errors,[]);
  console.log('PASS '+records.length+' real model answers, streaming and mobile/desktop layout');
 }finally{await context.request.post(base+'/auth/logout',{headers:{Origin:base,'X-Portfolio-Request':'1'}}).catch(()=>{});await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
