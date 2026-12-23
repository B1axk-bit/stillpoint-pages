'use strict';
// Optional browser acceptance: NODE_PATH=... node tests/team-watch-browser.cjs [webkit]
// An isolated browser with all requests intercepted. No account, live site or network required.
// Set SCREEN_DIR to save the mobile progress and individual score views with mock data.
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const fixture=require('./team-fixture.cjs');
const engine=process.argv[2]==='webkit'?'webkit':'chromium';
const pw=require('playwright-core');
const markup=fs.readFileSync(path.join(__dirname,'../admin/index.html'),'utf8');
const url='https://test.invalid/admin/';
const files={
  'confidence/latest.json':{run_at:'2024-04-03T18:00:00+08:00',version:'sample',lamps:[],
    themes:[{theme:'示例',cell:'H1',score:70,since:'2024-04-01',alerts:[],items:[],fading:[]}]},
  'confidence/candidates.json':{candidates:[]},'confidence/rubric.json':{strength:[],changelog:[]},
  'private/team-watch.json':fixture(),'private/team-decisions.json':{schema:1,decisions:{}}
};
const base='https://api.github.com/repos/B1axk-bit/stillpoint-data/contents/';
(async()=>{
  const browser=await pw[engine].launch(engine==='webkit'?{headless:true}:{channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});
  try{
    for(const width of [320,390,768,1440]){
      files['private/team-watch.json']=fixture.focus(fixture(),true);
      const mobile=width<700,ctx=await browser.newContext({viewport:{width,height:900},isMobile:mobile,hasTouch:mobile,
        serviceWorkers:'block',colorScheme:width===320?'dark':'light',reducedMotion:'reduce'});
      const writes=[],reads=[],errors=[],dialogs=[];
      const sha='a'.repeat(40);
      await ctx.route('**/*',async route=>{
        const req=route.request(),u=req.url().split('#')[0];
        if(u===url&&req.method()==='GET')return route.fulfill({contentType:'text/html',body:markup});
        if(!u.startsWith(base))return route.abort();
        const key=u.slice(base.length).split('?')[0];
        if(req.method()!=='GET'){
          writes.push([req.method(),key,req.postDataJSON()]);
          return width===320?route.fulfill({status:409,json:{}}):route.fulfill({json:{content:{sha:'b'.repeat(40)}}});
        }
        reads.push(key);
        if(!files[key])return route.fulfill({status:404,json:{}});
        const content=Buffer.from(JSON.stringify(files[key])).toString('base64');
        return route.fulfill({json:{encoding:'base64',content,sha}});
      });
      const p=await ctx.newPage();
      p.setDefaultTimeout(6000);
      p.on('pageerror',e=>errors.push(e.message));
      p.on('dialog',d=>{dialogs.push(d.message());return d.accept();});
      const fit=async()=>{
        const over=await p.evaluate(()=>Array.from(document.querySelectorAll('#rw-body,#rw-nav,body,.team-shell,.team-item,.team-tabs,.team-replies article,.team-progress,.team-progress [data-stage],.team-person,.team-person summary,.team-focus,.team-focus-line,.team-focus-grid article'))
          .filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.id||n.className||n.tagName));
        assert.deepEqual(over,[],engine+' overflow at '+width+'px');
      };
      const capture=async(name,anchor)=>{
        if(!mobile||!process.env.SCREEN_DIR)return;
        fs.mkdirSync(process.env.SCREEN_DIR,{recursive:true});
        await anchor.evaluate(el=>window.scrollBy(0,el.getBoundingClientRect().top-150));
        await p.screenshot({path:path.join(process.env.SCREEN_DIR,engine+'-'+width+'-'+name+'.png'),animations:'disabled'});
      };
      try{
        await p.goto(url+'#team');await p.locator('#tok').waitFor();assert.equal(reads.length,0);
        await p.locator('#tok').fill('offline');await p.locator('#tok-save').click();
        await p.locator('.team-person').first().waitFor();await fit();
        const progress=p.locator('.team-progress');
        await progress.waitFor();
        assert.match(await progress.innerText(),/还差\s*10/);
        assert.equal(await progress.locator('[data-stage]').count(),4);
        for(const n of [10,20,30,60])assert.ok(await progress.locator('[data-stage="'+n+'"]').isVisible());
        await capture('progress',progress);
        const focus=p.locator('.team-focus');
        assert.match(await focus.innerText(),/等待首场登记/);
        await focus.locator('summary').click();await fit();
        await focus.locator('summary').click();
        assert.match(await p.locator('#rw-body').textContent(),/独立反方/);
        await p.locator('[data-team-pane=archive]').click();await p.locator('.team-replies').waitFor();await fit();
        await p.locator('[data-team=report]').selectOption('1');
        assert.match(await p.locator('#rw-body').textContent(),/云端审核/);
        assert.equal(await p.locator('#rw-body script,#rw-body img').count(),0);
        await p.locator('.team-tabs [data-team-pane=scores]').click();await fit();
        const people=p.locator('.team-person');
        assert.equal(await people.count(),6);
        for(const name of ['研究总控','数据核验','土狗研究','ARGUS','十分吸引','独立反方']){
          const toggle=people.locator('summary').filter({hasText:name});
          assert.ok(await toggle.isVisible(),name);
          const expanded=()=>toggle.evaluate(el=>el.closest('details').open);
          const before=await expanded();
          await toggle.click();assert.equal(await expanded(),!before);await fit();
          await toggle.click();assert.equal(await expanded(),before);
        }
        await capture('scores',people.first());
        await p.locator('[data-watch-pick=teamHorizon]').selectOption('20');await fit();
        assert.equal(await people.count(),6);
        assert.match(await p.locator('#rw-body').textContent(),/没有可计成绩/);
        files['private/team-watch.json']=fixture.focus(fixture());
        await p.locator('#rw-refresh').click();await focus.getByText(/最近登记/).waitFor();
        await focus.locator('summary').click();await fit();
        assert.match(await focus.innerText(),/错过纠正 1 场/);
        await capture('focus',focus);
        await p.locator('[data-team-pane=memory]').click();await fit();
        await p.locator('[data-team-pane=pool]').click();await fit();assert.equal(writes.length,0);
        await p.locator('[data-choice=approved]').click();
        await p.locator('.team-shell [role=status]').filter({hasText:width===320?'未确认':'已保存'}).waitFor();
        assert.equal(writes.length,1);assert.equal(dialogs.length,1);
        const [method,key,doc]=writes[0];assert.equal(method,'PUT');assert.equal(key,'private/team-decisions.json');assert.equal(doc.sha,sha);
        const saved=JSON.parse(Buffer.from(doc.content,'base64').toString());
        assert.equal(saved.decisions['SP-MOCK-A'].action,'approved');assert.deepEqual(errors,[]);
        console.log(engine,width,'OK',width===320?'conflict':'confirmed');
      }catch(e){
        console.error(engine,width,errors,await p.locator('#rw-status').textContent(),await p.locator('#login').textContent());throw e;
      }finally{await ctx.close();}
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
