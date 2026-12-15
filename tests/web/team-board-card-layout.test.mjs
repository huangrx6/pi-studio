import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutCardScene } from '../../web/src/features/team/board-card-layout.ts';
import { canvasBounds, layoutArrows, sceneCanvas } from '../../web/src/features/team/board-canvas-layout.ts';

const sceneOf = elements => ({ version: 2, kind: 'canvas', alt: '流程复盘', elements });
const box = (id, x, y, w, h) => ({
  kind: 'box', shape: 'rounded', icon: 'code', id, x, y, w, h, label: '组件 ' + id, detail: '通过公共接口连接下游服务',
});
const px = (scene, id) => canvasBounds(scene.elements.find(e => e.id === id), sceneCanvas(scene));

test('dense cached cards gain space for adjacent captions, zone headings and later rows', () => {
  const scene = sceneOf([
    ...['a','b','c','d'].map((id,i) => box(id, .02 + .235*i, .15, .25, .14)),
    ...[.27,.505,.74].map((x,i) => ({
      kind: 'arrow', id: 'link'+i, from: [x+.006,.22], to: [x+.006,.221], via: [x-.02,.19], label: '结果与代价',
    })),
    ...[.04,.52].flatMap((x,i) => [
      { kind: 'zone', id: 'z'+i, x, y:.365, w:.44, h:.24, label:'标题' },
      box('first'+i,x+.015,.41,.41,.082),
      box('last'+i,x+.015,.505,.41,.082),
    ]),
    { kind:'text', id:'priority', x:.04, y:.625, w:.5, h:.035, text:'优先级' },
    ...[.04,.35,.66].map((x,i) => box('p'+i,x,.672,.28,.092)),
    box('note',.04,.79,.9,.075),
    { kind:'text', id:'conclusion', x:.04, y:.885, w:.92, h:.07, text:'下一步' },
  ]);
  const original = structuredClone(scene);
  const result = layoutCardScene(scene);
  const area = sceneCanvas(result);
  assert.ok(area.w > 960 && area.h > 540);
  assert.deepEqual(scene, original);
  assert.deepEqual(result.elements.map(e=>e.id), scene.elements.map(e=>e.id));
  assert.deepEqual(layoutCardScene(result), result);
  const arrows = layoutArrows(result.elements, area);
  for (const [i,id] of ['a','b','c'].entries()) {
    const a = px(result,id), b = px(result,'bcd'[i]);
    const { label,angle } = arrows.get('link'+i);
    assert.equal(angle,0);
    assert.ok(label.x > a.x+a.w+16 && label.x+label.w < b.x-16);
  }
  for (const i of [0,1]) {
    const z = px(result,'z'+i), a = px(result,'first'+i), b = px(result,'last'+i);
    assert.ok(a.y-z.y >= 48 && b.y-a.y-a.h >= 15);
    assert.ok(b.y+b.h < z.y+z.h && z.y+z.h < px(result,'priority').y);
  }
  assert.ok(px(result,'note').y > px(result,'p1').y+px(result,'p1').h);
  for (const el of result.elements.filter(e=>'x' in e)) {
    assert.ok(el.x>=0 && el.y>=0 && el.x+el.w<=1 && el.y+el.h<=1);
  }
});

test('a tightly stacked reverse link still points up with room for its caption', () => {
  const result = layoutCardScene(sceneOf([box('a',.1,.1,.8,.2),box('b',.1,.32,.8,.2),
    {kind:'arrow',id:'back',from:[.5,.32],to:[.5,.3],label:'回传'}]));
  const { angle, label } = layoutArrows(result.elements,sceneCanvas(result)).get('back');
  assert.equal(angle,-90);
  assert.ok(label.y > px(result,'a').y+px(result,'a').h && label.y+label.h < px(result,'b').y);
});

test('leave spacious scenes, geometrical overlays and ambiguous links in place', () => {
  const pair = [box('a',.1,.1,.4,.2),box('b',.48,.1,.4,.2)];
  for (const scene of [
    sceneOf([pair[0],box('c',.6,.1,.3,.2)]),
    sceneOf([...pair,{kind:'path',id:'path',points:[[0,0],[1,1]]}]),
    sceneOf([...pair,{kind:'arrow',id:'free',from:[.02,.8],to:[.9,.88]}]),
    {...sceneOf(pair),imageSlot:{aspectRatio:'16:9',annotations:[]}},
  ]) assert.equal(layoutCardScene(scene),scene);
});

function checkFlow(scene) {
  const original = structuredClone(scene);
  const result = layoutCardScene(scene);
  assert.notEqual(result, scene);
  assert.deepEqual(original, scene);
  assert.deepEqual(layoutCardScene(result), result);
  assert.deepEqual(result.elements.map(el => el.id), scene.elements.map(el => el.id));
  const rects = result.elements.filter(el => el.kind === 'box').map(el => px(result, el.id));
  for (const { label } of layoutArrows(result.elements, sceneCanvas(result)).values()) rects.push(label);
  for (const [i, a] of rects.entries()) {
    for (const b of rects.slice(i + 1)) {
      assert.ok(a.x+a.w <= b.x || b.x+b.w <= a.x || a.y+a.h <= b.y || b.y+b.h <= a.y, 'cards and captions must not overlap');
    }
  }
  return result;
}

