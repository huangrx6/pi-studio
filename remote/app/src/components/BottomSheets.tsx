import React, { useEffect, useState } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import {
  Check,
  CheckCircle2,
  Circle,
  Clock3,
  FileDiff,
  FolderGit2,
  Laptop,
  ListTodo,
  LogOut,
  Palette,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AppTheme } from '../theme';
import type {
  HostStatusSnapshot,
  PairedHostRecord,
  RemoteApprovalItem,
  RemoteTodoItem,
  RemoteTurnDiff,
  WorkspaceSummary,
} from '../types';

function SheetContainer({
  visible,
  title,
  theme,
  onClose,
  headerRight,
  children,
}: {
  visible: boolean;
  title: string;
  theme: AppTheme;
  onClose: () => void;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  if (!visible) return null;

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={styles.overlayRoot}
      pointerEvents="box-none"
    >
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.scrim }]}
        onPress={onClose}
      />
      <View
        style={[
          styles.sheet,
          {
            backgroundColor: theme.canvas,
            borderTopColor: theme.border,
            paddingBottom: Math.max(insets.bottom, 16) + 4,
          },
        ]}
      >
        <View style={[styles.handle, { backgroundColor: theme.borderStrong }]} />
        <View style={styles.sheetHeader}>
          <Text style={[styles.sheetTitle, { color: theme.text1 }]}>{title}</Text>
          <View style={styles.sheetHeaderRight}>
            {headerRight}
            <Pressable style={styles.closeBtn} onPress={onClose} hitSlop={10}>
              <View pointerEvents="none">
                <X size={20} color={theme.text2} />
              </View>
            </Pressable>
          </View>
        </View>
        {children}
      </View>
    </KeyboardAvoidingView>
  );
}

const SCOPE_LABELS: Record<string, string> = {
  read: '查看',
  write: '发送',
  approve: '审批',
  control: '防休眠',
};

