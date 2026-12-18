import { useEffect, useState } from 'react';
import type { PlanSchedule, StudioPlan } from '../../types/plans';
import {
  customIconBadgeSrc,
  type IconBadgePreset,
  type IconBadgeValue,
} from '../../shared/ui/IconBadge';
import briefingIcon from './assets/icons/briefing.webp';
import codeAuditIcon from './assets/icons/code-audit.webp';
import backupIcon from './assets/icons/backup.webp';
import monitorIcon from './assets/icons/monitor.webp';
import analyticsIcon from './assets/icons/analytics.webp';
import notifyIcon from './assets/icons/notify.webp';

export const PLAN_ICON_PRESETS: readonly IconBadgePreset[] = [
  { id: 'briefing', label: '资讯简报', src: briefingIcon },
  { id: 'code-audit', label: '代码巡检', src: codeAuditIcon },
  { id: 'backup', label: '数据备份', src: backupIcon },
  { id: 'monitor', label: '监控告警', src: monitorIcon },
  { id: 'analytics', label: '研报分析', src: analyticsIcon },
  { id: 'notify', label: '消息推送', src: notifyIcon },
];

const STORAGE_KEY = 'pi-studio:plan-icons:v1';
const CHANGE_EVENT = 'pi-studio:plan-icons-changed';
const MANAGED_PLAN_ICON_PREFIX = 'pi-media://plan-icon/';

export function isManagedPlanIconUrl(value: string | undefined | null): value is string {
  return typeof value === 'string' && value.startsWith(MANAGED_PLAN_ICON_PREFIX);
}

export async function removeManagedPlanIcon(url: string | undefined | null): Promise<void> {
  if (!isManagedPlanIconUrl(url)) return;
  try {
    await window.piApi?.planRemoveIcon?.(url);
  } catch {
    // Best-effort cleanup; never block user actions.
  }
}

function readIconMap(): Record<string, IconBadgeValue> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, IconBadgeValue>) : {};
  } catch {
    return {};
  }
}

function writeIconMap(next: Record<string, IconBadgeValue>) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

export function getPlanIcon(planId: string | undefined): IconBadgeValue | null {
  if (!planId) return null;
  return readIconMap()[planId] || null;
}

export function setPlanIcon(planId: string, value: IconBadgeValue | null) {
  if (!planId) return;
  const map = readIconMap();
  if (!value) {
    delete map[planId];
  } else {
    map[planId] = value;
  }
  writeIconMap(map);
}

export async function deletePlanIcon(planId: string): Promise<void> {
  if (!planId) return;
  const existing = getPlanIcon(planId);
  setPlanIcon(planId, null);
  const existingUrl = customIconBadgeSrc(existing);
  if (isManagedPlanIconUrl(existingUrl)) {
    await removeManagedPlanIcon(existingUrl);
  }
}

export function usePlanIconMap(): Record<string, IconBadgeValue> {
  const [map, setMap] = useState<Record<string, IconBadgeValue>>(() => readIconMap());

  useEffect(() => {
    const sync = () => setMap(readIconMap());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return map;
}

/** Custom badges keep their chosen palette. Automatic icons follow the app accent. */
export function defaultPlanBadgeFallback(plan: Pick<StudioPlan, 'name' | 'schedule'>) {
  return { icon: planGlyph(plan.name, plan.schedule?.kind), color: 'accent' as const };
}

function planGlyph(name: string, kind: PlanSchedule['kind'] | undefined) {
  const lower = (name || '').toLowerCase();
  if (/简报|新闻|早报|晨报|热搜|资讯|news|brief/.test(lower)) return 'Newspaper';
  if (/代码|仓库|提交|审阅|pr|git|code|repo/.test(lower)) return 'Code';
  if (/备份|归档|backup/.test(lower)) return 'DatabaseBackup';
  if (/同步|sync/.test(lower)) return 'RefreshCw';
  if (/监控|巡检|告警|健康|追踪|monitor|alert|health/.test(lower)) return 'Activity';
  if (/分析|研报|报表|统计|周报|月报|report|chart/.test(lower)) return 'ChartBarIncreasing';
  if (/提醒|通知|推送|notify/.test(lower)) return 'BellRing';
  if (/邮件|收件|mail/.test(lower)) return 'Mail';
  if (kind === 'interval') return 'Repeat';
  if (kind === 'daily') return 'Sun';
  if (kind === 'weekly') return 'CalendarRange';
  if (kind === 'monthly') return 'CalendarCheck';
  return 'Sparkles';
}
