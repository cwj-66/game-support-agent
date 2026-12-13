const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
 try{for(const width of [390,1366]){
  const page=await browser.newPage({viewport:{width,height:900}}),errors=[];let statusCalls=0,loginCalls=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/v1/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/access/status')){
    statusCalls++;if(statusCalls===1)await new Promise(resolve=>setTimeout(resolve,3600));
    return route.fulfill({contentType:'application/json',body:JSON.stringify({authenticated:true,portal_managed:true})}).catch(()=>{});
   }
   if(path.endsWith('/demo/players'))return route.fulfill({contentType:'application/json',body:JSON.stringify([{uid:'10003',nickname:'玩家3',status:'recharge_abnormal',level:52,vip_level:3,recharge_total:5000}])});
   if(path.endsWith('/demo/login')){loginCalls++;await new Promise(resolve=>setTimeout(resolve,9000));return route.fulfill({contentType:'application/json',body:'{}'}).catch(()=>{});}
   return route.fulfill({contentType:'application/json',body:'{}'});
  });
  const started=Date.now();await page.goto('http://127.0.0.1:18189/chat',{waitUntil:'domcontentloaded'});await page.locator('.account-card').waitFor();
  assert.equal(statusCalls,2);assert.ok(Date.now()-started<5000,'Recover a stalled initial GET within 5s');
  await page.locator('.account-card button').click();await page.getByRole('button',{name:/正在连接，请稍候/}).waitFor();
  await page.getByText('连接超时，请重新选择账号重试。',{exact:true}).waitFor();
  assert.equal(loginCalls,1,'Never automatically retry the login POST');
  assert.ok(await page.locator('.account-card button').isEnabled());assert.deepEqual(errors,[]);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.close();console.log('PASS',width,'stalled access GET recovers automatically; login POST feedback/timeout/manual retry; zero model calls');
 }}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
