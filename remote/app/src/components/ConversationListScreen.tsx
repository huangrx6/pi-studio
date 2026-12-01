import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import {
  ArrowUpRight,
  ChevronRight,
  FolderGit2,
  Laptop,
  MessageSquare,
  Palette,
  Pin,
  Plus,
  Search,
  ShieldAlert,
  WifiOff,
  X,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  cardShadowStyle,
  ThemeArt,
  ThemeBackdrop,
  type AppTheme,
} from '../theme';
import type { ConnectionPhase, ConversationSummary, PairedHostRecord } from '../types';

interface ConversationListScreenProps {
  theme: AppTheme;
  host: PairedHostRecord;
  phase: ConnectionPhase;
  phaseDetail?: string;
  items: ConversationSummary[];
  loading: boolean;
  canWrite: boolean;
  pendingApprovalCount: number;
  onRefresh: () => void;
  onReconnect: () => void;
  onSelectConversation: (conv: ConversationSummary) => void;
  onOpenNewConversation: () => void;
  onOpenHostSheet: () => void;
  onOpenThemeGallery: () => void;
  onOpenApprovals: () => void;
}

const PHASE_LABEL: Record<ConnectionPhase, string> = {
  idle: '未连接',
  connecting: '正在连接中继…',
  waiting_host: '桌面端当前离线',
  handshaking: '正在 Noise 端到端握手…',
  online: '已加密连接',
  reconnecting: '正在自动重连…',
  replaced: '连接已被另一端接管',
  revoked: '此设备授权已被撤销',
  error: '连接异常',
};

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function timeGreeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 18) return '下午好';
  return '晚上好';
}

