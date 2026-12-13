const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const live=process.argv.includes('--live'),base=live?'https://chenwj.click':'https://portfolio.test';
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  try {
    for(const width of [390,1366]) {
      const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'reduce'});
      const page=await context.newPage(),errors=[],requests=[];
      page.on('pageerror',e=>errors.push(e.message));
      // No unrelated scripts may finish: the login must work while app.js is stalled.
      await page.route('**/portfolio-assets/*.js*',route=>route.abort());
      if(!live) {
        const html=fs.readFileSync('deploy/portfolio/login.html','utf8');
        const hash=text=>"'sha256-"+crypto.createHash('sha256').update(text.replace(/\r\n?/g,'\n')).digest('base64')+"'";
        const styles=[...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(match=>hash(match[1]));
        const scripts=[...html.matchAll(/<script\b[^>]*data-pin-bootstrap="20261006"[^>]*>([\s\S]*?)<\/script>/gi)].map(match=>hash(match[1]));
        const policy=`default-src 'none'; style-src 'self' ${styles.join(' ')}; script-src 'self' ${scripts.join(' ')}; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
        await page.route(base+'/login**',route=>route.fulfill({contentType:'text/html',headers:{'Content-Security-Policy':policy},body:html}));
        await page.route('**/*.css*',route=>route.fulfill({contentType:'text/css',body:fs.readFileSync('deploy/portfolio/login-four.css','utf8')}));
      }
      // Never submit credentials to the real server; the mocked response checks the form payload.
      await page.route(base+'/auth/login',async route=>{
        requests.push(route.request().postDataJSON());
        await new Promise(resolve=>setTimeout(resolve,250));
        await route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:'密码不正确，请重新输入。'})});
      });
      const response=await page.goto(base+'/login?next=%2Fchat',{waitUntil:'commit'});
      assert.match(response.headers()['content-security-policy'],/script-src 'self' 'sha256-/);
      assert.ok(!response.headers()['content-security-policy'].includes('unsafe-inline'));
      const first=page.locator('.pin-digit').first(),button=page.locator('[type=submit]');
      await first.waitFor();
      // A real paste requires focus; Playwright respects the preparation lock.
      await first.click();
      await first.evaluate(input=>{
        input.focus();
        const transfer=new DataTransfer();transfer.setData('text','1234');
        input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
      });
      assert.deepEqual(await page.locator('.pin-digit').evaluateAll(nodes=>nodes.map(n=>n.value)),['1','2','3','4']);
      await button.click();await button.getByText('正在验证…',{exact:true}).waitFor();
      await page.getByText('密码不正确，请重新输入。',{exact:true}).waitFor();
      assert.deepEqual(requests,[{password:'1234'}]);
      assert.deepEqual(await page.locator('.pin-digit').evaluateAll(nodes=>nodes.map(n=>n.value)),['','','','']);
      await button.click();await page.getByText('请填写完整的四位访问密码。',{exact:true}).waitFor();
      assert.equal(requests.length,1);
      // Mobile autofill may use input rather than paste, including full-width digits.
      await first.fill('１２３４');
      assert.deepEqual(await page.locator('.pin-digit').evaluateAll(nodes=>nodes.map(n=>n.value)),['1','2','3','4']);
      assert.deepEqual(errors,[]);
      console.log('PASS',live?'live':'local',width,'immediate paste with external scripts blocked, autofill, submit feedback, incomplete PIN and error reset; zero real login/model calls');
      await context.close();
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
