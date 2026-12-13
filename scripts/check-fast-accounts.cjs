const {chromium}=require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  try {
    for(const width of [390,1366]){
      const page=await browser.newPage({viewport:{width,height:900}}),errors=[],requests=[];
      const players=Array.from({length:5},(_,index)=>({uid:String(10001+index),nickname:`玩家${index+1}`,status:index===1?'banned':'normal',ban_reason:index===1?'使用外挂程序':null,level:55,server_id:'测试服',recharge_total:0}));
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/api/v1/**',async route=>{
        const path=new URL(route.request().url()).pathname;requests.push({path,ms:Date.now()});let data={};
        if(path.endsWith('/access/status')){await new Promise(resolve=>setTimeout(resolve,800));data={authenticated:true,portal_managed:true};}
        else if(path.endsWith('/demo/players')){await new Promise(resolve=>setTimeout(resolve,200));data=players;}
        else if(path.endsWith('/demo/login')){await new Promise(resolve=>setTimeout(resolve,250));data={token:'test-token',player:players[1]};}
        else if(path.endsWith('/access/quota'))data={remaining:40};
        await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
      });
      await page.goto('http://127.0.0.1:18189/chat');await page.locator('.account-card').first().waitFor();
      assert.equal(await page.locator('.account-card').count(),5);
      const access=requests.find(request=>request.path.endsWith('/access/status')),profiles=requests.filter(request=>request.path.endsWith('/demo/players'));
      assert.equal(profiles.length,1);assert.ok(Math.abs(profiles[0].ms-access.ms)<100,'Account data and access verification should start concurrently');
      await page.getByRole('button',{name:'已封禁',exact:true}).click();assert.equal(await page.locator('.account-card').count(),1);
      await page.screenshot({path:`C:/Users/陈卫健/.codex/visualizations/2026/10/05/01a10b1e-8890-73d0-a94b-00df7ffd0a74/fast-accounts-${width}.png`,fullPage:true});
      await page.locator('.account-card button').click();await page.getByText('正在进入…',{exact:true}).waitFor();await page.waitForURL('**/chat');await page.locator('textarea[placeholder]').waitFor();
      await page.getByRole('button',{name:'查看账号'}).click();await page.locator('.ant-drawer').waitFor();await page.locator('.ant-drawer-close').click();
      await page.locator('.logout-button').click();await page.locator('.player-notice').getByText('正在退出…',{exact:true}).waitFor();await page.waitForURL('**/accounts');
      assert.equal(await page.locator('.account-card').count(),5);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
      await page.close();console.log('PASS',width,'parallel initial reads, single players request, filtering, account selection, lazy chat/profile, Chinese UI and logout');
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