test('a seven-module layer wraps with readable cards, distinct branching ports and an outside return route', () => {
  const nodes = Array.from({length:7}, (_,i) => ({
    ...box('n'+i,.01+i*.14,.44,.125,.09), shape:'symbol', label:'运行时 '+i,
  }));
  const edge = (i,j) => ({
    kind:'arrow', id:'link'+i+'-'+j, fromId:'n'+i, toId:'n'+j, from:[.25,.5], to:[.27,.5], label:'投影读写',
  });
  const scene = sceneOf([
    {kind:'zone', id:'z', label:'主进程后端', x:0,y:.2,w:1,h:.58},
    ...nodes, edge(0,1),edge(1,2),edge(2,3),edge(2,4),edge(3,5),edge(5,6),edge(6,0),
    {kind:'callout',style:'highlight',id:'end',text:'保留所有说明',x:.1,y:.81,w:.8,h:.08},
  ]);
  const result = checkFlow(scene);
  const cards = nodes.map(el => px(result,el.id));
  assert.equal(new Set(cards.map(c=>c.y)).size,3);
  assert.ok(cards.every(c => c.w >= 220 && c.h >= 80));
  const [a,b,back] = ['link2-3','link2-4','link6-0'].map(id=>result.elements.find(e=>e.id===id));
  assert.notEqual(a.from[0], b.from[0]);
  assert.ok(back.labelAt[0] > Math.max(...result.elements.filter(e=>e.kind==='box').map(e=>e.x+e.w)));
  assert.ok(px(result,'end').y > px(result,'z').y + px(result,'z').h);
});

test('legacy two-column architecture preserves the cylinder and reconnects the loop outside both stacks', () => {
  const scene = sceneOf([
    ...[.1,.24,.38].flatMap((y,i)=>[box('l'+i,.04,y,.43,.08),box('r'+i,.55,y,.33,.08)]),
    {...box('db',.55,.52,.33,.1),shape:'cylinder'},
    {kind:'arrow',id:'invoke',from:[.255,.18],to:[.255,.24],label:'window.piApi'},
    {kind:'arrow',id:'cross',from:[.47,.28],to:[.55,.42],label:'执行'},
    {kind:'arrow',id:'loop',from:[.88,.42],to:[.88,.14],route:[[.92,.42],[.92,.14]],label:'装配'},
    {kind:'callout',style:'sticky',id:'hint',text:'架构说明',x:.1,y:.7,w:.8,h:.1},
  ]);
  const result = checkFlow(scene);
  assert.equal(result.elements.find(e=>e.id==='db').shape,'cylinder');
  const loop = result.elements.find(e=>e.id==='loop');
  assert.equal(loop.fromId,'r2');
  assert.equal(loop.toId,'r0');
  assert.ok(loop.from[1] > loop.to[1] && loop.labelAt[0] > loop.from[0]);
  const unknown = sceneOf([...scene.elements, {kind:'arrow',id:'free',from:[0,.98],to:[1,.98]}]);
  assert.equal(layoutCardScene(unknown),unknown);
});

test('mixed bands and side-by-side panels leave room for embedded notes, even when the model overlaps them', () => {
  const zone = (id,x,y,w,h) => ({kind:'zone',id,label:id,x,y,w,h});
  const s = sceneOf([
    zone('top',0,0,1,.15), zone('left',0,.2,.48,.5), zone('right',.52,.2,.48,.5),
    zone('last',0,.75,1,.22),
    box('a',.02,.01,.4,.1), box('b',.01,.32,.46,.08),box('c',.01,.47,.46,.08),
    {kind:'text',id:'note',text:'附加说明',x:.02,y:.36,w:.44,h:.06},
    box('d',.53,.32,.46,.08),box('e',.53,.47,.46,.08),box('f',.03,.76,.4,.08),
  ]);
  const result = checkFlow(s);
  const note = px(result,'note');
  assert.ok(note.y >= px(result,'b').y + px(result,'b').h);
  assert.ok(note.y + note.h <= px(result,'c').y);
  assert.ok(result.canvasSize[1] > 700);
});

test('a live board keeps empty group headings and reserves room as notes and modules arrive', () => {
  const s=sceneOf([
    {kind:'zone',id:'a',x:0,y:.05,w:1,h:.3,label:'工作台'},
    {kind:'zone',id:'b',x:0,y:.5,w:1,h:.3,label:'存储'},
    box('child',.04,.09,.24,.05),
  ]);
  const result=checkFlow(s);
  assert.ok(px(result,'child').h >= 80);
  assert.ok(px(result,'b').h >= 50);
});