export function ConversationListScreen({
  theme,
  host,
  phase,
  phaseDetail,
  items,
  loading,
  canWrite,
  pendingApprovalCount,
  onRefresh,
  onReconnect,
  onSelectConversation,
  onOpenNewConversation,
  onOpenHostSheet,
  onOpenThemeGallery,
  onOpenApprovals,
}: ConversationListScreenProps) {
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const [query, setQuery] = useState('');
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const shadow = cardShadowStyle(theme);

  useEffect(() => {
    // Always start cleanly at the top when returning to the home list.
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, []);

  useEffect(() => {
    if (!loading && pullRefreshing) {
      setPullRefreshing(false);
    }
  }, [loading, pullRefreshing]);

  function handlePullRefresh() {
    setPullRefreshing(true);
    if (phase === 'online') onRefresh();
    else onReconnect();
    // Safety cap so spinner never gets stuck if offline
    setTimeout(() => setPullRefreshing(false), 1500);
  }

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? items.filter(
          (c) =>
            (c.title || '').toLowerCase().includes(q) ||
            (c.workspaceName || '').toLowerCase().includes(q)
        )
      : items;
    const map = new Map<string, ConversationSummary[]>();
    for (const item of filtered) {
      const key = item.workspaceName || item.cwd || '默认工作区';
      const list = map.get(key) || [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [items, query]);

  const runningConv = useMemo(() => items.find((i) => i.running) || null, [items]);
  const dotColor =
    phase === 'online'
      ? theme.ok
      : phase === 'revoked' || phase === 'error' || phase === 'replaced'
        ? theme.danger
        : theme.warn;

  return (
    <View style={[styles.screen, { backgroundColor: theme.canvas }]}>
      <ThemeBackdrop theme={theme} />

      <ScrollView
        key="conv-list-scroll"
        ref={scrollRef}
        style={styles.flex}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.scroll,
          {
            paddingTop: insets.top + 12,
            paddingBottom: insets.bottom + 102,
          },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={pullRefreshing}
            onRefresh={handlePullRefresh}
            tintColor={theme.text3}
          />
        }
      >
        {/* Top Greeting Header */}
        <View style={styles.heroHeader}>
          <View style={styles.brandRow}>
            <ThemeArt theme={theme} slot="assistantAvatar" size={40} />
            <View style={styles.brandTextCol}>
              <Text
                numberOfLines={1}
                style={[
                  styles.greetingTitle,
                  {
                    color: theme.text1,
                    fontWeight: theme.heroTitleWeight,
                    fontStyle: theme.heroTitleItalic ? 'italic' : 'normal',
                  },
                ]}
              >
                {timeGreeting()}，Pi Studio
              </Text>
              <View style={styles.hostSubRow}>
                <View style={[styles.dot, { backgroundColor: dotColor }]} />
                <Text numberOfLines={1} style={[styles.greetingSub, { color: theme.text2 }]}>
                  {host.hostName} · {PHASE_LABEL[phase]}
                </Text>
              </View>
            </View>
          </View>
        </View>

        {/* Connection Warning Banner */}
        {phase !== 'online' && (
          <View
            style={[
              styles.banner,
              {
                backgroundColor: phase === 'revoked' || phase === 'error' ? theme.dangerSoft : theme.warnSoft,
                borderColor: phase === 'revoked' || phase === 'error' ? theme.dangerBorder : theme.border,
                borderWidth: theme.borderWidth,
                borderRadius: Math.min(theme.cardRadius, 16),
              },
            ]}
          >
            <View style={styles.bannerLeft}>
              <WifiOff size={15} color={phase === 'revoked' || phase === 'error' ? theme.danger : theme.warn} />
              <Text
                numberOfLines={2}
                style={[
                  styles.bannerText,
                  { color: phase === 'revoked' || phase === 'error' ? theme.danger : theme.warn },
                ]}
              >
                {PHASE_LABEL[phase]}
                {phaseDetail ? ` · ${phaseDetail}` : ''}
              </Text>
            </View>
            <Pressable
              style={[
                styles.bannerBtn,
                { borderColor: phase === 'revoked' || phase === 'error' ? theme.danger : theme.warn },
              ]}
              onPress={onReconnect}
            >
              <Text
                style={[
                  styles.bannerBtnText,
                  { color: phase === 'revoked' || phase === 'error' ? theme.danger : theme.warn },
                ]}
              >
                重试
              </Text>
            </Pressable>
          </View>
        )}

        {/* Spotlight Card — shown only when a task is actively running */}
        {runningConv && (
          <Pressable
            style={({ pressed }) => [
              styles.heroCard,
              shadow,
              {
                backgroundColor: theme.heroCardBg,
                borderColor: theme.heroCardBorder,
                borderWidth: theme.borderWidth,
                borderRadius: theme.cardRadius,
                opacity: pressed ? 0.92 : 1,
              },
            ]}
            onPress={() => {
              void Haptics.selectionAsync();
              onSelectConversation(runningConv);
            }}
          >
            <View style={styles.heroCardTop}>
              <View style={[styles.heroBadge, { backgroundColor: theme.heroCardAccent }]}>
                <View style={[styles.dot, { backgroundColor: theme.heroCardAccentText }]} />
                <Text style={[styles.heroBadgeText, { color: theme.heroCardAccentText }]}>
                  正在执行
                </Text>
              </View>

              <View style={[styles.heroArrowBtn, { backgroundColor: theme.heroCardAccent }]}>
                <ArrowUpRight size={16} color={theme.heroCardAccentText} strokeWidth={2.4} />
              </View>
            </View>

            <Text
              numberOfLines={1}
              style={[
                styles.heroCardTitle,
                {
                  color: theme.heroCardText,
                  fontWeight: theme.heroTitleWeight,
                },
              ]}
            >
              {runningConv.title || '正在执行任务'}
            </Text>

            <Text numberOfLines={1} style={[styles.heroCardSub, { color: theme.heroCardSub }]}>
              {runningConv.workspaceName || '工作区'} · 点击实时查看输出
            </Text>
          </Pressable>
        )}

        {/* Highlight Approval Card (Bento Lavender / Paper Coral / etc.) */}
        {pendingApprovalCount > 0 && (
          <Pressable
            style={({ pressed }) => [
              styles.approvalCard,
              shadow,
              {
                backgroundColor: theme.approvalCardBg,
                borderColor: theme.approvalCardBorder,
                borderWidth: theme.borderWidth,
                borderRadius: theme.cardRadius,
                opacity: pressed ? 0.9 : 1,
              },
            ]}
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              onOpenApprovals();
            }}
          >
            <View style={styles.approvalLeft}>
              <ShieldAlert size={20} color={theme.approvalCardText} />
              <View style={styles.flex}>
                <Text style={[styles.approvalTitle, { color: theme.approvalCardText }]}>
                  {pendingApprovalCount} 项工具权限等待你确认
                </Text>
                <Text style={[styles.approvalSub, { color: theme.approvalCardText, opacity: 0.78 }]}>
                  点击查看完整命令并决定是否放行
                </Text>
              </View>
            </View>
            <ArrowUpRight size={18} color={theme.approvalCardText} />
          </Pressable>
        )}

        {/* Search Input + New Conversation Action */}
        <View style={styles.searchActionRow}>
          <View
            style={[
              styles.searchBox,
              {
                backgroundColor: theme.chrome,
                borderColor: theme.border,
                borderWidth: theme.borderWidth,
                borderRadius: Math.min(theme.cardRadius, 16),
              },
            ]}
          >
            <Search size={15} color={theme.text3} />
            <TextInput
              style={[styles.searchInput, { color: theme.text1 }]}
              placeholder="搜索会话标题或工作区…"
              placeholderTextColor={theme.text3}
              value={query}
              onChangeText={setQuery}
              returnKeyType="search"
            />
            {query ? (
              <Pressable onPress={() => setQuery('')} hitSlop={8}>
                <X size={15} color={theme.text3} />
              </Pressable>
            ) : null}
          </View>

          {canWrite && phase === 'online' && (
            <TouchableOpacity
              activeOpacity={0.72}
              style={[
                styles.newConvBtn,
                {
                  backgroundColor: theme.primaryBtn,
                  borderColor: theme.border,
                  borderWidth: theme.id === 'paper-pop' ? theme.borderWidth : 0,
                  borderRadius: Math.min(theme.cardRadius, 16),
                },
              ]}
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                onOpenNewConversation();
              }}
            >
              <Plus size={18} color={theme.onPrimaryBtn} strokeWidth={2.3} />
              <Text style={[styles.newConvBtnText, { color: theme.onPrimaryBtn }]}>新建</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Workspace Groups or Illustrated Empty State */}
        {grouped.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              shadow,
              {
                backgroundColor: theme.chrome,
                borderColor: theme.border,
                borderWidth: theme.borderWidth,
                borderRadius: theme.cardRadius,
              },
            ]}
          >
            <ThemeArt theme={theme} slot="emptyWorkspace" size={146} />
            <Text style={[styles.emptyTitle, { color: theme.text1 }]}>
              {phase !== 'online' ? '正在等待桌面端上线' : query ? '未找到匹配会话' : '开启你的远程工作流'}
            </Text>
            <Text style={[styles.emptyDesc, { color: theme.text2 }]}>
              {phase !== 'online'
                ? '保持电脑上的 Pi Studio 运行并启用远程控制，上线后将自动同步全部工作区。'
                : '下拉同步最新记录，或点击下方按钮在电脑工作区中发起一个新会话。'}
            </Text>
            {canWrite && phase === 'online' && !query && (
              <Pressable
                style={[
                  styles.emptyCta,
                  {
                    backgroundColor: theme.primaryBtn,
                    borderRadius: theme.buttonRadius,
                    borderWidth: theme.id === 'paper-pop' ? theme.borderWidth : 0,
                    borderColor: theme.border,
                  },
                ]}
                onPress={onOpenNewConversation}
              >
                <Plus size={16} color={theme.onPrimaryBtn} />
                <Text style={[styles.emptyCtaText, { color: theme.onPrimaryBtn }]}>新建会话</Text>
              </Pressable>
            )}
          </View>
        ) : (
          grouped.map(([workspace, list]) => (
            <View key={workspace} style={styles.wsGroup}>
              <View style={styles.wsHeader}>
                <FolderGit2 size={14} color={theme.text3} />
                <Text numberOfLines={1} style={[styles.wsTitle, { color: theme.text2 }]}>
                  {workspace}
                </Text>
                <View style={[styles.wsCountBadge, { backgroundColor: theme.subtle }]}>
                  <Text style={[styles.wsCount, { color: theme.text2 }]}>{list.length}</Text>
                </View>
              </View>

              <View
                style={[
                  styles.groupCard,
                  shadow,
                  {
                    backgroundColor: theme.chrome,
                    borderColor: theme.border,
                    borderWidth: theme.borderWidth,
                    borderRadius: theme.cardRadius,
                  },
                ]}
              >
                {list.map((conv, index) => (
                  <Pressable
                    key={conv.id}
                    style={({ pressed }) => [
                      styles.convRow,
                      index < list.length - 1 && { borderBottomWidth: 1, borderBottomColor: theme.divider },
                      pressed && { backgroundColor: theme.subtle },
                    ]}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      onSelectConversation(conv);
                    }}
                  >
                    <View
                      style={[
                        styles.convIconBox,
                        {
                          backgroundColor: conv.running ? theme.accentSoft : theme.elevated,
                          borderColor: conv.running ? theme.accentBorder : theme.divider,
                        },
                      ]}
                    >
                      <MessageSquare size={15} color={conv.running ? theme.accent : theme.text3} />
                    </View>
                    <View style={styles.convMain}>
                      <View style={styles.convTitleWrap}>
                        {conv.pinned && <Pin size={12} color={theme.accent} />}
                        <Text numberOfLines={1} style={[styles.convTitle, { color: theme.text1 }]}>
                          {conv.title || '未命名会话'}
                        </Text>
                      </View>
                      <View style={styles.convMetaRow}>
                        {conv.running ? (
                          <View style={[styles.runningPill, { backgroundColor: theme.accentSoft }]}>
                            <View style={[styles.runningDot, { backgroundColor: theme.accent }]} />
                            <Text style={[styles.runningText, { color: theme.accent }]}>正在执行</Text>
                          </View>
                        ) : null}
                        <Text style={[styles.convTime, { color: theme.text3 }]}>
                          {formatRelativeTime(conv.updatedAt)}
                        </Text>
                      </View>
                    </View>
                    <ChevronRight size={15} color={theme.text3} />
                  </Pressable>
                ))}
              </View>
            </View>
          ))
        )}
      </ScrollView>

      {/* Floating Bottom Navigation Pill Bar */}
      <View pointerEvents="box-none" style={[styles.tabWrap, { bottom: Math.max(insets.bottom, 12) }]}>
        <View
          style={[
            styles.tabBar,
            shadow,
            {
              backgroundColor: theme.tabBarBg,
              borderColor: theme.tabBarBorder,
              borderWidth: theme.borderWidth,
            },
          ]}
        >
          <Pressable
            style={[styles.tabItem, { backgroundColor: theme.tabBarActiveBg }]}
            onPress={() => {
              void Haptics.selectionAsync();
              scrollRef.current?.scrollTo({ y: 0, animated: true });
            }}
          >
            <MessageSquare size={16} color={theme.tabBarActiveText} />
            <Text style={[styles.tabLabel, { color: theme.tabBarActiveText, fontWeight: '600' }]}>会话</Text>
          </Pressable>

          <Pressable
            style={styles.tabItem}
            onPress={() => {
              void Haptics.selectionAsync();
              if (pendingApprovalCount > 0) onOpenApprovals();
              else onOpenThemeGallery();
            }}
          >
            {pendingApprovalCount > 0 ? (
              <>
                <ShieldAlert size={16} color={theme.warn} />
                <Text style={[styles.tabLabel, { color: theme.warn, fontWeight: '600' }]}>
                  审批 ({pendingApprovalCount})
                </Text>
              </>
            ) : (
              <>
                <Palette size={16} color={theme.tabBarInactiveText} />
                <Text style={[styles.tabLabel, { color: theme.tabBarInactiveText }]}>主题</Text>
              </>
            )}
          </Pressable>

          <Pressable
            style={styles.tabItem}
            onPress={() => {
              void Haptics.selectionAsync();
              onOpenHostSheet();
            }}
          >
            <Laptop size={16} color={theme.tabBarInactiveText} />
            <Text style={[styles.tabLabel, { color: theme.tabBarInactiveText }]}>主机</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  scroll: { paddingHorizontal: 16, gap: 14 },
  heroHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    zIndex: 20,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 11, flex: 1, minWidth: 0 },
  brandTextCol: { flex: 1, minWidth: 0 },
  hostSubRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  greetingTitle: { fontSize: 18.5, letterSpacing: -0.35 },
  greetingSub: { fontSize: 12.5, flexShrink: 1 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  bannerLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  bannerText: { fontSize: 13, flex: 1 },
  bannerBtn: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 1 },
  bannerBtnText: { fontSize: 12, fontWeight: '600' },
  heroCard: { padding: 16, gap: 8 },
  heroCardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  heroBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  heroBadgeText: { fontSize: 11.5, fontWeight: '700' },
  heroArrowBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroCardTitle: { fontSize: 20, letterSpacing: -0.35, marginTop: 2 },
  heroCardSub: { fontSize: 13, lineHeight: 19 },
  approvalCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 15,
    gap: 10,
  },
  approvalLeft: { flexDirection: 'row', alignItems: 'center', gap: 11, flex: 1 },
  approvalTitle: { fontSize: 15, fontWeight: '700' },
  approvalSub: { fontSize: 12.5, marginTop: 2 },
  searchActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 44,
    paddingHorizontal: 13,
  },
  newConvBtn: {
    height: 44,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  newConvBtnText: { fontSize: 14, fontWeight: '600' },
  searchInput: { flex: 1, fontSize: 14.5, paddingVertical: 0 },
  wsGroup: { gap: 8, marginTop: 2 },
  wsHeader: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 4 },
  wsTitle: { fontSize: 12.5, fontWeight: '600', flex: 1 },
  wsCountBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  wsCount: { fontSize: 11, fontWeight: '600' },
  groupCard: { overflow: 'hidden' },
  convRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 11,
  },
  convIconBox: {
    width: 34,
    height: 34,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  convMain: { flex: 1, gap: 4 },
  convTitleWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  convTitle: { fontSize: 15, fontWeight: '500', flexShrink: 1 },
  convMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  convTime: { fontSize: 12 },
  runningPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  runningDot: { width: 6, height: 6, borderRadius: 3 },
  runningText: { fontSize: 11, fontWeight: '600' },
  emptyCard: {
    alignItems: 'center',
    paddingVertical: 28,
    paddingHorizontal: 22,
    gap: 10,
    marginTop: 6,
  },
  emptyTitle: { fontSize: 17, fontWeight: '700', marginTop: 4 },
  emptyDesc: { fontSize: 13.5, textAlign: 'center', lineHeight: 20 },
  emptyCta: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 22,
    height: 44,
  },
  emptyCtaText: { fontSize: 14.5, fontWeight: '700' },
  tabWrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    alignItems: 'center',
  },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 5,
    borderRadius: 999,
    gap: 4,
    width: '100%',
    maxWidth: 340,
  },
  tabItem: {
    flex: 1,
    height: 44,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  tabLabel: { fontSize: 13.5, fontWeight: '500' },
});
