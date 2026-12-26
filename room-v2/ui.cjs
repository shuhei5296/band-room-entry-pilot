const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const base = 'https://shuhei5296.github.io/band-room-entry-pilot/';
const source = name => execFileSync('git',['show','HEAD:'+name],{cwd:__dirname,encoding:'utf8'});
const key = 'abcd-1234-abcd-1234';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.BROWSER_PATH});
 try {
  for(const width of [390,412,1280]){
   const ctx=await browser.newContext({viewport:{width,height:844},permissions:['clipboard-read','clipboard-write']});
   let calls=0;
   await ctx.route('**/*', async route=>{
     const url=route.request().url();
     if(url===base||url===base+'invite-admin.html')return route.fulfill({contentType:'text/html; charset=utf-8',body:source(url===base?'index.html':'invite-admin.html')});
     if(url.endsWith('/pilot-room-entry')){
       calls++;
       return route.fulfill({json:{stage:'reached',reference:crypto.randomUUID(),join_url:'https://example.zoom.us/j/123',part_code:'flute'},headers:{'Access-Control-Allow-Origin':'*'}});
     }
     if(url.endsWith('/pilot-issue-invite'))return route.fulfill({json:{invite:key,hours:24,audience:'all'},headers:{'Access-Control-Allow-Origin':'*'}});
     return route.abort();
   });
   const page=await ctx.newPage();
   await page.goto(base+'#key='+key);
   assert.equal(await page.locator('#invite').inputValue(),key);
   assert.equal(page.url(),base);
   assert.equal(calls,0);
   await page.locator('#username').fill('demo');
   await page.locator('#entry button').click();
   await page.locator('#zoom-name').waitFor({timeout:5000});
   assert.equal(await page.locator('#zoom-name').inputValue(),'fl.@demo');
   assert.equal(await page.locator('#join').getAttribute('href'),'https://example.zoom.us/j/123');
   await page.locator('#copy-name').click();
   assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'fl.@demo');
   await page.locator('#username').fill('other');
   assert.equal(await page.locator('#zoom-name-panel').isVisible(),false);
   await page.goto(base+'invite-admin.html');
   await page.locator('#operator').fill('mock');
   await page.locator('#issue button').click();
   await page.locator('#notice-copy').waitFor({timeout:5000});
   assert.equal(await page.locator('#issued-url').inputValue(),base+'#key='+key);
   await page.locator('#notice-copy').click();
   assert.equal((await page.evaluate(()=>navigator.clipboard.readText())).replace(/\r\n/g,'\n'),await page.locator('#notice-text').inputValue());
   await ctx.close();
   console.log('PASS browser mock',width);
  }
 } finally { await browser.close(); }
})().catch(e=>{console.error(e.message);process.exitCode=1});
