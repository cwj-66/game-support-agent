const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce'});
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('https://chenwj.click/login');
  await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);
  assert.equal(await page.locator('form').evaluate(el=>el.checkValidity()),true);
  const loginResponse=page.waitForResponse(r=>r.url().endsWith('/auth/login'));
  await page.getByRole('button',{name:'进入作品集'}).click();
  assert.equal((await loginResponse).status(),200,'Stop after one login attempt if password is rejected');
  await page.waitForURL('https://chenwj.click/');
  assert.equal((await context.request.get('https://chenwj.click/auth/check')).status(),204);
  execFileSync('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile=C:/Users/陈卫健/.ssh/game-support-demo_known_hosts','-i','C:/Users/陈卫健/.ssh/game-support-demo_ed25519','root@45.77.24.56','systemctl restart chenwj-portfolio'],{timeout:20000});
  assert.equal((await context.request.get('https://chenwj.click/auth/check')).status(),204,'Login must survive actual server restart');
  console.log('PASS live login: whole password input and session survives service restart');
  for(const width of [390,768,1366]){
   await page.setViewportSize({width,height:844});
   await page.goto('https://chenwj.click/experience/internship/');
   await page.keyboard.press('ArrowRight');await page.waitForURL('**/#page-2');
   await page.keyboard.press('ArrowLeft');await page.waitForURL('**/#page-1');
   await page.locator('[data-next]').click();await page.waitForURL('**/#page-2');
   await page.goto('https://chenwj.click/accounts');
   await page.locator('.account-card').first().getByRole('button').click();
   await page.waitForURL('**/chat');await page.locator('.chat-card').waitFor();
   await page.getByRole('link',{name:'我的工单'}).click();
   await page.waitForURL('**/tickets');await page.waitForTimeout(800);
   const text=await page.locator('body').innerText();assert.ok(!/No data|\/ page/.test(text));
   await page.getByRole('link',{name:'客服工作台'}).click();await page.waitForURL('**/admin');
   await page.getByRole('heading',{name:'待接待会话',exact:true}).waitFor();
   assert.equal(context.pages().length,1);
   await page.locator('.admin-topbar button').first().click();await page.waitForURL('**/accounts');
   assert.equal((await context.request.get('https://chenwj.click/auth/check')).status(),204);
   console.log('PASS live',width,'internship keyboard/buttons, player entry, Chinese tickets, workbench and return');
  }
  assert.deepEqual(errors,[]);
  await context.request.post('https://chenwj.click/auth/logout',{headers:{Origin:'https://chenwj.click','X-Portfolio-Request':'1'}});
  assert.equal((await context.request.get('https://chenwj.click/auth/check')).status(),401);
  console.log('PASS logout invalidates session');await context.close();
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
