import type { PlanRun, PlanSchedule } from '../../types/plans';
import { addPickerDays, parseIsoDay } from '../../shared/ui/date-picker';

export const weekdayNames = ['日', '一', '二', '三', '四', '五', '六'];
export const workingDays = [1, 2, 3, 4, 5];
export const runStatus: Record<PlanRun['status'], string> = {
  queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败', cancelled: '已停止', needs_review: '待核对',
};

export function localZone() { return Intl.DateTimeFormat().resolvedOptions().timeZone; }

export function mondayOf(day: string) {
  return addPickerDays(day, -((parseIsoDay(day)!.getDay() + 6) % 7));
}

export function weekDays(monday: string) {
  return Array.from({ length: 7 }, (_, index) => addPickerDays(monday, index));
}

export function scheduleLabel(rule: PlanSchedule) {
  if (rule.kind === 'once') return `${rule.date} · ${rule.time} · 单次`;
  if (rule.kind === 'interval') return rule.minutes % 60 === 0 ? `每隔 ${rule.minutes / 60} 小时` : `每隔 ${rule.minutes} 分钟`;
  if (rule.kind === 'daily') return `每天 · ${rule.time}`;
  if (rule.kind === 'monthly') return `每月${rule.day === 'last' ? '最后一天' : ` ${rule.day} 日`} · ${rule.time}`;
  if (rule.days.join(',') === workingDays.join(',')) return `工作日 · ${rule.time}`;
  return `每周${[1, 2, 3, 4, 5, 6, 0].filter(d => rule.days.includes(d)).map(d => weekdayNames[d]).join('、')} · ${rule.time}`;
}

export function scheduleHeroParts(rule: PlanSchedule): { primary: string; suffix: string } {
  if (rule.kind === 'interval') {
    const primary = rule.minutes % 60 === 0 ? `${rule.minutes / 60}h` : `${rule.minutes}m`;
    return { primary, suffix: '/ 周期循环' };
  }
  const time = rule.time || '09:00';
  if (rule.kind === 'once') return { primary: time, suffix: `/ 单次 · ${rule.date}` };
  if (rule.kind === 'daily') return { primary: time, suffix: '/ 每天' };
  if (rule.kind === 'monthly') {
    return { primary: time, suffix: rule.day === 'last' ? '/ 每月最后一天' : `/ 每月 ${rule.day} 日` };
  }
  if (rule.days.join(',') === workingDays.join(',')) return { primary: time, suffix: '/ 工作日' };
  const daysText = [1, 2, 3, 4, 5, 6, 0]
    .filter((d) => rule.days.includes(d))
    .map((d) => weekdayNames[d])
    .join('、');
  return { primary: time, suffix: `/ 每周${daysText}` };
}

export type ScheduleMatrixCell = {
  label: string;
  value: string;
};

/** 5-column cron-style visual matrix (Minute / Hour / Day / Month / Weekday) derived from PlanSchedule. */
export function scheduleMatrix(rule: PlanSchedule): ScheduleMatrixCell[] {
  if (rule.kind === 'interval') {
    const isHours = rule.minutes >= 60 && rule.minutes % 60 === 0;
    return [
      { label: '分钟', value: isHours ? '0' : `*/${rule.minutes}` },
      { label: '小时', value: isHours ? `*/${rule.minutes / 60}` : '*' },
      { label: '日期', value: '*' },
      { label: '月份', value: '*' },
      { label: '星期', value: '*' },
    ];
  }
  const [hour = '00', minute = '00'] = (rule.time || '09:00').split(':');
  if (rule.kind === 'once') {
    const [, month = '*', day = '*'] = (rule.date || '').split('-');
    return [
      { label: '分钟', value: minute },
      { label: '小时', value: hour },
      { label: '日期', value: day },
      { label: '月份', value: month },
      { label: '星期', value: '单次' },
    ];
  }
  if (rule.kind === 'daily') {
    return [
      { label: '分钟', value: minute },
      { label: '小时', value: hour },
      { label: '日期', value: '*' },
      { label: '月份', value: '*' },
      { label: '星期', value: '*' },
    ];
  }
  if (rule.kind === 'monthly') {
    return [
      { label: '分钟', value: minute },
      { label: '小时', value: hour },
      { label: '日期', value: rule.day === 'last' ? '月末' : String(rule.day) },
      { label: '月份', value: '*' },
      { label: '星期', value: '*' },
    ];
  }
  const ordered = [1, 2, 3, 4, 5, 6, 0].filter((d) => rule.days.includes(d));
  const weekdayText = ordered.join(',') === workingDays.join(',')
    ? '1–5'
    : ordered.map((d) => (d === 0 ? '日' : weekdayNames[d])).join(',');
  return [
    { label: '分钟', value: minute },
    { label: '小时', value: hour },
    { label: '日期', value: '*' },
    { label: '月份', value: '*' },
    { label: '星期', value: weekdayText || '*' },
  ];
}

