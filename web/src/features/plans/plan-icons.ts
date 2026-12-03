import { useEffect, useState } from 'react';
import type { PlanSchedule, StudioPlan } from '../../types/plans';
import {
  customIconBadgeSrc,
  type IconBadgeColor,
  type IconBadgePreset,
  type IconBadgeValue,
} from '../../shared/ui/IconBadge';
import briefingIcon from './assets/icons/briefing.webp';
import codeAuditIcon from './assets/icons/code-audit.webp';
import backupIcon from './assets/icons/backup.webp';
import monitorIcon from './assets/icons/monitor.webp';
import analyticsIcon from './assets/icons/analytics.webp';
import notifyIcon from './assets/icons/notify.webp';
import popBriefingDark from './assets/icons/pop-briefing-dark.webp';
import popBriefingLight from './assets/icons/pop-briefing-light.webp';
import popCodeAuditDark from './assets/icons/pop-code-audit-dark.webp';
import popCodeAuditLight from './assets/icons/pop-code-audit-light.webp';
import popBackupDark from './assets/icons/pop-backup-dark.webp';
import popBackupLight from './assets/icons/pop-backup-light.webp';
import popMonitorDark from './assets/icons/pop-monitor-dark.webp';
import popMonitorLight from './assets/icons/pop-monitor-light.webp';
import popAnalyticsDark from './assets/icons/pop-analytics-dark.webp';
import popAnalyticsLight from './assets/icons/pop-analytics-light.webp';
import popNotifyDark from './assets/icons/pop-notify-dark.webp';
import popNotifyLight from './assets/icons/pop-notify-light.webp';

export const PLAN_ICON_PRESETS: readonly IconBadgePreset[] = [
  { id: 'briefing', label: '资讯简报', src: briefingIcon, popDarkSrc: popBriefingDark, popLightSrc: popBriefingLight },
  { id: 'code-audit', label: '代码巡检', src: codeAuditIcon, popDarkSrc: popCodeAuditDark, popLightSrc: popCodeAuditLight },
  { id: 'backup', label: '数据备份', src: backupIcon, popDarkSrc: popBackupDark, popLightSrc: popBackupLight },
  { id: 'monitor', label: '监控告警', src: monitorIcon, popDarkSrc: popMonitorDark, popLightSrc: popMonitorLight },
  { id: 'analytics', label: '研报分析', src: analyticsIcon, popDarkSrc: popAnalyticsDark, popLightSrc: popAnalyticsLight },
  { id: 'notify', label: '消息推送', src: notifyIcon, popDarkSrc: popNotifyDark, popLightSrc: popNotifyLight },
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

/** Smart default Lucide icon & color when user hasn't picked a custom icon yet. */
export function defaultPlanBadgeFallback(
  plan: Pick<StudioPlan, 'name' | 'schedule'>,
): { icon: string; color: IconBadgeColor } {
  const lower = (plan.name || '').toLowerCase();
  if (/简报|新闻|早报|热搜|资讯|news|brief/.test(lower)) return { icon: 'Newspaper', color: 'ocean' };
  if (/代码|仓库|提交|审阅|pr|git|code|repo/.test(lower)) return { icon: 'Code', color: 'teal' };
  if (/备份|同步|归档|backup|sync/.test(lower)) return { icon: 'DatabaseBackup', color: 'emerald' };
  if (/监控|巡检|告警|健康|monitor|alert|health/.test(lower)) return { icon: 'Activity', color: 'amber' };
  if (/分析|研报|报表|统计|周报|月报|report|chart/.test(lower)) return { icon: 'ChartBarIncreasing', color: 'violet' };
  if (/提醒|通知|推送|邮件|消息|notify|mail/.test(lower)) return { icon: 'BellRing', color: 'rose' };

  return fallbackByScheduleKind(plan.schedule?.kind);
}

export function fallbackByScheduleKind(
  kind: PlanSchedule['kind'] | undefined,
): { icon: string; color: IconBadgeColor } {
  if (kind === 'interval') return { icon: 'Repeat', color: 'teal' };
  if (kind === 'daily') return { icon: 'Sun', color: 'amber' };
  if (kind === 'weekly') return { icon: 'CalendarRange', color: 'ocean' };
  if (kind === 'monthly') return { icon: 'CalendarCheck', color: 'violet' };
  return { icon: 'Sparkles', color: 'accent' };
}
