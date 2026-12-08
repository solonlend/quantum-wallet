import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { startWebServer } from '../server.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const shotDirectory=path.join(root,'web/test/shots/v2');
const stories=['attack','defense'];
const selector=story=>`[data-explainer="${story}"]`;
const caption=async panel=>(await panel.locator('[data-caption]').textContent()).trim();

async function assertBrandAsset() {
  // Always download afresh: a cached reference would not prove live asset identity.
  const {stdout}=await promisify(execFile)('curl',['--fail','--location','--silent','--show-error','--max-time','25','https://www.shadowpaper.xyz/brand/shadowpaper-mark.svg'],{encoding:'buffer',timeout:30000,maxBuffer:1024*1024});
  const local=await readFile(path.join(root,'web/assets/shadowpaper-mark.svg'));
  const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha(local),sha(stdout),'Stored ShadowPaper SVG must match a fresh live download byte for byte');
}

async function assertLayout(page,width) {
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true,`${width}px page must not overflow horizontally`);
  assert((await page.locator('.comparison th, .comparison td').count())>0,'Comparison heading and cell text must be present for word checks');
  // A Range is made around every alphabetic word in every comparison th/td text
  // node. More than one line top means that the browser broke inside that word.
  // Hyphens separate words, so a normal line break at a hyphen is allowed.
  const broken=await page.locator('.comparison th, .comparison td').evaluateAll(cells=>{
    const failures=[];
    for(const cell of cells){
      const bounds=cell.getBoundingClientRect();
      const walker=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT);
      let node;
      while((node=walker.nextNode())){
        for(const match of node.textContent.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)){
          const range=document.createRange();range.setStart(node,match.index);range.setEnd(node,match.index+match[0].length);
          const rects=[...range.getClientRects()].filter(rect=>rect.width>0&&rect.height>0);
          if(rects.length===0) failures.push(`${match[0]}: no visible rectangle`);
          if(new Set(rects.map(rect=>Math.round(rect.top))).size>1) failures.push(`${match[0]}: split within word`);
          if(rects.some(rect=>rect.left<Math.max(0,bounds.left)-1||rect.right>Math.min(document.documentElement.clientWidth,bounds.right)+1||rect.top<bounds.top-1||rect.bottom>bounds.bottom+1)) failures.push(`${match[0]}: clipped outside cell or viewport`);
        }
      }
    }
    return failures;
  });
  assert.deepEqual(broken,[],`${width}px comparison words must not split across lines`);
}

async function assertPage(page,width) {
  assert(!/vault|unbreakable|quantum-proof|100%/i.test(await page.locator('body').textContent()),'Page text, including hidden scenes, must avoid forbidden copy');
  await assertLayout(page,width);
  for(const location of ['header','footer']){
    const image=page.locator(`${location} img[src="assets/shadowpaper-mark.svg"]`);
    assert.equal(await image.count(),1,`${location} must contain the original ShadowPaper mark`);
    assert.equal(await image.evaluate(img=>img.complete&&img.naturalWidth>0),true,`${location} brand image must load`);
  }
}

async function assertSelected(panel,index,expected) {
  assert.equal(await caption(panel),expected,`Step ${index+1} must show its own scene caption`);
  const shown=await panel.locator('[data-scene]').evaluateAll(nodes=>nodes.filter(node=>!node.hidden&&getComputedStyle(node).display!=='none').map(node=>node.dataset.scene));
  assert.deepEqual(shown,[String(index)],'Only the selected scene must be visible');
  const visualProblems=await panel.locator(`[data-scene="${index}"]`).evaluate(scene=>{
    const bounds=scene.getBoundingClientRect(),problems=[];
    if(bounds.width<=0||bounds.height<=0)problems.push('Scene has no visible area');
    for(const text of scene.querySelectorAll('text')){
      const transform=text.getScreenCTM();
      const size=parseFloat(getComputedStyle(text).fontSize)*Math.hypot(transform.c,transform.d);
      if(size<11.99)problems.push(`${text.textContent}: rendered font ${size}px is smaller than 12px`);
      const box=text.getBoundingClientRect();
      if(box.width<=0||box.height<=0||box.left<bounds.left-1||box.right>bounds.right+1||box.top<bounds.top-1||box.bottom>bounds.bottom+1)problems.push(`${text.textContent}: text is clipped outside SVG`);
    }
    return problems;
  });
  assert.deepEqual(visualProblems,[],'Each selected SVG scene must be visible with readable, unclipped text');
}

async function assertAutomaticCycle(page,expected) {
  // Observe the rendered captions in real time, with no clicks or clock mocking.
  // One shared observation window covers both independent animation controllers.
  const observed=await page.evaluate(async({stories,expected})=>{
    const values=Object.fromEntries(stories.map(story=>[story,[]]));
    const end=performance.now()+15000;
    while(performance.now()<end){
      for(const story of stories){
        const text=document.querySelector(`[data-explainer="${story}"] [data-caption]`).textContent.trim();
        if(values[story].at(-1)!==text) values[story].push(text);
      }
      if(stories.every(story=>new Set(values[story]).size>=expected[story].length)) break;
      await new Promise(resolve=>setTimeout(resolve,75));
    }
    return values;
  },{stories,expected});
  for(const story of stories){
    assert.equal(new Set(observed[story]).size,4,`${story} must automatically show four distinct captions within 15 seconds`);
    for(let i=0;i<observed[story].length;i++){
      const start=expected[story].indexOf(observed[story][0]);
      assert(start>=0,`${story} must show a declared scene caption`);
      assert.equal(observed[story][i],expected[story][(start+i)%4],`${story} must advance scenes in order`);
    }
  }
}

