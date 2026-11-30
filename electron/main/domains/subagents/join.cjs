// A model tool stays open while its conversation-owned reporters run. A real
// supervision question is the only reason to hand control back to the model early.
async function joinBackgroundReports(api, context, token, receipts) {
  const { withAbortSignal } = await import('@earendil-works/chord/context');
  const rows = new Map(receipts.map(item => [String(item.reporterTaskId), item]));
  const children = new Set(receipts.map(item => Number(item.conversationId)));
  const turns = new Set(receipts.map(item => item.turnId));
  const questions = registry => Object.values(registry.supervisorRequests || {}).filter(item =>
    children.has(item.childConversationId) && (!item.turnId || turns.has(item.turnId)));

  while (true) {
    const watch = await api.watchDoc(token, api.conversationId, context);
    if (!watch) throw new Error('子智能体登记已不存在');
    const controller = new AbortController();
    const signal = context.abortSignal ? AbortSignal.any([context.abortSignal, controller.signal]) : controller.signal;
    const waiting = withAbortSignal(signal, context);
    try {
      const batch = [...rows.values()];
      const finished = Promise.all(batch.map(async item => {
        const id = Number(item.reporterTaskId);
        try {
          return await api.waitForTask(id, waiting);
        } catch (error) {
          if (signal.aborted || await api.getTask(id, context)) throw error;
          return undefined; // Inspector deletion can remove a reporter during a wait.
        }
      }));
      const decisionNeeded = new Promise((resolve, reject) => {
        const check = registry => {
          if (questions(registry).some(item => item.status === 'pending')) resolve();
        };
        check(watch.value);
        watch.start(call => {
          if (call.kind === 'failed') reject(call.error);
          else if (call.retired) reject(new Error('子智能体登记已不存在'));
          else check(call.value);
        });
      });
      const settled = await Promise.race([finished, decisionNeeded]);
      const state = await api.snapshot(token, api.conversationId, context);
      if (!state) throw new Error('子智能体登记已不存在');
      const related = questions(state);
      const pending = related.filter(item => item.status === 'pending');
      // A reply from the inspector may have won the race with the parent model.
      // Include the resulting reporter in the original wait as well.
      for (const question of related) {
        const id = String(question.reporterTaskId);
        if (question.status === 'replied' && question.reporterTaskId && !rows.has(id)) {
          rows.set(id, { name: question.childName, conversationId: String(question.childConversationId),
            reporterTaskId: id, turnId: question.turnId, status: 'queued' });
        }
      }
      if (!pending.length && (!settled || rows.size !== batch.length)) continue;

      const byId = new Map(Object.values(state.reporters).map(row => [String(row.taskId), row]));
      const reports = await Promise.all(batch.map(async (item, index) => {
        const record = byId.get(item.reporterTaskId);
        const task = settled ? settled[index] : await api.getTask(Number(item.reporterTaskId), context);
        const outcome = task?.state?.outcome;
        let status = record?.status || item.status;
        if (!task) status = 'failed';
        else if (outcome?.status === 'completed') status = outcome.result?.status || (record?.active === false ? record.status : 'completed');
        else if (outcome) status = outcome.status === 'aborted' ? 'stopped' : 'failed';
        const report = outcome?.result?.report || record?.report || outcome?.error?.message || '';
        const warning = outcome?.result?.warning || '';
        return { ...item, status, report, ...(warning ? { warning } : {}) };
      }));
      return { reports, pending };
    } finally {
      controller.abort();
      await watch.stop();
    }
  }
}

module.exports = { joinBackgroundReports };
