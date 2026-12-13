const { chromium } = require('C:/Users/陈卫健/.codex/visualizations/2026/10/04/01a10574-58ba-7a81-a124-a5f0a88277f2/portfolio/node_modules/playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  try {
    const page = await browser.newPage({ viewport: { width: 1660, height: 988 }, userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/150.0 Mobile Safari/537.36 MicroMessenger/8.0.78' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    // Render the verified deployed HTML with the actual public stylesheet/scripts.
    await page.route('https://chenwj.click/', route => route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8') }));
    await page.route('https://chenwj.click/projects/game-support/', route => route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, 'game.html'), 'utf8') }));
    await page.goto('https://chenwj.click/');
    assert.equal(await page.locator('style[data-first-paint]').count(), 1);
    assert.equal(await page.locator('link[rel="stylesheet"]').count(), 0);
    assert.equal(await page.locator('html').evaluate(el => el.classList.contains('view-flips-supported')), false);
    await page.locator('[data-slide-to="1"]').click();
    await page.waitForFunction(() => document.querySelector('[data-carousel]')?.getAttribute('aria-busy') !== 'true');
    const articles = page.locator('.home-slide.game .editorial-grid article');
    assert.equal(await articles.count(), 6);
    assert.equal(await page.locator('.milestone-row').count(), 0);
    const boxes = await articles.evaluateAll(nodes => nodes.map(n => ({ x: n.getBoundingClientRect().x, y: n.getBoundingClientRect().y })));
    assert.equal(Math.round(boxes[0].y), Math.round(boxes[2].y));
    assert.equal(Math.round(boxes[3].y), Math.round(boxes[5].y));
    assert.ok(boxes[3].y > boxes[0].y);
    const output = 'C:/Users/陈卫健/.codex/visualizations/2026/10/05/01a109f9-0061-7521-9d19-a4f33f79caed';
    await page.locator('.home-slide.game .home-detail').screenshot({ path: path.join(output, 'home-six-current.png') });
    await page.goto('https://chenwj.click/projects/game-support/');
    assert.equal(await page.locator('#architecture').count(), 1);
    assert.equal(await page.locator('#reliability').count(), 1);
    assert.ok(!(await page.locator('body').innerText()).includes('演示暂未启动'));
    await page.screenshot({ path: path.join(output, 'game-current.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.goto('https://chenwj.click/');
    await page.locator('[data-slide-to="1"]').click();
    await page.waitForFunction(() => document.querySelector('[data-carousel]')?.getAttribute('aria-busy') !== 'true');
    assert.equal(await articles.count(), 6);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    await page.goto('https://chenwj.click/login');
    assert.equal(await page.locator('style[data-first-paint]').count(), 1);
    assert.ok(await page.locator('.login-card').isVisible());
    assert.ok(parseFloat(await page.locator('.login-card').evaluate(el => getComputedStyle(el).opacity)) > 0.9);
    const plain = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    await plain.route('https://chenwj.click/', route => route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8') }));
    await plain.goto('https://chenwj.click/');
    assert.ok(await plain.locator('.home-slide:not([hidden]) h1').isVisible());
    assert.ok(parseFloat(await plain.locator('.home-slide:not([hidden])').evaluate(el => getComputedStyle(el).opacity)) > 0.9);
    await plain.close();
    console.log('PASS: desktop 3x2, mobile layout, WeChat fallback, live login CSP, homepage visible without scripts.');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
