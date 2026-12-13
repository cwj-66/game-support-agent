const { chromium } = require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  try {
    for (const viewport of [{width:390,height:844},{width:768,height:1024},{width:1024,height:768},{width:1366,height:900}]) {
      const page = await browser.newPage({ viewport });
      const errors=[];
      page.on('pageerror', e=>errors.push(e.message));
      await page.addInitScript(() => {
        const player={uid:'10003',nickname:'星辰法师',status:'recharge_abnormal'};
        sessionStorage.setItem('gsa_player_token','test-token');
        sessionStorage.setItem('gsa_player_profile',JSON.stringify(player));
        sessionStorage.setItem('demo-chat:10003',JSON.stringify({sessionId:'10003_browser-check',
          messages:Array.from({length:20},(_,i)=>({id:i,role:i%2?'agent':'user',content:'这是一条较长的充值问题跟进记录。'.repeat(4)})),
          ticketOffer:{issue_type:'payment',summary:'充值未到账'},trace:{stages:[{name:'finish',label:'完成回复'}],tools:[],source_count:0}}));
      });
      const ticket={ticket_id:'TK-20260520-3001',title:'充值异常核实',description:'5000元充值显示异常',status:'processing',priority:'P0',followup_count:1,created_at:'2026-05-20T15:00:00'};
      await page.route('**/api/v1/**', async route => {
        const p=new URL(route.request().url()).pathname;
        let data={};
        if(p.endsWith('/access/status')) data={authenticated:true,portal_managed:false};
        else if(p.endsWith('/demo/players')) data=[{uid:'10003',nickname:'星辰法师',status:'recharge_abnormal'}];
        else if(p.endsWith('/access/quota')) data={remaining:45,limit:50,used:5};
        else if(p.endsWith('/ticket/list')) data={tickets:[ticket],total:1,page:1,page_size:10};
        else if(p.endsWith('/ticket-confirm')) data={status:'existing',ticket_id:ticket.ticket_id,message:'您已有工单，已为您加急，并记录本次催办。'};
        else if(p.includes('/ticket/')) data=ticket;
        await route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
      });
      await page.goto('http://127.0.0.1:18188/chat');
      await page.locator('.offer-actions').waitFor();
      const buttons=await page.locator('.offer-actions button').evaluateAll(nodes=>nodes.map(n=>({width:n.getBoundingClientRect().width,height:n.getBoundingClientRect().height})));
      assert.ok(buttons.every(b=>b.width>=112&&b.height>=48),JSON.stringify(buttons));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(viewport.width<=1200){
        assert.equal(await page.locator('.message-list').evaluate(el=>getComputedStyle(el).overflowY),'visible');
        await page.locator('.message-list').scrollIntoViewIfNeeded();
        const before=await page.evaluate(()=>scrollY);
        await page.mouse.move(viewport.width/2,viewport.height/2);
        await page.mouse.wheel(0,600);
        await page.waitForTimeout(250);
        assert.ok(await page.evaluate(()=>scrollY)>before, 'swiping over chat should scroll the page');
        await page.locator('.chat-section-links a[href="#chat-execution"]').click();
        assert.ok(await page.locator('#chat-execution').evaluate(el=>el.getBoundingClientRect().top<innerHeight));
      } else {
        assert.ok(await page.locator('.example-panel').isVisible());
      }
      await page.locator('.offer-actions button').first().click();
      await page.getByText('您已有工单，已为您加急，并记录本次催办。',{exact:true}).waitFor();
      await page.getByRole('link',{name:'我的工单'}).click();
      await page.getByText('充值异常核实',{exact:true}).waitFor();
      assert.ok(await page.getByText('已催办 1 次',{exact:true}).isVisible());
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.deepEqual(errors,[]);
      await page.screenshot({path:`C:/Users/陈卫健/.codex/visualizations/2026/10/05/01a109f9-0061-7521-9d19-a4f33f79caed/tickets-${viewport.width}.png`});
      console.log('PASS',viewport.width,viewport.height,'touch targets, document scroll, trace access, ticket list');
      await page.close();
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
