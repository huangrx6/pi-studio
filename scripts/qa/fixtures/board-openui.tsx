import { createRoot } from 'react-dom/client';
import '../../../web/src/styles/tokens.css';
import '../../../web/src/styles/palette.css';
import '../../../web/src/styles/app.css';
import '../../../web/src/shell/styles/spatial.css';
import '../../../web/src/features/team/styles/board.css';
import type { TeamThreadEvent } from '../../../web/src/types/team';
import { BoardTurnDetail } from '../../../web/src/features/team/BoardTurnDetail';
import { publicAttempt } from '../../../web/src/features/team/board-reading';
import { BoardReading } from '../../../web/src/features/team/BoardReading';
import type { OpenUIBoard } from '../../../web/src/features/team/board-reading';
import type { BoardRound } from '../../../web/src/features/team/board';

const root = createRoot(document.getElementById('root')!);
const actions: unknown[] = [];

const store = { doc: null as unknown, revision: 0 };
Object.assign(window, { piApi: {
  async teamBoardWhiteboard() { return structuredClone(store); },
  async teamBoardSaveWhiteboard(threadId: string, id: string, revision: number, doc: unknown) {
    if (threadId !== 'fixture' || id !== 'answer' || revision !== store.revision) throw new Error('Bad write');
    store.doc = structuredClone(doc);
    return ++store.revision;
  },
  async teamSettings() { return { boardAutoDraw: false }; },
  async models() { return { enabled: [], models: [] }; },
  async conversationTitleSettings() { return {}; },
}, store });

function show(scene: OpenUIBoard, preview = false, streaming = false, attachment = false, local = '', live = false) {
  const readingLog = [{ kind: 'diagram', at: 1, alt: scene.alt, phase: 'final', model: 'Fixture', outcome: streaming ? 'pending' : 'applied', ids: ['answer'], scene }];
  const round = {
    id: 'test', turnId: 'answer', prompt: scene.alt, source: local || '原文', status: 'answered',
    userImages: attachment ? [{ assetId: 'logo' }] : [],
    attempts: [publicAttempt({ id: 'answer', createdAt: 1, kind: 'agent_turn', content: local || '原文', resolved: !live, payload: local ? { boardPresentation: live ? readingLog[0] : null } : { readingLog } } as TeamThreadEvent)],
  } as BoardRound;
  root.render(<div className="spatial-shell" style={{ display: 'block', padding: 20, height: '100vh', overflow: 'auto' }}>
    {preview ? <div style={{ height: 388 }}><BoardReading round={round} preview live={live} onCardAction={action => actions.push(action)} /></div> :
      <BoardTurnDetail title={round.prompt} initialView="diagram" round={round} threadId="fixture" live={live}
        explicitFiles={[]} extractedPaths={[]} images={attachment ? { logo: '/assets/pi-mark.svg' } : {}} onSelect={() => {}} onRemoveFile={async () => {}}
        onOpenFile={file => actions.push(file)} onCardAction={action => actions.push(action)}
        close={() => {}} onRegenerate={() => actions.push('regenerate')} />}
  </div>);
}
Object.assign(window, { show, actions });

// Keep the same mounted reading while individual Durable snapshots arrive.
function execution(payload: TeamThreadEvent['payload'], live: boolean, preview = true) {
  const round = {
    id: 'motion', turnId: 'run', prompt: '校验检索逻辑', source: '', status: live ? 'working' : 'answered',
    attempts: [publicAttempt({ id: 'run', createdAt: 1, kind: 'agent_turn', content: '', resolved: !live, payload } as TeamThreadEvent)],
  } as BoardRound;
  root.render(<div className="spatial-shell" style={{ display: 'block', padding: 20, height: '100vh', overflow: 'auto' }}>
    <BoardReading round={round} live={live} preview={preview} />
  </div>);
}
Object.assign(window, { execution });

// Deliberately no user_message or agent_turn. Plans can arrive before the first answer.
async function reviewPlan(withAnswer = false) {
  const { BoardView } = await import('../../../web/src/features/team/BoardView');
  const { ToastProvider } = await import('../../../web/src/shared/ui/Toast');
  const title = '为接口添加缓存和过期检查';
  const detail = {
    thread: { id: 'review', title, displayState: 'needs_you', internalSubstate: 'awaiting_plan' },
    children: [],
    events: [
      ...(withAnswer ? [
        { id: 'q', kind: 'user_message', content: title, resolved: true, payload: {} },
        { id: 'a', kind: 'agent_turn', content: '先实现缓存，再检查过期行为。', resolved: true, payload: { userEventId: 'q' } },
      ] : []),
      { id: 'proposal', kind: 'plan_proposal', content: '待确认', resolved: false, payload: { nodes: [
        { key: 'store', title: '添加缓存层', description: '按请求地址保存响应和过期时间。' },
        { key: 'checks', title: '验证过期策略', description: '检查过期前后两次读取的结果。', dependsOnKeys: ['store'] },
      ] } },
    ],
  } as import('../../../web/src/types/team').TeamThreadDetail;
  const unexpected = async () => { throw new Error('Unexpected execution'); };
  root.render(<ToastProvider><div className="spatial-shell" style={{ display: 'flex', height: '100vh' }}>
    <BoardView key={String(withAnswer)} detail={detail} busy={false} diff={null} modelPicker={null}
      onApprovePlan={unexpected} onResolvePermission={unexpected} onRetry={unexpected} onSendFeedback={unexpected}
      onOpenChat={unexpected} onOpenDiff={unexpected} onOpenChildThread={unexpected} onDecide={unexpected} />
  </div></ToastProvider>);
}
Object.assign(window, { reviewPlan });
