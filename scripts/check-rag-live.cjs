const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});try{
 const context=await browser.newContext({viewport:{width:1366,height:900},reducedMotion:'reduce'}),page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('https://chenwj.click/chat');await page.waitForURL(url=>url.pathname==='/login');assert.equal(new URL(page.url()).searchParams.get('next'),'/chat');
 await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);await page.locator('[type=submit]').click();await page.waitForURL('**/accounts');
 await page.locator('.account-card').filter({hasText:'UID 10002'}).getByRole('button').click();await page.waitForURL('**/chat');
 await page.locator('.example-boundary-note').waitFor();
 const records=[];
 async function ask(question){
  await page.locator('textarea[placeholder]').fill(question);
  const pending=page.waitForResponse(r=>r.url().endsWith('/api/v1/chat/stream'),{timeout:120000});const start=Date.now();
  await page.getByRole('button',{name:/发\s*送/}).click();const response=await pending;assert.equal(response.status(),200);
  const body=await response.text();const events=body.split('\n').filter(s=>s.startsWith('data:')).map(s=>JSON.parse(s.slice(5)));const result=events.findLast(e=>e.type==='done');
  assert.ok(result,'Expected complete SSE reply');records.push({question,seconds:(Date.now()-start)/1000,response:result.response,trace:result.metadata?.execution_trace,evidence:result.metadata?.knowledge_evidence});fs.writeFileSync('deploy/vultr/rag-evidence-live-results.json',JSON.stringify(records,null,2));console.log('Completed paid check:',question);
  await page.getByRole('button',{name:/发\s*送/}).waitFor();return result;
 }
 const knowledge=await ask('「黑珍珠」宣传海报怎么获得？');assert.match(knowledge.response,/珍贵宝箱/);assert.match(knowledge.response,/黑珍珠.*克拉肯/);assert.equal(knowledge.metadata.knowledge_evidence.status,'verified');assert.ok(knowledge.sources.length>0);
 await page.getByText('查看采用的原文依据',{exact:true}).click();assert.ok(await page.locator('.trace-evidence blockquote').isVisible());
 await page.locator('.trace-evidence details').nth(1).locator('summary').click();assert.ok(await page.locator('.source-text').first().isVisible());
 await page.getByRole('button',{name:'结束对话'}).click();await page.getByRole('button',{name:'开始新对话'}).click();await page.waitForFunction(()=>document.querySelectorAll('.message-item.user').length===0);
 await page.setViewportSize({width:390,height:844});
 const account=await ask('我的账号为什么被封？');assert.match(account.response,/使用外挂/);assert.ok(!account.response.includes('当前知识库没有找到足够依据'));
 await page.getByRole('link',{name:'我的工单'}).click();await page.waitForURL('**/tickets');await page.getByText('TK-20261001-2001',{exact:true}).waitFor();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 for(const width of [320,390]){await page.setViewportSize({width,height:844});await page.goto('https://chenwj.click/');assert.equal(await page.locator('[data-next]').evaluate(el=>getComputedStyle(el).position),'static');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
 assert.deepEqual(errors,[]);
 fs.writeFileSync('deploy/vultr/rag-evidence-live-results.json',JSON.stringify(records,null,2));
 console.log(JSON.stringify(records,null,2));console.log('PASS login return, real RAG citations, fresh-session ban response, corrected ticket ID, narrow homepage');
 await context.request.post('https://chenwj.click/auth/logout',{headers:{Origin:'https://chenwj.click','X-Portfolio-Request':'1'}});await context.close();
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1});


