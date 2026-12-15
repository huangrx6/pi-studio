import test from 'node:test';
import assert from 'node:assert/strict';
import { projectRounds, roundAncestorIds } from '../../web/src/features/team/board.ts';
import { localDrawing } from '../../web/src/features/team/board-local.ts';
import { layoutTurns, turnEdge } from '../../web/src/features/team/board-layout.ts';

const ask = (id, parentAnswerEventId) => ({ id, kind: 'user_message', content: id, payload: { parentAnswerEventId } });
const reply = (id, userEventId, data = {}) => ({
  kind: 'agent_turn', id, content: id, payload: { userEventId, continuation: 'exact', ...data },
});

test('branch edges follow the referenced answer even after a retry, steering and sibling replies', () => {
  const events = [
    ask('q1', null), reply('a', 'q1'), ask('q2','a'), reply('b','q2'),
    ask('q3','a'), reply('failed','q3',{error:true}), reply('c','q3'),
    { ...ask('focus'), payload:{steeredIntoAnswerEventId:'c'} },
    ask('q4','c'), ask('q5','c'), reply('d','q5',{userEventIds:['q4','q5']}),
  ];
  const turns = projectRounds(events);
  assert.deepEqual(turns.map(t => [t.id,t.turnId,t.parentId]), [
    ['q1','a',undefined],['q2','b','q1'],['q3','c','q1'],['q5','d','q3'],
  ]);
  assert.equal(turns[2].prompt,'q3\nfocus');
  assert.equal(turns[3].prompt,'q4\nq5');
  assert.deepEqual(roundAncestorIds(turns, 'q5'), ['q1', 'q3', 'q5']);
  assert.deepEqual(roundAncestorIds(turns, 'q2'), ['q1', 'q2']);
  assert.deepEqual(roundAncestorIds(turns, 'q1'), ['q1']);
  assert.equal(projectRounds([ask('x'),reply('y','x',{interrupted:true})])[0].continuation,'blocked');
  assert.equal(projectRounds([ask('x'),reply('y','x',{streaming:true})])[0].continuation,'blocked');
  assert.equal(projectRounds([ask('x'),{kind:'agent_turn',id:'a',content:'old'}])[0].continuation,'branch');
});

test('turn layout keeps sibling order, centers parents over children, and has no overlaps', () => {
  const input = ['a','b','c','d','e'].map((id,i) => ({ id,title:id,parents:[[],['a'],['b'],['a'],['d']][i] }));
  for (const horizontal of [false,true]) {
    const view = {width:960,height:720}, direction = horizontal ? 'horizontal' : 'vertical';
    const {boxes}=layoutTurns(input,view,direction);
    const cross = box => (horizontal ? box.y + box.height / 2 : box.x + box.width / 2);
    // Sibling subtrees stay ordered (b before d) and parent a centers over them.
    assert.ok(cross(boxes[1]) < cross(boxes[3]));
    assert.equal(cross(boxes[0]), (cross(boxes[1]) + cross(boxes[3])) / 2);
    // Linear descendants stay aligned with their parent.
    assert.equal(cross(boxes[2]), cross(boxes[1]));
    assert.equal(cross(boxes[4]), cross(boxes[3]));
    for (const a of boxes) for (const b of boxes) if (a !== b) {
      assert.ok(a.x+a.width<=b.x || b.x+b.width<=a.x || a.y+a.height<=b.y || b.y+b.height<=a.y);
    }
    assert.match(turnEdge(boxes[0],boxes[3],horizontal),/^M.*C/);
  }
});

test('auto layout maximizes readable scale for fixed-ratio thumbnails', () => {
  const nodes = [{id:'a',parents:[], width:520}, {id:'b',parents:['a'],width:720}];
  const wide = {width:1600,height:600}, tall = {width:820,height:1250};
  assert.equal(layoutTurns(nodes,wide,'auto').horizontal,true);
  assert.equal(layoutTurns(nodes,tall,'auto').horizontal,false);
  assert.equal(layoutTurns(nodes,wide,'vertical').horizontal,false);
  assert.equal(layoutTurns(nodes,tall,'horizontal').horizontal,true);
  const narrow = layoutTurns([{id:'a',parents:[]}],{width:620,height:720},'auto');
  assert.ok(narrow.width <= 620);
  const {boxes} = layoutTurns([...nodes,{id:'c',parents:['a'],width:380},
    {id:'d',parents:['c'],width:510}],wide,'horizontal');
  assert.ok(boxes[3].x > boxes[1].x + boxes[1].width);
  assert.match(turnEdge(boxes[2], boxes[3], true), / L[\d.]+ [\d.]+ C/);
});

test('offline preview preserves original cells and contains no question-specific geometry', () => {
  const source = '余弦是单位圆横坐标。\n|θ|0°|60°|\n|---|---|---|\n|cos θ|1|1/2|';
  const original = localDrawing({prompt:'cos 是什么？',source});
  assert.deepEqual(original.blocks[1].rows,[['cos θ','1','1/2']]);
  assert.equal(original.scene,undefined);
  assert.deepEqual(localDrawing({source:'x|y|z\n---|---|---\na||2'}).blocks[0].rows,[['a','','2']]);
  for (const prompt of ['问', 'cos 是什么', '西游记讲的是什么？', '排序怎么实现？']) {
    const preview = localDrawing({prompt, source:'<think>hidden</think>\n结论\n~~~pi-dag\nhidden → tool'});
    assert.doesNotMatch(JSON.stringify(preview), /hidden|tool/);
    assert.equal(preview.blocks[0].text, '结论');
    assert.equal(preview.scene, undefined);
  }
});

test('explicit path captions and structured tables remain available during streaming', () => {
  const {blocks} = localDrawing({prompt:'请求链路',source:'浏览器 --发起请求--> 网关 →[读取] 数据库\n网关 -->|401 拦截| 浏览器'});
  assert.equal(blocks[0].text, '浏览器 --发起请求--> 网关 →[读取] 数据库\n网关 -->|401 拦截| 浏览器');
  assert.equal(blocks.length, 1);
  const {blocks:[table]} = localDrawing({prompt:'对比',source:'方案|流程|优点|缺点\n---|---|---|---\n缓存|命中→返回|快|可能过期\n实时|请求→返回|新|依赖网络'});
  assert.deepEqual(table.rows[1], ['实时','请求→返回','新','依赖网络']);
});

test('turn cards share one 3:2 frame independently of content and window size', () => {
  const nodes = [{ id:'flow', parents:[], title:'A'.repeat(500) }, { id:'answer', parents:['flow'], title:'B' }];
  for (const [width,expected] of [[1920,840],[970,840],[690,626],[360,480]]) {
    const view = { width, height:800 };
    for (const direction of ['vertical', 'horizontal']) {
      const { boxes } = layoutTurns(nodes, view, direction);
      for (const box of boxes) {
        assert.equal(box.width, expected);
        assert.equal(box.height, expected * 2 / 3);
        assert.ok(box.width <= 840 && box.height <= 560);
      }
      const [a,b] = boxes;
      if (direction === 'vertical') assert.equal(b.y, a.y + a.height + 64);
      else assert.equal(b.x, a.x + a.width + 64);
    }
  }
});