export function scheduleCompactExpr(rule: PlanSchedule): string {
  const cells = scheduleMatrix(rule);
  return cells.map((cell) => cell.value).join('  ');
}

/** Deterministic local projection of up to `count` upcoming run timestamps starting from `firstAt`. */
export function computeUpcomingRuns(
  rule: PlanSchedule,
  firstAt: number | null,
  count = 5,
): number[] {
  if (firstAt == null || !Number.isFinite(firstAt) || count <= 0) return [];
  const endCutoff = rule.endDate
    ? (() => {
        const parsed = parseIsoDay(rule.endDate);
        if (!parsed) return null;
        parsed.setHours(23, 59, 59, 999);
        return parsed.getTime();
      })()
    : null;

  const runs: number[] = [];
  if (endCutoff !== null && firstAt > endCutoff) return runs;
  runs.push(firstAt);

  if (rule.kind === 'once' || count === 1) return runs;

  if (rule.kind === 'interval') {
    const stepMs = Math.max(1, rule.minutes) * 60_000;
    let cursor = firstAt;
    while (runs.length < count) {
      cursor += stepMs;
      if (endCutoff !== null && cursor > endCutoff) break;
      runs.push(cursor);
    }
    return runs;
  }

  const [hStr = '9', mStr = '0'] = (rule.time || '09:00').split(':');
  const hours = Number(hStr) || 0;
  const minutes = Number(mStr) || 0;

  if (rule.kind === 'daily') {
    const cursor = new Date(firstAt);
    while (runs.length < count) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(hours, minutes, 0, 0);
      const ts = cursor.getTime();
      if (endCutoff !== null && ts > endCutoff) break;
      runs.push(ts);
    }
    return runs;
  }

  if (rule.kind === 'weekly') {
    const allowed = new Set(rule.days);
    if (allowed.size === 0) return runs;
    const cursor = new Date(firstAt);
    let guard = 0;
    while (runs.length < count && guard < 400) {
      guard += 1;
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(hours, minutes, 0, 0);
      if (!allowed.has(cursor.getDay())) continue;
      const ts = cursor.getTime();
      if (endCutoff !== null && ts > endCutoff) break;
      runs.push(ts);
    }
    return runs;
  }

  if (rule.kind === 'monthly') {
    const base = new Date(firstAt);
    let year = base.getFullYear();
    let month = base.getMonth();
    let guard = 0;
    while (runs.length < count && guard < 36) {
      guard += 1;
      month += 1;
      if (month > 11) {
        month = 0;
        year += 1;
      }
      const lastDay = new Date(year, month + 1, 0).getDate();
      const targetDay = rule.day === 'last' ? lastDay : Math.min(Math.max(1, rule.day), lastDay);
      const candidate = new Date(year, month, targetDay, hours, minutes, 0, 0);
      const ts = candidate.getTime();
      if (endCutoff !== null && ts > endCutoff) break;
      runs.push(ts);
    }
    return runs;
  }

  return runs;
}

export function formatRelativeCountdown(targetAt: number, now = Date.now()): string {
  const diffMs = targetAt - now;
  if (diffMs <= 60_000) return diffMs <= 0 ? '即将执行' : '1 分钟内';
  const totalMin = Math.round(diffMs / 60_000);
  if (totalMin < 60) return `${totalMin} 分钟后`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours < 24) return mins > 0 ? `${hours} 小时 ${mins} 分后` : `${hours} 小时后`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} 天 ${remHours} 小时后` : `${days} 天后`;
}

export function formatFullRunDate(at: number): string {
  const d = new Date(at);
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const wk = weekdayNames[d.getDay()];
  return `${month}月${day}日 周${wk} · ${timeLabel(at)}`;
}

const formatTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function timeLabel(at: number) { return formatTime.format(at); }
export function dayLabel(at: number, now = new Date()) {
  const date = new Date(at);
  if (date.toDateString() === now.toDateString()) return '今天';
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return '明天';
  return date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
export function stamp(at: number) { return `${dayLabel(at)} ${timeLabel(at)}`; }
