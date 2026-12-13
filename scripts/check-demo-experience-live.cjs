const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict'), fs=require('node:fs');
(async()=>{
  assert.ok(process.env.PORTFOLIO_TEST_PIN,'Missing test PIN environment variable');
  const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  try {
    const page=await context.newPage(), errors=[]; page.on('pageerror',error=>errors.push(error.message));
    await page.goto('https://chenwj.click/chat');await page.waitForURL(url=>url.pathname==='/login');
    await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);
    await page.locator('[type=submit]').click();await page.waitForURL('**/accounts');
    await page.locator('.account-card').filter({hasText:'UID 10002'}).getByRole('button').click();await page.waitForURL('**/chat');
    await page.locator('textarea[placeholder]').fill('我的账号为什么被封？');
    const pending=page.waitForResponse(response=>response.url().endsWith('/api/v1/chat/stream'),{timeout:90000}),start=Date.now();
    await page.getByRole('button',{name:/发\s*送/}).click();
    const response=await pending;assert.equal(response.status(),200);
    const events=(await response.text()).split('\n').filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5)));
    const done=events.findLast(event=>event.type==='done');assert.ok(done);
    const record={seconds:(Date.now()-start)/1000,response:done.response,trace:done.metadata.execution_trace};
    fs.writeFileSync('deploy/vultr/demo-experience-live-results.json',JSON.stringify(record,null,2));
    assert.ok(['使用外挂','TK-20261001-2001','已升级','P0'].every(text=>done.response.includes(text)),done.response);
    assert.match(done.response,/补充.*材料/);assert.ok(!/游戏内客服|点.{0,5}按钮/.test(done.response));
    assert.ok(record.trace.tools.some(tool=>tool.name==='check_ticket'&&tool.status==='completed'));
    console.log('Single real ban check:',JSON.stringify(record,null,2));
    for(const width of [390,1366]){
      await page.setViewportSize({width,height:900});await page.goto('https://chenwj.click/admin/tickets');
      await page.getByText('演示工单数据',{exact:true}).waitFor();await page.locator('.ant-table-row').first().waitFor();
      assert.ok(!(await page.locator('body').innerText()).includes('support_tickets'));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      console.log('PASS live admin tickets',width);
    }
    await page.goto('https://chenwj.click/');await page.locator('[data-logout]').first().click();await page.waitForURL(url=>url.pathname==='/login');
    assert.equal(await page.evaluate(()=>sessionStorage.getItem('gsa_player_token')),null);
    assert.equal(await page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key.startsWith('demo-chat:')).length),0);
    await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);await page.locator('[type=submit]').click();await page.waitForURL(url=>url.pathname==='/');
    await page.goto('https://chenwj.click/chat');await page.waitForURL('**/accounts');
    assert.deepEqual(errors,[]);console.log('PASS live logout and fresh account selection; no second model request');
  } finally {
    await context.request.post('https://chenwj.click/auth/logout',{headers:{Origin:'https://chenwj.click','X-Portfolio-Request':'1'}}).catch(()=>{});
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1});