async function assertStableCaptions(page,duration,message) {
  const changes=await page.evaluate(async({stories,duration})=>{
    const read=story=>document.querySelector(`[data-explainer="${story}"] [data-caption]`).textContent.trim();
    const before=stories.map(read),changes=[];
    const observer=new MutationObserver(()=>{for(let i=0;i<stories.length;i++)if(read(stories[i])!==before[i])changes.push(stories[i]);});
    for(const story of stories)observer.observe(document.querySelector(`[data-explainer="${story}"] [data-caption]`),{subtree:true,childList:true,characterData:true});
    await new Promise(resolve=>setTimeout(resolve,duration));observer.disconnect();
    for(let i=0;i<stories.length;i++)if(read(stories[i])!==before[i])changes.push(stories[i]);
    return changes;
  },{stories,duration});
  assert.deepEqual(changes,[],message);
}

export async function assertExplainers({browser,origin}) {
  await assertBrandAsset();
  await mkdir(shotDirectory,{recursive:true});
  for(const width of [1440,390]){
    const context=await browser.newContext({viewport:{width,height:width===390?844:1000},reducedMotion:'no-preference'});
    const errors=[];
    try {
      const page=await context.newPage();page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
      await page.goto(origin);
      // The explainers live in a folded section; open every fold before measuring.
      await page.evaluate(()=>{for(const fold of document.querySelectorAll('.more details')) fold.open=true;});
      assert.equal(await page.locator('[data-explainer]').count(),2,'Two quantum explainer animations must exist');
      await assertPage(page,width);
      const expected={};
      for(const story of stories){
        const panel=page.locator(selector(story));
        assert.equal(await panel.locator('svg[data-scene]').count(),4,`${story} must have four inline SVG scenes`);
        assert.equal(await panel.locator('button[data-step]').count(),4,`${story} must have four step buttons`);
        assert.equal(await panel.locator('button[data-playback]').count(),1,`${story} must have a play/pause button`);
        expected[story]=await panel.locator('[data-scene]').evaluateAll(nodes=>nodes.map(node=>node.dataset.sceneCaption?.trim()));
        assert(expected[story].every(Boolean),`${story} scenes must declare nonempty captions`);
        assert.equal(new Set(expected[story]).size,4,`${story} scenes must have distinct captions`);
      }
      await assertAutomaticCycle(page,expected);
      for(const story of stories){
        const panel=page.locator(selector(story));
        await panel.locator('[data-step]').nth(2).click();
        await assertSelected(panel,2,expected[story][2]);
        // Step selection may pause playback. Explicitly resume in that case so
        // this check always exercises the Pause button, not only step selection.
        const playback=panel.locator('[data-playback]');
        const action=await playback.innerText();
        assert.match(action,/play|pause/i,'Playback control must name its action');
        if(!/pause/i.test(action))await playback.click();
        assert.match(await playback.innerText(),/pause/i,'Playing control must offer pause');
        await playback.click();
        assert.match(await playback.innerText(),/play/i,'Paused control must offer playback');
      }
      await assertStableCaptions(page,4000,`${width}px paused captions must stay unchanged for four seconds`);
      for(const story of stories){
        const panel=page.locator(selector(story));
        for(let index=0;index<4;index++){
          await panel.locator('[data-step]').nth(index).click();
          await assertSelected(panel,index,expected[story][index]);
          await assertLayout(page,width);
          await panel.screenshot({path:path.join(shotDirectory,`${width}-${story}-scene-${index+1}.png`)});
        }
      }
      await page.screenshot({path:path.join(shotDirectory,`${width}-full.png`),fullPage:true});
      assert.deepEqual(errors,[],`${width}px explainer must not raise browser errors`);
    } finally { await context.close(); }

    const reduced=await browser.newContext({viewport:{width,height:width===390?844:1000},reducedMotion:'reduce'});
    try {
      const page=await reduced.newPage();page.setDefaultTimeout(10000);
      await page.goto(origin);
      // The explainers live in a folded section; open every fold before measuring.
      await page.evaluate(()=>{for(const fold of document.querySelectorAll('.more details')) fold.open=true;});
      await assertStableCaptions(page,5000,`${width}px reduced-motion captions must stay unchanged for five seconds`);
      for(const story of stories){
        const panel=page.locator(selector(story));
        const before=await caption(panel);
        const expected=(await panel.locator('[data-scene]').nth(2).getAttribute('data-scene-caption')).trim();
        await panel.locator('[data-step]').nth(2).click();
        await assertSelected(panel,2,expected);
        assert.notEqual(await caption(panel),before,'Reduced motion must still allow manual step selection');
      }
      await assertPage(page,width);
    } finally { await reduced.close(); }
  }
  console.log('V2 brand, layout, animation, pause and reduced-motion assertions passed; scene and full-page screenshots saved.');
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  // This local visual probe has no relayer service and cannot submit transactions.
  const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(path.resolve(process.env.PLAYWRIGHT_MODULE)).href:'playwright');
  const server=await startWebServer({port:0});
  let browser;
  try {
    browser=await chromium.launch({executablePath:path.join(path.parse(homedir()).root,'Applications','Google Chrome.app','Contents','MacOS','Google Chrome'),headless:true});
    await assertExplainers({browser,origin:`http://127.0.0.1:${server.address().port}`});
    console.log('Local visual assertions passed (no transaction service).');
  } finally { await browser?.close(); await new Promise(resolve=>server.close(resolve)); }
}
