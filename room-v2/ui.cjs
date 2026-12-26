const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const base = 'https://shuhei5296.github.io/band-room-entry-pilot/';
const source = name => require('node:fs').readFileSync(__dirname+'/../'+name,'utf8');
const key = 'abcd-1234-abcd-1234';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH});
 try {
  for(const width of [390,412,1280]){
   const ctx=await browser.newContext({viewport:{width,height:844},permissions:['clipboard-read','clipboard-write']});
   let calls=0, issued;
   await ctx.route('**/*', async route=>{
     const url=route.request().url();
     if(url===base||url===base+'invite-admin.html')return route.fulfill({contentType:'text/html; charset=utf-8',body:source(url===base?'index.html':'invite-admin.html')});
     if(url.endsWith('/pilot-room-entry')){
       calls++;
       return route.fulfill({json:{stage:'reached',reference:crypto.randomUUID(),join_url:'https://example.zoom.us/j/123',part_code:'flute'},headers:{'Access-Control-Allow-Origin':'*'}});
     }
     if(url.endsWith('/pilot-issue-invite')){
       issued=route.request().postDataJSON().audience;
       return route.fulfill({json:{invite:key,hours:24,audience:issued},headers:{'Access-Control-Allow-Origin':'*'}});
     }
     return route.abort();
   });
   const page=await ctx.newPage();
   await page.goto(base+'#key='+key);
   assert.equal(await page.locator('#invite').inputValue(),key);
   assert.equal(page.url(),base);
   assert.equal(calls,0);
   await page.locator('#username').fill('　＠ＤｅＭｏ　');
   await page.locator('#entry button').click();
   await page.locator('#zoom-name').waitFor({timeout:5000});
   assert.equal(await page.locator('#zoom-name').inputValue(),'fl.@demo');
   assert.equal(await page.locator('#join').getAttribute('href'),'https://example.zoom.us/j/123');
   await page.locator('#copy-name').click();
   assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'fl.@demo');
   await page.locator('#username').fill('other');
   assert.equal(await page.locator('#zoom-name-panel').isVisible(),false);
   await page.locator('#username').fill('①');
   await page.locator('#entry button').click();
   await page.locator('#join').waitFor({state:'visible',timeout:5000});
   assert.equal(await page.locator('#zoom-name-panel').isVisible(),false);
   await page.goto(base+'invite-admin.html');
   await page.locator('#operator').fill('mock');
   assert.equal(await page.locator('option[value^="region:area:"]').count(),9);
   assert.equal(await page.locator('option[value^="region:pref:"]').count(),47);
   for(const scope of ['region:area:北海道','region:pref:北海道','region:area:東海']){
     await page.locator('#audience').selectOption(scope);
     await page.locator('#issue button').click();
     await page.waitForFunction(()=>document.querySelector('#issue button').disabled===false);
     assert.equal(issued,scope);
     assert.ok((await page.locator('#notice-text').inputValue()).includes(scope.split(':').at(-1)));
   }
   await page.locator('#notice-copy').waitFor({timeout:5000});
   assert.equal(await page.locator('#issued-url').inputValue(),base+'#key='+key);
   await page.locator('#notice-copy').click();
   assert.equal((await page.evaluate(()=>navigator.clipboard.readText())).replace(/\r\n/g,'\n'),await page.locator('#notice-text').inputValue());
   await ctx.close();
   console.log('PASS browser mock',width);
  }
 } finally { await browser.close(); }
})().catch(e=>{console.error(e.message);process.exitCode=1});
