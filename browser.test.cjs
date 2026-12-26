// Optional interaction tests. Run with node browser.test.cjs.
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

let browser;
before(async () => {
  browser = await chromium.launch({channel:'chrome',headless:true});
});
after(async () => { await browser?.close(); });

async function openPage(t) {
  const page = await browser.newPage({viewport:{width:1280,height:840}});
  const errors = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror',error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors,[]);
  });
  await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
  return page;
}

test('drag a directory across nested elements to the preview, keeping empty directories',async t => {
  const page = await openPage(t);
  // Chrome may restrict directories under the Windows system temp location.
  const temp = fs.mkdtempSync(path.join(__dirname,'.tree-ink-test-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const project = path.join(temp,'sample');
  for (const name of ['src','tests','empty']) {
    fs.mkdirSync(path.join(project,name),{recursive:true});
    if (name !== 'empty') fs.writeFileSync(path.join(project,name,'main.ts'),'');
  }
  const session = await page.context().newCDPSession(page);
  async function drag(type,selector) {
    const box = await page.locator(selector).boundingBox();
    await session.send('Input.dispatchDragEvent',{
      type, x:box.x+box.width/2, y:box.y+box.height/2,
      data:{items:[],files:[project],dragOperationsMask:1}
    });
  }
  await drag('dragEnter','#drop');
  for (const selector of ['#drop svg','#dropTitle','#preview']) {
    await drag('dragOver',selector);
    assert.equal(await page.locator('#drop.drag').count(),1);
  }
  await drag('drop','#preview');
  await page.waitForFunction(()=>document.querySelector('#dropTitle').textContent==='sample');
  assert.equal(await page.locator('#drop.drag').count(),0);
  assert.match(await page.innerText('#lines'),/empty\//);
  assert.equal(await page.innerText('#importStatus'),'已载入 sample/');
  await page.locator('.row').filter({hasText:'main.ts'}).last().click();
  assert.equal(await page.innerText('#editing'),'sample/tests/main.ts');
});

test('a pending filter cannot redraw under the editor or edit a hidden row',async t => {
  const page = await openPage(t);
  // Dispatch the click in the same task as the input, independent of machine speed.
  async function filterAndClick(pattern) {
    await page.evaluate(value=>{
      const row = Array.from(document.querySelectorAll('.row')).find(r=>r.textContent.includes('main.ts'));
      const ignore = document.getElementById('ignore');
      ignore.value = value;
      ignore.dispatchEvent(new Event('input'));
      row.click();
    },pattern);
  }
  await filterAndClick('public');
  assert.equal(await page.innerText('#editing'),'paper-plane/src/main.ts');
  assert.doesNotMatch(await page.innerText('#lines'),/public\//);
  const firstRow = await page.locator('.row').first().elementHandle();
  await page.waitForTimeout(350); // Cross the 250 ms debounce interval while the dialog is open.
  assert(await firstRow.evaluate(el=>el.isConnected));
  await page.fill('#comment','入口');
  await page.press('#comment','Enter');
  assert.match(await page.evaluate(()=>document.activeElement.title),/src\/main\.ts$/);
  await filterAndClick('main.ts');
  assert.equal(await page.locator('#editor[open]').count(),0);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'ignore');
  assert.match(await page.innerText('#toast'),/筛选隐藏/);
  await page.fill('#ignore','');
  await page.locator('.changed').waitFor();
  assert.match(await page.innerText('#lines'),/# 入口/);
});

test('copy fallback and download use the latest filter without touching the OS clipboard',async t => {
  const page = await openPage(t);
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw Error('denied')}}});
    const ignore = document.querySelector('#ignore');
    ignore.value = 'src';
    ignore.dispatchEvent(new Event('input'));
    document.querySelector('#copy').click();
  });
  await page.waitForSelector('#manual[open]');
  const md = await page.inputValue('#source');
  assert(!md.includes('src/') && md.includes('tests/'));
  assert(await page.locator('#source').evaluate(el=>el.selectionEnd-el.selectionStart===el.value.length));
  await page.click('#done');
  const download = page.waitForEvent('download');
  await page.click('#save');
  const artifact = await download;
  assert.equal(artifact.suggestedFilename(),'paper-plane-tree.md');
  assert.equal(fs.readFileSync(await artifact.path(),'utf8'),md);
});

test('cancel reload, reject project switch and restore the default note',async t => {
  const page = await openPage(t);
  const row = page.locator('.row').filter({hasText:'main.ts'});
  await row.click();
  await page.fill('#comment','编辑过');
  await page.press('#comment','Enter');
  const prompt = page.waitForEvent('dialog');
  await page.evaluate(()=>{ setTimeout(()=>location.reload(),0); });
  const dialog = await prompt;
  await dialog.dismiss();
  assert.equal(dialog.type(),'beforeunload');
  page.once('dialog',d=>d.dismiss());
  await page.click('#demo');
  assert.equal(await page.locator('.changed').count(),1);
  await row.click();
  await page.click('#reset');
  await page.press('#comment','Enter');
  assert.equal(await page.locator('.changed').count(),0);
  assert(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))));
  assert.match(await row.innerText(),/应用入口/);
});

test('Unicode preview columns align and import progress does not flood live regions',async t => {
  const page = await openPage(t);
  const result = await page.evaluate(()=>{
    startImport();
    const status = document.getElementById('importStatus');
    const initial = status.textContent;
    for (let n = 250; n <= 5000; n+=250) progress(n);
    const quiet = initial === status.textContent && !document.getElementById('dropTitle').hasAttribute('aria-live');
    load(['x/中文','x/👨‍👩‍👧','x/e\u0301','x/name\u200f']);
    for (const child of root.children.values()) child.note = '备注';
    render();
    return {quiet, positions:Array.from(document.querySelectorAll('.note'),el=>el.getBoundingClientRect().x),
      text:document.getElementById('lines').textContent};
  });
  assert(result.quiet);
  assert.equal(result.positions.length,4);
  assert.equal(new Set(result.positions).size,1);
  assert(result.text.includes('name�') && result.text.includes('👨‍👩‍👧'));
});

test('a stalled request for a dropped folder times out before enumeration',async t => {
  const page = await openPage(t);
  await page.clock.install();
  await page.evaluate(()=>{
    const item = {getAsFileSystemHandle:()=>new Promise(()=>{})};
    window.outcome = droppedHandle(item).then(()=>false,err=>err.message);
  });
  await page.clock.fastForward(15001);
  assert.equal(await page.evaluate(()=>window.outcome),'Directory handle timeout');
});