export function HostSheet({
  visible,
  theme,
  hosts,
  activeHost,
  status,
  keepAwakeEnabled,
  canControl,
  onOpenThemeGallery,
  onToggleKeepAwake,
  onSelectHost,
  onAddHost,
  onRevokeSelf,
  onClose,
}: {
  visible: boolean;
  theme: AppTheme;
  hosts: PairedHostRecord[];
  activeHost: PairedHostRecord;
  status: HostStatusSnapshot | null;
  keepAwakeEnabled: boolean;
  canControl: boolean;
  onOpenThemeGallery: () => void;
  onToggleKeepAwake: (enabled: boolean) => Promise<void>;
  onSelectHost: (host: PairedHostRecord) => void;
  onAddHost: () => void;
  onRevokeSelf: () => void;
  onClose: () => void;
}) {
  const scopes = status?.scopes || activeHost.scopes;

  return (
    <SheetContainer visible={visible} title="已配对主机与外观" theme={theme} onClose={onClose}>
      <ScrollView style={styles.scrollMax} showsVerticalScrollIndicator={false}>
        <View style={styles.gap8}>
          {hosts.map((h) => {
            const selected = h.hostId === activeHost.hostId;
            return (
              <Pressable
                key={h.hostId}
                style={[
                  styles.hostCard,
                  {
                    backgroundColor: selected ? theme.accentSoft : theme.chrome,
                    borderColor: selected ? theme.accent : theme.border,
                  },
                ]}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onSelectHost(h);
                  onClose();
                }}
              >
                <View style={[styles.hostIcon, { backgroundColor: theme.canvas, borderColor: theme.border }]}>
                  <Laptop size={17} color={theme.text2} />
                </View>
                <View style={styles.flex}>
                  <Text style={[styles.hostName, { color: theme.text1 }]}>{h.hostName}</Text>
                  <Text numberOfLines={1} style={[styles.hostRelay, { color: theme.text3 }]}>
                    {h.relayOrigin.replace(/^https?:\/\//, '')}
                  </Text>
                </View>
                {selected && <Check size={17} color={theme.accent} />}
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.sectionLabel, { color: theme.text3 }]}>外观主题风格</Text>
        <Pressable
          style={[styles.hostCard, { backgroundColor: theme.chrome, borderColor: theme.border, marginBottom: 10 }]}
          onPress={() => {
            void Haptics.selectionAsync();
            onClose();
            onOpenThemeGallery();
          }}
        >
          <View style={[styles.hostIcon, { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder }]}>
            <Palette size={17} color={theme.accent} />
          </View>
          <View style={styles.flex}>
            <Text style={[styles.hostName, { color: theme.text1 }]}>{theme.name}</Text>
            <Text numberOfLines={1} style={[styles.hostRelay, { color: theme.text3 }]}>
              {theme.tagline} · 点击切换 6 套主题风格
            </Text>
          </View>
        </Pressable>

        <Text style={[styles.sectionLabel, { color: theme.text3 }]}>安全与宿主状态</Text>
        <View style={[styles.metaCard, { backgroundColor: theme.chrome, borderColor: theme.border }]}>
          <View style={styles.metaRow}>
            <Text style={[styles.metaKey, { color: theme.text2 }]}>授予权限</Text>
            <View style={styles.chipWrap}>
              {scopes.map((s) => (
                <View key={s} style={[styles.scopeChip, { backgroundColor: theme.subtle, borderColor: theme.border }]}>
                  <Text style={[styles.scopeChipText, { color: theme.text1 }]}>{SCOPE_LABELS[s] || s}</Text>
                </View>
              ))}
            </View>
          </View>

          {status?.version ? (
            <View style={styles.metaRow}>
              <Text style={[styles.metaKey, { color: theme.text2 }]}>桌面版本</Text>
              <Text style={[styles.metaVal, { color: theme.text1 }]}>v{status.version}</Text>
            </View>
          ) : null}

          <View style={styles.metaRow}>
            <View style={styles.inlineLabel}>
              <Shield size={13} color={theme.text2} />
              <Text style={[styles.metaKey, { color: theme.text2 }]}>主机指纹</Text>
            </View>
            <Text selectable style={[styles.fpSmall, { color: theme.text1, fontFamily: theme.monoFont }]}>
              {activeHost.hostFingerprint}
            </Text>
          </View>

          {canControl && (
            <View style={styles.metaRow}>
              <View style={styles.inlineLabel}>
                <Zap size={13} color={theme.text2} />
                <Text style={[styles.metaKey, { color: theme.text2 }]}>保持桌面防休眠</Text>
              </View>
              <Switch
                value={keepAwakeEnabled}
                onValueChange={(val) => {
                  void Haptics.selectionAsync();
                  void onToggleKeepAwake(val);
                }}
                trackColor={{ false: theme.borderStrong, true: theme.accent }}
              />
            </View>
          )}
        </View>

        <View style={styles.gap10}>
          <Pressable style={[styles.primaryBtn, { backgroundColor: theme.primaryBtn }]} onPress={onAddHost}>
            <Plus size={16} color={theme.onPrimaryBtn} />
            <Text style={[styles.primaryBtnText, { color: theme.onPrimaryBtn }]}>配对新电脑</Text>
          </Pressable>
          <Pressable
            style={[styles.dangerBtn, { backgroundColor: theme.dangerSoft, borderColor: theme.dangerBorder }]}
            onPress={onRevokeSelf}
          >
            <LogOut size={15} color={theme.danger} />
            <Text style={[styles.dangerBtnText, { color: theme.danger }]}>断开并忘记此电脑</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SheetContainer>
  );
}

export function NewConversationSheet({
  visible,
  theme,
  workspaces,
  onCreate,
  onClose,
}: {
  visible: boolean;
  theme: AppTheme;
  workspaces: WorkspaceSummary[];
  onCreate: (cwd: string, title: string) => Promise<void>;
  onClose: () => void;
}) {
  const [selectedCwd, setSelectedCwd] = useState(workspaces[0]?.cwd || '');
  const [title, setTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const effectiveCwd = selectedCwd || workspaces[0]?.cwd || '';

  async function submit() {
    if (!effectiveCwd) {
      setError('请选择一个桌面工作区');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await onCreate(effectiveCwd, title.trim());
      setTitle('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建会话失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SheetContainer visible={visible} title="新建会话" theme={theme} onClose={onClose}>
      <ScrollView style={styles.scrollMax} keyboardShouldPersistTaps="handled">
        <Text style={[styles.sectionLabel, { color: theme.text3, marginTop: 0 }]}>选择桌面工作区</Text>
        {workspaces.length === 0 ? (
          <Text style={[styles.emptySmall, { color: theme.text3 }]}>暂无可用工作区，请先在桌面端打开项目</Text>
        ) : (
          <View style={styles.gap8}>
            {workspaces.map((ws) => {
              const active = effectiveCwd === ws.cwd;
              return (
                <Pressable
                  key={ws.cwd}
                  style={[
                    styles.wsCard,
                    {
                      backgroundColor: active ? theme.accentSoft : theme.chrome,
                      borderColor: active ? theme.accent : theme.border,
                    },
                  ]}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setSelectedCwd(ws.cwd);
                  }}
                >
                  <FolderGit2 size={16} color={active ? theme.accent : theme.text2} />
                  <View style={styles.flex}>
                    <Text style={[styles.wsName, { color: theme.text1 }]}>{ws.name}</Text>
                    <Text numberOfLines={1} style={[styles.wsPath, { color: theme.text3, fontFamily: theme.monoFont }]}>
                      {ws.cwd}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}

        <Text style={[styles.sectionLabel, { color: theme.text3 }]}>会话标题（可选）</Text>
        <TextInput
          style={[
            styles.input,
            { backgroundColor: theme.chrome, borderColor: theme.borderStrong, color: theme.text1 },
          ]}
          placeholder="留空默认「新会话」"
          placeholderTextColor={theme.text3}
          value={title}
          onChangeText={setTitle}
          maxLength={80}
        />

        {error ? (
          <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft }]}>
            <Text style={[styles.errorText, { color: theme.danger }]}>{error}</Text>
          </View>
        ) : null}

        <Pressable
          style={[
            styles.primaryBtn,
            { backgroundColor: theme.primaryBtn, marginTop: 16, opacity: submitting || !effectiveCwd ? 0.45 : 1 },
          ]}
          disabled={submitting || !effectiveCwd}
          onPress={() => void submit()}
        >
          <Plus size={16} color={theme.onPrimaryBtn} />
          <Text style={[styles.primaryBtnText, { color: theme.onPrimaryBtn }]}>
            {submitting ? '正在创建…' : '创建并进入会话'}
          </Text>
        </Pressable>
      </ScrollView>
    </SheetContainer>
  );
}

export function WorkSheet({
  visible,
  theme,
  todos,
  turnDiffs,
  onRefresh,
  onClose,
}: {
  visible: boolean;
  theme: AppTheme;
  todos: RemoteTodoItem[];
  turnDiffs: RemoteTurnDiff[];
  onRefresh: () => void;
  onClose: () => void;
}) {
  const files = turnDiffs.flatMap((t) => (Array.isArray(t.files) ? t.files : []));
  const [tab, setTab] = useState<'todos' | 'diffs'>(() =>
    todos.length === 0 && files.length > 0 ? 'diffs' : 'todos'
  );

  useEffect(() => {
    if (visible && todos.length === 0 && files.length > 0) {
      setTab('diffs');
    }
  }, [visible, todos.length, files.length]);

  return (
    <SheetContainer
      visible={visible}
      title="会话工作区"
      theme={theme}
      onClose={onClose}
      headerRight={
        <Pressable style={styles.closeBtn} onPress={onRefresh} hitSlop={10}>
          <View pointerEvents="none">
            <RefreshCw size={16} color={theme.text2} />
          </View>
        </Pressable>
      }
    >
      <View style={[styles.segment, { backgroundColor: theme.subtle, borderColor: theme.divider }]}>
        <Pressable
          style={[styles.segmentItem, tab === 'todos' && { backgroundColor: theme.canvas }]}
          onPress={() => setTab('todos')}
        >
          <ListTodo size={14} color={tab === 'todos' ? theme.text1 : theme.text2} />
          <Text style={[styles.segmentText, { color: tab === 'todos' ? theme.text1 : theme.text2 }]}>
            任务清单{todos.length > 0 ? ` (${todos.length})` : ''}
          </Text>
        </Pressable>
        <Pressable
          style={[styles.segmentItem, tab === 'diffs' && { backgroundColor: theme.canvas }]}
          onPress={() => setTab('diffs')}
        >
          <FileDiff size={14} color={tab === 'diffs' ? theme.text1 : theme.text2} />
          <Text style={[styles.segmentText, { color: tab === 'diffs' ? theme.text1 : theme.text2 }]}>
            本轮改动{files.length > 0 ? ` (${files.length})` : ''}
          </Text>
        </Pressable>
      </View>

      <ScrollView style={styles.scrollMax}>
        {tab === 'todos' ? (
          todos.length === 0 ? (
            <Text style={[styles.emptySmall, { color: theme.text3 }]}>当前会话暂无任务项</Text>
          ) : (
            <View style={styles.gap8}>
              {todos.map((item, idx) => {
                const st = String(item.status || (item.completed ? 'done' : 'pending')).toLowerCase();
                const done = st === 'done' || st === 'completed';
                const running = st === 'in_progress' || st === 'running';
                return (
                  <View
                    key={item.id || idx}
                    style={[styles.todoRow, { backgroundColor: theme.chrome, borderColor: theme.border }]}
                  >
                    {done ? (
                      <CheckCircle2 size={16} color={theme.ok} />
                    ) : running ? (
                      <Clock3 size={16} color={theme.accent} />
                    ) : (
                      <Circle size={16} color={theme.text3} />
                    )}
                    <Text
                      style={[
                        styles.todoText,
                        { color: done ? theme.text3 : theme.text1, textDecorationLine: done ? 'line-through' : 'none' },
                      ]}
                    >
                      {item.title || item.content || item.text || '未命名任务'}
                    </Text>
                  </View>
                );
              })}
            </View>
          )
        ) : files.length === 0 ? (
          <Text style={[styles.emptySmall, { color: theme.text3 }]}>当前会话暂无文件改动记录</Text>
        ) : (
          <View style={styles.gap8}>
            {files.map((file, idx) => {
              const p = file.label || file.path || file.filePath || '未知文件';
              const add = Number(file.added ?? file.additions) || 0;
              const del = Number(file.removed ?? file.deletions) || 0;
              return (
                <View
                  key={`${p}-${idx}`}
                  style={[styles.todoRow, { backgroundColor: theme.chrome, borderColor: theme.border }]}
                >
                  <Text numberOfLines={1} style={[styles.diffPath, { color: theme.text1, fontFamily: theme.monoFont }]}>
                    {p}
                  </Text>
                  <View style={styles.diffStats}>
                    {add > 0 && <Text style={[styles.diffNum, { color: theme.add, fontFamily: theme.monoFont }]}>+{add}</Text>}
                    {del > 0 && <Text style={[styles.diffNum, { color: theme.del, fontFamily: theme.monoFont }]}>-{del}</Text>}
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </SheetContainer>
  );
}

const CATEGORY_LABEL: Record<string, string> = {
  read_only: '只读操作',
  workspace_edit: '工作区写入',
  shell: '本机命令（高危）',
  network: '外部网络 / MCP（高危）',
  outside_workspace: '工作区外路径（高危）',
  credential: '敏感凭据（高危）',
  mode_change: '权限变更（高危）',
};

export function ApprovalSheet({
  visible,
  theme,
  items,
  onRespond,
  onClose,
}: {
  visible: boolean;
  theme: AppTheme;
  items: RemoteApprovalItem[];
  onRespond: (requestId: string, decision: 'allow_once' | 'deny') => Promise<void>;
  onClose: () => void;
}) {
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  async function decide(requestId: string, decision: 'allow_once' | 'deny') {
    if (busyId) return;
    setBusyId(requestId);
    setError('');
    try {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      await onRespond(requestId, decision);
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交审批失败');
    } finally {
      setBusyId('');
    }
  }

  return (
    <SheetContainer visible={visible && items.length > 0} title={`待审批请求（${items.length}）`} theme={theme} onClose={onClose}>
      {error ? (
        <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft, marginBottom: 10 }]}>
          <Text style={[styles.errorText, { color: theme.danger }]}>{error}</Text>
        </View>
      ) : null}
      <ScrollView style={styles.scrollMax}>
        <View style={styles.gap12}>
          {items.map((item) => (
            <View
              key={item.requestId}
              style={[styles.approvalCard, { backgroundColor: theme.chrome, borderColor: theme.border }]}
            >
              <View style={styles.approvalHead}>
                <Text style={[styles.approvalTitle, { color: theme.text1 }]}>{item.title}</Text>
                <View
                  style={[
                    styles.catBadge,
                    { backgroundColor: item.remoteApprovable ? theme.okSoft : theme.dangerSoft },
                  ]}
                >
                  {item.remoteApprovable ? (
                    <ShieldCheck size={12} color={theme.ok} />
                  ) : (
                    <ShieldAlert size={12} color={theme.danger} />
                  )}
                  <Text style={[styles.catText, { color: item.remoteApprovable ? theme.ok : theme.danger }]}>
                    {CATEGORY_LABEL[item.category] || item.category}
                  </Text>
                </View>
              </View>

              {item.explanation ? (
                <Text style={[styles.approvalExp, { color: theme.text2 }]}>{item.explanation}</Text>
              ) : null}

              {item.detail ? (
                <View style={[styles.detailBox, { backgroundColor: theme.codeBg, borderColor: theme.divider }]}>
                  <Text selectable style={[styles.detailText, { color: theme.text1, fontFamily: theme.monoFont }]}>
                    {item.detail}
                  </Text>
                </View>
              ) : null}

              {item.remoteApprovable ? (
                <View style={styles.approvalActions}>
                  <Pressable
                    style={[styles.equalBtn, { backgroundColor: theme.subtle, borderColor: theme.border }]}
                    disabled={busyId === item.requestId}
                    onPress={() => void decide(item.requestId, 'deny')}
                  >
                    <Text style={[styles.equalBtnText, { color: theme.text1 }]}>拒绝</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.equalBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
                    disabled={busyId === item.requestId}
                    onPress={() => void decide(item.requestId, 'allow_once')}
                  >
                    <Text style={[styles.equalBtnText, { color: theme.accent }]}>允许一次</Text>
                  </Pressable>
                </View>
              ) : (
                <View style={[styles.desktopOnly, { backgroundColor: theme.warnSoft }]}>
                  <Text style={[styles.desktopOnlyText, { color: theme.warn }]}>
                    {item.desktopOnlyReason || '高危操作仅允许在桌面端确认'}
                  </Text>
                </View>
              )}
            </View>
          ))}
        </View>
      </ScrollView>
    </SheetContainer>
  );
}

export function OptionPickerSheet({
  visible,
  title,
  theme,
  options,
  selectedValue,
  onSelect,
  onClose,
}: {
  visible: boolean;
  title: string;
  theme: AppTheme;
  options: Array<{ value: string; label: string; sub?: string }>;
  selectedValue: string;
  onSelect: (value: string) => void;
  onClose: () => void;
}) {
  return (
    <SheetContainer visible={visible} title={title} theme={theme} onClose={onClose}>
      <ScrollView style={styles.scrollMax}>
        <View style={styles.gap8}>
          {options.map((opt) => {
            const active = opt.value === selectedValue;
            return (
              <Pressable
                key={opt.value}
                style={[
                  styles.optionRow,
                  {
                    backgroundColor: active ? theme.accentSoft : theme.chrome,
                    borderColor: active ? theme.accent : theme.border,
                  },
                ]}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onSelect(opt.value);
                  onClose();
                }}
              >
                <View style={styles.flex}>
                  <Text style={[styles.optionLabel, { color: theme.text1 }]}>{opt.label}</Text>
                  {opt.sub ? <Text style={[styles.optionSub, { color: theme.text3 }]}>{opt.sub}</Text> : null}
                </View>
                {active && <Check size={17} color={theme.accent} />}
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </SheetContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  overlayRoot: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 9999,
    elevation: 50,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 8,
    maxHeight: '84%',
  },
  handle: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 10 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  sheetTitle: { fontSize: 17, fontWeight: '600' },
  sheetHeaderRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  closeBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  scrollMax: { maxHeight: 480 },
  gap8: { gap: 8 },
  gap10: { gap: 10 },
  gap12: { gap: 12 },
  sectionLabel: { fontSize: 12, fontWeight: '600', marginTop: 16, marginBottom: 8 },
  hostCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  hostIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hostName: { fontSize: 15, fontWeight: '600' },
  hostRelay: { fontSize: 12, marginTop: 2 },
  segment: {
    flexDirection: 'row',
    gap: 4,
    padding: 4,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
  },
  segmentItem: {
    flex: 1,
    height: 36,
    borderRadius: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  segmentText: { fontSize: 13 },
  metaCard: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 12, marginBottom: 16 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  inlineLabel: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  metaKey: { fontSize: 13.5 },
  metaVal: { fontSize: 13.5, fontWeight: '500' },
  fpSmall: { fontSize: 11.5 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, justifyContent: 'flex-end', flex: 1 },
  scopeChip: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1 },
  scopeChipText: { fontSize: 11.5, fontWeight: '500' },
  primaryBtn: {
    height: 46,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  primaryBtnText: { fontSize: 15, fontWeight: '600' },
  dangerBtn: {
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  dangerBtnText: { fontSize: 14.5, fontWeight: '600' },
  wsCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, borderWidth: 1 },
  wsName: { fontSize: 14.5, fontWeight: '600' },
  wsPath: { fontSize: 11.5, marginTop: 2 },
  input: { height: 44, borderRadius: 11, borderWidth: 1, paddingHorizontal: 12, fontSize: 14.5 },
  errorBox: { borderRadius: 10, padding: 10, marginTop: 10 },
  errorText: { fontSize: 13 },
  emptySmall: { textAlign: 'center', paddingVertical: 32, fontSize: 13.5 },
  todoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  todoText: { flex: 1, fontSize: 14, lineHeight: 20 },
  diffPath: { flex: 1, fontSize: 12.5 },
  diffStats: { flexDirection: 'row', gap: 6 },
  diffNum: { fontSize: 12, fontWeight: '600' },
  approvalCard: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 10 },
  approvalHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  approvalTitle: { fontSize: 15, fontWeight: '600', flex: 1 },
  catBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999 },
  catText: { fontSize: 11.5, fontWeight: '600' },
  approvalExp: { fontSize: 13.5, lineHeight: 19 },
  detailBox: { borderRadius: 10, borderWidth: 1, padding: 10 },
  detailText: { fontSize: 12, lineHeight: 18 },
  approvalActions: { flexDirection: 'row', gap: 10 },
  equalBtn: {
    flex: 1,
    height: 44,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  equalBtnText: { fontSize: 14.5, fontWeight: '600' },
  desktopOnly: { borderRadius: 10, padding: 10, alignItems: 'center' },
  desktopOnlyText: { fontSize: 12.5, fontWeight: '500' },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 13,
    borderRadius: 12,
    borderWidth: 1,
    gap: 10,
  },
  optionLabel: { fontSize: 15, fontWeight: '500' },
  optionSub: { fontSize: 12, marginTop: 2 },
});
