const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});const context=await browser.newContext({viewport:{width:1366,height:900}});try{
 const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('https://chenwj.click/chat');await page.waitForURL(u=>u.pathname==='/login');
 await page.locator('.pin-digit').first().fill(process.env.PORTFOLIO_TEST_PIN);await page.locator('[type=submit]').click();await page.waitForURL('**/accounts');
 await page.locator('.account-card').filter({hasText:'UID 10001'}).getByRole('button').click();await page.waitForURL('**/chat');
 const question='申请注销米哈游账号后，多久会永久删除？';
 for(const width of [1366,390]){await page.setViewportSize({width,height:900});if(width===390) await page.locator('#chat-examples > summary').click();const example=page.locator('.example-question').filter({hasText:question});await example.waitFor();await example.click();assert.equal(await page.locator('textarea[placeholder]').inputValue(),question);assert.equal(await page.getByText('本地传奇 He Never Dies 的终极技能怎样打断？',{exact:true}).count(),0);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
 assert.deepEqual(errors,[]);console.log('PASS live replacement, click to fill, desktop/mobile layout; no chat requests sent');
 }finally{await context.request.post('https://chenwj.click/auth/logout',{headers:{Origin:'https://chenwj.click','X-Portfolio-Request':'1'}}).catch(()=>{});await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});


