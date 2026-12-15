import { useEffect, useRef, useState } from 'react';
import type { AppFoundation } from './useAppFoundation';
import type { ConversationController } from './useConversationController';
import type { HostsView, MobileView, PluginWorkspaceSection } from '../layout/app-shell-config';
import type { PlansView } from '../layout/app-shell-config';
import {
  parseSavedNavigation,
  resolveTeamRouteForWorkspaces,
  writeCachedNavigation,
} from '../layout/navigation-persistence';
import { worktreeLayoutOwner } from '../session/session-layout';
import { errorText } from '../../shared/lib/error-text';

export type NavigationSubViews = {
  pluginSection: PluginWorkspaceSection;
  setPluginSection: (next: PluginWorkspaceSection) => void;
  plansView: PlansView;
  setPlansView: (next: PlansView) => void;
  hostsView: HostsView;
  setHostsView: (next: HostsView) => void;
  mobileView: MobileView;
  setMobileView: (next: MobileView) => void;
};

function sameTeamRoute(a: AppFoundation['teamRoute'], b: AppFoundation['teamRoute']): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function useSessionNavigation(
  foundation: AppFoundation,
  conversation: ConversationController,
  subViews: NavigationSubViews,
) {
  const latest = useRef({ foundation, conversation, subViews });
  latest.current = { foundation, conversation, subViews };
  const [ready, setReady] = useState(false);
  const interactedRef = useRef(false);
  const savedPromiseRef = useRef<Promise<unknown> | null>(null);
  const canRestore = foundation.workspacesLoaded && foundation.composerPersistenceReady;

  // Phase 1: Start reading persisted navigation immediately on mount (before
  // workspaces or composer drafts finish) so first-time cold boots without a
  // localStorage mirror switch section/subview before any heavy session load.
  useEffect(() => {
    let cancelled = false;
    const onInteraction = () => {
      interactedRef.current = true;
    };
    window.addEventListener('pointerdown', onInteraction, true);
    window.addEventListener('keydown', onInteraction, true);

    const request = Promise.resolve(window.piApi.readLayout?.('studio', 'navigation'));
    savedPromiseRef.current = request;

    void request
      .then((saved) => {
        if (cancelled || interactedRef.current || !saved || typeof saved !== 'object') return;
        const parsed = parseSavedNavigation(saved);
        const { foundation: f, subViews: v } = latest.current;
        if (parsed.pluginSection && parsed.pluginSection !== v.pluginSection) {
          v.setPluginSection(parsed.pluginSection);
        }
        if (parsed.plansView && parsed.plansView !== v.plansView) {
          v.setPlansView(parsed.plansView);
        }
        if (parsed.hostsView && parsed.hostsView !== v.hostsView) {
          v.setHostsView(parsed.hostsView);
        }
        if (parsed.mobileView && parsed.mobileView !== v.mobileView) {
          v.setMobileView(parsed.mobileView);
        }
        if (parsed.teamRoute && !sameTeamRoute(parsed.teamRoute, f.teamRoute)) {
          f.setTeamRoute(parsed.teamRoute);
        }
        if (parsed.section && parsed.section !== f.section) {
          f.setSection(parsed.section);
        }
        writeCachedNavigation({
          section: parsed.section ?? f.section,
          teamRoute: parsed.teamRoute ?? f.teamRoute,
          pluginSection: parsed.pluginSection ?? v.pluginSection,
          plansView: parsed.plansView ?? v.plansView,
          hostsView: parsed.hostsView ?? v.hostsView,
          mobileView: parsed.mobileView ?? v.mobileView,
        });
      })
      .catch(() => {
        // Phase 2 reports any readLayout error consistently.
      });

    return () => {
      cancelled = true;
      window.removeEventListener('pointerdown', onInteraction, true);
      window.removeEventListener('keydown', onInteraction, true);
    };
  }, []);

  // Phase 2: Reconcile workspace-dependent targets (conversation session,
  // worktree, temporary chat, and deleted-project fallback for Team routes).
  useEffect(() => {
    if (!canRestore) return;
    let cancelled = false;
    async function restore() {
      const saved = await (savedPromiseRef.current ?? window.piApi.readLayout?.('studio', 'navigation'));
      if (cancelled || interactedRef.current) return;
      const { foundation: f, conversation: c } = latest.current;
      const parsed = parseSavedNavigation(saved);

      const candidateTeamRoute = parsed.teamRoute ?? f.teamRoute;
      const reconciledTeamRoute = resolveTeamRouteForWorkspaces(candidateTeamRoute, f.workspaces);
      if (!sameTeamRoute(reconciledTeamRoute, f.teamRoute)) {
        f.setTeamRoute(reconciledTeamRoute);
      }

      if (!saved || typeof saved !== 'object') return;

      const cwd = parsed.cwd ?? '';
      const workspace = f.workspaces.find((row) => row.cwd === cwd);
      if (workspace && parsed.worktree && parsed.worktree !== worktreeLayoutOwner(cwd, workspace.worktree)) {
        await c.openWorktree(cwd);
      } else if (parsed.sessionId) {
        await c.openSession({ id: parsed.sessionId }, false, false);
      } else if (cwd && f.workspaces.some((row) => row.cwd === cwd)) {
        c.selectDraftWorkspace(cwd, false);
      }
      if (cancelled || interactedRef.current) return;

      if (parsed.temporaryId) {
        const id = parsed.temporaryId;
        const rows = await window.piApi.temporaryHistory();
        if (cancelled || interactedRef.current) return;
        if (rows?.some((row) => row.id === id)) f.temporary.open(id);
        else if (await window.piApi.readLayout?.('temporary:' + id, 'center')) {
          if (cancelled || interactedRef.current) return;
          f.temporary.resumeDraft(id);
        }
      }
    }
    void restore()
      .catch((cause) => {
        if (!cancelled) latest.current.foundation.setError(errorText(cause));
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [canRestore]);

  const { section, workspace, session, teamRoute, temporary } = foundation;
  const { pluginSection, plansView, hostsView, mobileView } = subViews;
  const sessionId = session?.id;
  const worktree = workspace
    ? worktreeLayoutOwner(workspace, foundation.workspaces.find((row) => row.cwd === workspace)?.worktree)
    : undefined;

  useEffect(() => {
    if (!ready) return;
    writeCachedNavigation({
      section,
      teamRoute,
      pluginSection,
      plansView,
      hostsView,
      mobileView,
    });
    void window.piApi
      .writeLayout?.('studio', 'navigation', {
        section,
        cwd: workspace,
        sessionId,
        worktree,
        teamRoute,
        temporaryId: temporary.activeId,
        pluginSection,
        plansView,
        hostsView,
        mobileView,
      })
      .catch((cause) => latest.current.foundation.setError(errorText(cause)));
  }, [
    ready,
    section,
    workspace,
    sessionId,
    worktree,
    teamRoute,
    temporary.activeId,
    pluginSection,
    plansView,
    hostsView,
    mobileView,
  ]);

  return ready;
}
