// Run with node --test tree.test.cjs. The page stays self-contained.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const page = fs.readFileSync(path.join(__dirname, 'index.html'),'utf8');
const code = page.split('// Tree data and Markdown')[1].split('// Page state and interaction')[0];
const {matcher, buildTree, flatten, format, displayWidth, clean} = vm.runInNewContext(
  "'use strict';\n" + code + '\n({matcher, buildTree, flatten, format, displayWidth, clean})'
);

test('wildcards consume non-overlapping parts of a single name', () => {
  for (const [pattern,name,result] of [
    ['*a*a','a',false], ['*a*a','aa',true], ['a**b','ab',true],
    ['*.log','.log',true], ['*.log','x.LOG',false], ['**','x',true],
    ['ab*bc','abc',false], ['*.js','app.jsx',false], ['.env*','.env.local',true]
  ]) assert.equal(matcher(pattern)(name), result, pattern + ' on ' + name);
});

test('invalid paths and file/directory collisions fail before replacing the project', () => {
  for (const paths of [[], ['a/x','b/y'], ['a/x','a/x/y'], ['a/x/y','a/x'], ['a//x'], ['x']])
    assert.throws(() => buildTree(paths));
});

test('two files with the same name retain distinct paths and notes', () => {
  const root = buildTree(['x/a/main.ts','x/b/main.ts','x/empty/']);
  const a = root.children.get('a').children.get('main.ts');
  const b = root.children.get('b').children.get('main.ts');
  a.note = 'new';
  assert.equal(a.path,'x/a/main.ts');
  assert.equal(b.path,'x/b/main.ts');
  assert.equal(b.note,a.defaultNote);
  assert.equal(root.children.get('empty').children.size,0);
  assert.equal(buildTree(['empty/']).children.size,0);
});

test('depth, folder-only mode, numeric order and subtree exclusion', () => {
  const root = buildTree(['x/src/10.js','x/src/2.js','x/.git/config','x/debug.log','x/README.md']);
  const names = (depth,dirs) => Array.from(flatten(root,depth,dirs,'.git，*.log'),r=>r.node.label);
  assert.deepEqual(names(1,false),['x/','src/','README.md']);
  assert.deepEqual(names(0,true),['x/','src/']);
  assert.deepEqual(names(0,false),['x/','src/','2.js','10.js','README.md']);
  assert.equal(flatten(root,0,false,'*').length,1);
});

test('long annotated names, Chinese labels, control characters and Markdown fences', () => {
  const ticks = String.fromCharCode(96).repeat(5);
  const root = buildTree(['x/src/main.ts','x/目录'+'a'.repeat(96),'x/b\n\u202e'+ticks]);
  const rows = flatten(root,0,false,'');
  for (const row of rows) row.node.note = '注释';
  const md = format(rows,true);
  assert(md.startsWith(ticks + String.fromCharCode(96) + 'text\n'));
  assert(!md.includes('\u202e'));
  assert.equal(md.trimEnd().split('\n').length,rows.length+2);
  assert.equal(displayWidth('中文ab'),6);
  const columns = md.split('\n').filter(line=>line.includes('#')).map(line=>displayWidth(line.split('#')[0]));
  assert.equal(new Set(columns).size,1);
  assert(!format(rows,false).includes('#'));
});

test('control characters, bidi marks, zero-width characters and tags become visible', () => {
  const hidden = [
    0, 0x1f, 0x7f, 0x80, 0x85, 0x9f, 0xad, 0x34f, 0x61c,
    0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2028, 0x2029, 0x202e,
    0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2065, 0x2066, 0x2069,
    0xfeff, 0xe0000, 0xe0001, 0xe0061, 0xe007f
  ];
  for (const cp of hidden) {
    const mark = String.fromCodePoint(cp);
    assert.equal(clean('a'+mark+'b'),'a�b','U+'+cp.toString(16));
    assert.equal(displayWidth(mark),0);
  }
  assert.equal(clean('a\u200d👩🏽‍💻\u200db'),'a�👩🏽‍💻�b');
  const root = buildTree(['x\u200f/file\u061c.md']);
  root.note = '注\u2060释';
  const md = format(flatten(root,0,false,''),true);
  assert(md.includes('x�/') && md.includes('file�.md') && md.includes('注�释'));
});

test('measurement preserves decomposed names and counts emoji clusters once', () => {
  for (const unit of ['👨‍👩‍👧','👩🏽‍💻','🏳️‍🌈','👩‍❤️‍👩','🇨🇳','☀️','⚡','✈️','👍🏿','1️⃣','猫']) {
    assert.equal(clean(unit),unit);
    assert.equal(displayWidth(unit),2,unit);
  }
  assert.equal(displayWidth('e\u0301'),1);
  assert.equal(displayWidth('x\u0301\u0327'),1);
  assert.equal(displayWidth('👩🏽‍💻🇨🇳e\u0301文.txt'),11);
  const root = buildTree(['x/👩🏽‍💻','x/e\u0301','x/é','x/🇨🇳.md']);
  for (const node of root.children.values()) node.note = '说明';
  const md = format(flatten(root,0,false,''),true);
  assert(md.includes('e\u0301') && md.includes('é'));
  const columns = md.split('\n').filter(s=>s.includes('#')).map(s=>displayWidth(s.split('#')[0]));
  assert.deepEqual(columns,[12,12,12,12]);
});

test('empty root exports only its label, and project files have built-in notes', () => {
  const empty = format(flatten(buildTree(['empty/']),0,false,''),true);
  assert.equal(empty.split('\n').slice(1,-2).join(''),'empty/');
  const names = ['README','LICENSE.md','Dockerfile','Makefile'];
  const root = buildTree(names.map(n=>'x/'+n));
  for (const name of names) assert(root.children.get(name).note);
});

test('README example stays identical to exported Markdown', () => {
  const root = buildTree(['paper-plane/src/components/','paper-plane/src/main.ts',
    'paper-plane/tests/','paper-plane/README.md']);
  const readme = fs.readFileSync(path.join(__dirname,'README.md'),'utf8').replace(/\r\n/g,'\n');
  assert(readme.includes(format(flatten(root,0,false,''),true)));
});
