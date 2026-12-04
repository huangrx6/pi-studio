import type { TeamTask } from '../../types/team';

type TaskProgress = {
  tab: 'live' | 'diff';
  title: string;
  description: string;
};

export function getTaskProgress(task: TeamTask, hasAssignee: boolean, pendingRoomDecision: boolean): TaskProgress {
  switch (task.status) {
    case 'queued':
      return task.blockedByOpenIds.length
        ? { tab: 'live', title: '等待前置任务', description: '前置任务处理完成后，这项任务会自动进入调度。' }
        : { tab: 'live', title: '等待调度', description: '调度器会在执行条件满足后自动启动任务。' };
    case 'in_progress':
      return { tab: 'live', title: '正在执行', description: '在执行实况中查看成员输出和执行指令。' };
    case 'auto_reviewing':
      return { tab: 'live', title: '正在自动审查', description: '审查结束后，可在工作台查看结果。' };
    case 'in_review':
      return { tab: 'diff', title: '待验收', description: '检查代码变更和验证结果，确认后选择交付方式。' };
    case 'changes_requested':
      return { tab: 'diff', title: '需要修改', description: '查看审查反馈，确认修复要求后继续执行。' };
    case 'done':
      return { tab: 'diff', title: '已完成', description: '可以回看最后一轮变更和执行记录。' };
    case 'cancelled':
      return { tab: 'live', title: '已取消', description: '可以查看此前的执行记录。' };
    case 'blocked':
      return pendingRoomDecision
        ? { tab: 'live', title: '等待人工决定', description: '回到项目群聊处理待决事项，再继续任务。' }
        : { tab: 'live', title: '任务受阻', description: task.lastError ? '' : '查看任务详情和执行实况，处理阻塞后再派发。' };
    case 'planning':
    case 'backlog':
      if (!hasAssignee) {
        return { tab: 'live', title: '待指派', description: '打开任务详情，为任务选择一名 AI 成员。' };
      }
      if (task.blockedByOpenIds.length) {
        return { tab: 'live', title: '存在前置任务', description: '可以先加入队列，等前置任务处理完成后再自动启动。' };
      }
      if (task.requirePlanApproval) {
        return { tab: 'live', title: '待派发规划', description: '先让成员生成计划，再由你审批。' };
      }
      return { tab: 'live', title: '待派发', description: '确认要求后，派发给已指派的成员。' };
  }
}
