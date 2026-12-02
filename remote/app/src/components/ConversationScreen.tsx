import React, { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import {
  ArrowDown,
  ArrowUp,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Copy,
  Cpu,
  FolderKanban,
  Image as ImageIcon,
  Play,
  ShieldAlert,
  Square,
  Wrench,
  XCircle,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  cardShadowStyle,
  ThemeArt,
  ThemeBackdrop,
  type AppTheme,
} from '../theme';
import type {
  ConnectionPhase,
  ConversationMessage,
  ConversationSummary,
  MessageContentBlock,
  RemoteModelOption,
  RemoteScope,
} from '../types';
import { MarkdownText } from './MarkdownText';

interface ConversationScreenProps {
  theme: AppTheme;
  conversation: ConversationSummary;
  phase: ConnectionPhase;
  scopes: RemoteScope[];
  messages: ConversationMessage[];
  streamingText: string;
  streamingThinking: string;
  streamingTools: Array<{ id: string; name: string }>;
  running: boolean;
  canContinue: boolean;
  loading: boolean;
  loadError?: string;
  sending: boolean;
  sendError: string;
  models: RemoteModelOption[];
  selectedModelRef: string;
  selectedThinking: string;
  pendingApprovalCount: number;
  todoCount: number;
  diffFileCount: number;
  onBack: () => void;
  onReconnect: () => void;
  onRetryLoad?: () => void;
  onSend: (text: string) => Promise<void>;
  onInterrupt: () => Promise<void>;
  onContinue: () => Promise<void>;
  onOpenModelPicker: () => void;
  onOpenThinkingPicker: () => void;
  onOpenApprovals: () => void;
  onOpenWorkSheet: () => void;
}

const THINKING_SHORT: Record<string, string> = {
  auto: '思考 · 自动',
  off: '思考 · 关',
  minimal: '思考 · 极简',
  low: '思考 · 低',
  medium: '思考 · 中',
  high: '思考 · 高',
  xhigh: '思考 · 极高',
};

const EMPTY_MESSAGES: ConversationMessage[] = [];
const EMPTY_STREAM_TOOLS: Array<{ id: string; name: string }> = [];

type TranscriptTurn =
  | { kind: 'user'; key: string; message: ConversationMessage }
  | {
      kind: 'assistant';
      key: string;
      messages: ConversationMessage[];
      orphanResults: ConversationMessage[];
    };

function formatToolLabel(rawName: string): { badge?: string; title: string } {
  const name = (rawName || 'tool').trim();
  if (name.startsWith('mcp__')) {
    const parts = name.slice(5).split('__').filter(Boolean);
    if (parts.length >= 2) {
      const server = parts[0];
      const tool = parts.slice(1).join('_');
      return {
        badge: 'MCP',
        title: tool.startsWith(`${server}_`) ? tool : `${server} · ${tool}`,
      };
    }
    return { badge: 'MCP', title: parts[0] || name };
  }
  return { title: name };
}

function summarizeToolArgs(block: MessageContentBlock): string {
  const raw = block.arguments ?? block.input;
  if (!raw) return '';
  if (typeof raw === 'string') return raw.replace(/\s+/g, ' ').trim().slice(0, 120);
  try {
    const obj = raw as Record<string, unknown>;
    const first =
      obj.path || obj.filePath || obj.command || obj.CommandLine || obj.query || obj.url || obj.pattern;
    if (typeof first === 'string' && first.trim()) {
      return first.replace(/\s+/g, ' ').trim().slice(0, 120);
    }
    return JSON.stringify(raw).slice(0, 120);
  } catch {
    return '';
  }
}

function extractPlainText(content: ConversationMessage['content']): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

function groupConversationTurns(messages: ConversationMessage[]): {
  turns: TranscriptTurn[];
  toolResults: Map<string, ConversationMessage>;
} {
  const turns: TranscriptTurn[] = [];
  const toolResults = new Map<string, ConversationMessage>();

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role === 'toolResult') {
      const callId = typeof msg.toolCallId === 'string' ? msg.toolCallId : '';
      if (callId) {
        toolResults.set(callId, msg);
      } else {
        const prev = turns[turns.length - 1];
        if (prev && prev.kind === 'assistant') {
          prev.orphanResults.push(msg);
        }
      }
      continue;
    }

    if (msg.role === 'user') {
      turns.push({
        kind: 'user',
        key: msg.id || `u-${i}`,
        message: msg,
      });
      continue;
    }

    const prev = turns[turns.length - 1];
    if (prev && prev.kind === 'assistant') {
      prev.messages.push(msg);
    } else {
      turns.push({
        kind: 'assistant',
        key: msg.id || `a-${i}`,
        messages: [msg],
        orphanResults: [],
      });
    }
  }

  return { turns, toolResults };
}

function PulseDot({ color }: { color: string }) {
  const opacity = useRef(new Animated.Value(0.35)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 650, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.3, duration: 650, useNativeDriver: true }),
      ])
    );
    anim.start();
    return () => anim.stop();
  }, [opacity]);

  return <Animated.View style={[styles.pulseDot, { backgroundColor: color, opacity }]} />;
}

/**
 * Thinking block with Markdown rendering and bounded live preview height
 * so long reasoning never causes a jarring full-screen collapse when done.
 */
function ThinkingBlock({
  text,
  theme,
  active = false,
}: {
  text: string;
  theme: AppTheme;
  active?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const innerScrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);

  const showCompactLive = active && !expanded && Boolean(text.trim());
  const showFull = expanded && Boolean(text.trim());

  return (
    <View
      style={[
        styles.thinkingCard,
        {
          backgroundColor: theme.chrome,
          borderColor: active ? theme.accentBorder : theme.border,
          borderWidth: 1,
          borderRadius: 12,
        },
      ]}
    >
      <Pressable
        style={styles.thinkingHeader}
        onPress={() => {
          void Haptics.selectionAsync();
          setExpanded((v) => !v);
        }}
      >
        <View style={styles.stepLeadingIcon}>
          {active ? <PulseDot color={theme.accent} /> : <Brain size={14} color={theme.text2} />}
        </View>
        <Text
          numberOfLines={1}
          style={[styles.thinkingTitle, { color: active ? theme.accent : theme.text2 }]}
        >
          {active ? '正在思考…' : '思考过程'}
        </Text>
        <View style={styles.flex} />
        {expanded ? (
          <ChevronUp size={14} color={theme.text3} />
        ) : (
          <ChevronDown size={14} color={theme.text3} />
        )}
      </Pressable>

      {showCompactLive && (
        <View style={[styles.thinkingLiveViewport, { borderTopColor: theme.divider }]}>
          <ScrollView
            ref={innerScrollRef}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.thinkingBodyInner}
            onContentSizeChange={() => {
              innerScrollRef.current?.scrollToEnd({ animated: false });
            }}
          >
            <MarkdownText text={text} theme={theme} compact streaming={active} />
          </ScrollView>
        </View>
      )}

      {showFull && (
        <View style={[styles.thinkingBody, { borderTopColor: theme.divider }]}>
          <MarkdownText text={text} theme={theme} compact />
        </View>
      )}
    </View>
  );
}

/**
 * Unified tool call + tool result row.
 * Pairs invocation and output in one card with strict horizontal ellipsis (zero overflow).
 */
function ToolExecutionRow({
  name,
  argSummary,
  result,
  liveRunning,
  theme,
}: {
  name: string;
  argSummary?: string;
  result?: ConversationMessage;
  liveRunning?: boolean;
  theme: AppTheme;
}) {
  const [open, setOpen] = useState(false);
  const { badge, title } = formatToolLabel(name);
  const isError = Boolean(result?.isError);
  const output = result ? extractPlainText(result.content) : '';
  const expandable = Boolean(output || argSummary);

  return (
    <View
      style={[
        styles.toolCard,
        {
          backgroundColor: theme.chrome,
          borderColor: liveRunning ? theme.accentBorder : theme.border,
          borderWidth: 1,
          borderRadius: 12,
        },
      ]}
    >
      <Pressable
        style={styles.toolHeaderRow}
        disabled={!expandable}
        onPress={() => {
          if (!expandable) return;
          void Haptics.selectionAsync();
          setOpen((v) => !v);
        }}
      >
        <View style={styles.stepLeadingIcon}>
          {liveRunning ? (
            <ActivityIndicator size="small" color={theme.accent} />
          ) : result ? (
            isError ? (
              <XCircle size={14} color={theme.danger} />
            ) : (
              <CheckCircle2 size={14} color={theme.ok} />
            )
          ) : (
            <Wrench size={13} color={theme.text3} />
          )}
        </View>

        <View style={styles.toolInlineMain}>
          {badge ? (
            <View style={[styles.toolBadge, { backgroundColor: theme.subtle }]}>
              <Text style={[styles.toolBadgeText, { color: theme.text2 }]}>{badge}</Text>
            </View>
          ) : null}
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={[
              styles.toolName,
              !argSummary && styles.flex,
              { color: theme.text1, fontFamily: theme.monoFont },
            ]}
          >
            {title}
          </Text>
          {argSummary ? (
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.toolArgsInline, { color: theme.text3, fontFamily: theme.monoFont }]}
            >
              {argSummary}
            </Text>
          ) : null}
        </View>

        <View style={styles.toolRightMeta}>
          <Text
            style={[
              styles.toolStatusText,
              {
                color: liveRunning
                  ? theme.accent
                  : result
                    ? isError
                      ? theme.danger
                      : theme.text3
                    : theme.text3,
              },
            ]}
          >
            {liveRunning ? '执行中' : result ? (isError ? '失败' : '完成') : ''}
          </Text>
          {expandable ? (
            open ? (
              <ChevronUp size={14} color={theme.text3} />
            ) : (
              <ChevronDown size={14} color={theme.text3} />
            )
          ) : null}
        </View>
      </Pressable>

      {open && expandable ? (
        <View style={[styles.toolResultBody, { borderTopColor: theme.divider, backgroundColor: theme.codeBg }]}>
          {argSummary ? (
            <Text
              selectable
              style={[
                styles.toolExpandedCmd,
                { color: theme.text1, fontFamily: theme.monoFont },
                output ? { marginBottom: 8 } : null,
              ]}
            >
              {argSummary}
            </Text>
          ) : null}
          {output ? (
            <Text selectable style={[styles.toolResultText, { color: theme.text2, fontFamily: theme.monoFont }]}>
              {output.length > 2000 ? `${output.slice(0, 2000)}\n…（输出已截断）` : output}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function renderUserBlocks(content: ConversationMessage['content'], theme: AppTheme) {
  if (typeof content === 'string') {
    return (
      <Text selectable style={[styles.userText, { color: theme.userBubbleText }]}>
        {content}
      </Text>
    );
  }
  if (!Array.isArray(content)) return null;
  return content.map((block, idx) => {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      return (
        <Text key={idx} selectable style={[styles.userText, { color: theme.userBubbleText }]}>
          {block.text}
        </Text>
      );
    }
    if (block.type === 'image') {
      return (
        <View
          key={idx}
          style={[
            styles.imageAttachmentPill,
            { backgroundColor: 'rgba(0,0,0,0.08)', borderColor: 'rgba(0,0,0,0.12)' },
          ]}
        >
          <ImageIcon size={13} color={theme.userBubbleText} />
          <Text style={[styles.imageAttachmentText, { color: theme.userBubbleText }]}>
            图片附件 · 请在桌面端查看原图
          </Text>
        </View>
      );
    }
    return null;
  });
}

const UserTurnRow = React.memo(function UserTurnRow({
  content,
  theme,
}: {
  content: ConversationMessage['content'];
  theme: AppTheme;
}) {
  const shadow = useMemo(() => cardShadowStyle(theme), [theme]);
  return (
    <View style={styles.userRow}>
      <View
        style={[
          styles.userBubble,
          shadow,
          {
            backgroundColor: theme.userBubble,
            borderColor: theme.border,
            borderWidth: theme.borderWidth,
          },
        ]}
      >
        {renderUserBlocks(content, theme)}
      </View>
    </View>
  );
});

const AssistantTurnCard = React.memo(function AssistantTurnCard({
  messages,
  orphanResults,
  toolResults,
  theme,
  isLive = false,
  streamingText = '',
  streamingThinking = '',
  streamingTools = EMPTY_STREAM_TOOLS,
}: {
  messages: ConversationMessage[];
  orphanResults: ConversationMessage[];
  toolResults: Map<string, ConversationMessage>;
  theme: AppTheme;
  isLive?: boolean;
  streamingText?: string;
  streamingThinking?: string;
  streamingTools?: Array<{ id: string; name: string }>;
}) {
  const [copied, setCopied] = useState(false);

  const modelLabel = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (typeof messages[i].model === 'string' && messages[i].model) {
        return String(messages[i].model);
      }
    }
    return '';
  }, [messages]);

  const seenCallIds = useMemo(() => {
    const ids = new Set<string>();
    for (const msg of messages) {
      if (!Array.isArray(msg.content)) continue;
      for (const b of msg.content) {
        if ((b.type === 'toolCall' || b.type === 'tool_use') && typeof b.id === 'string' && b.id) {
          ids.add(b.id);
        }
      }
    }
    return ids;
  }, [messages]);

  const copyableAnswer = useMemo(() => {
    // Prefer the final non-empty text block in the turn, falling back to all text blocks joined.
    const texts: string[] = [];
    for (const msg of messages) {
      const t = extractPlainText(msg.content);
      if (t) texts.push(t);
    }
    if (streamingText.trim()) texts.push(streamingText.trim());
    return texts.length > 0 ? texts[texts.length - 1] : '';
  }, [messages, streamingText]);

  const activeLiveTools = useMemo(
    () => streamingTools.filter((t) => !t.id || !seenCallIds.has(t.id)),
    [streamingTools, seenCallIds]
  );

  const hasLiveContent =
    Boolean(streamingThinking.trim()) || Boolean(streamingText.trim()) || activeLiveTools.length > 0;

  async function handleCopy() {
    if (!copyableAnswer) return;
    await Clipboard.setStringAsync(copyableAnswer);
    void Haptics.selectionAsync();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <View style={styles.assistantBlock}>
      <View style={styles.assistantHeader}>
        <ThemeArt theme={theme} slot="assistantAvatar" size={24} />
        <Text style={[styles.assistantLabel, { color: theme.text1 }]}>Pi Studio</Text>
        {modelLabel ? (
          <Text numberOfLines={1} style={[styles.assistantModel, { color: theme.text3 }]}>
            {modelLabel}
          </Text>
        ) : null}
        {isLive && (
          <View style={[styles.liveStatusPill, { backgroundColor: theme.accentSoft }]}>
            <PulseDot color={theme.accent} />
            <Text style={[styles.liveStatusText, { color: theme.accent }]}>
              {streamingText ? '生成中' : activeLiveTools.length > 0 ? '调用工具' : '思考中'}
            </Text>
          </View>
        )}
      </View>

      <View style={styles.assistantBody}>
        {messages.map((msg, msgIdx) => {
          if (typeof msg.content === 'string') {
            if (!msg.content.trim()) return null;
            return <MarkdownText key={msg.id || `m-${msgIdx}`} text={msg.content} theme={theme} />;
          }
          if (!Array.isArray(msg.content)) return null;
          return msg.content.map((block, bIdx) => {
            const key = `${msg.id || msgIdx}-${bIdx}`;
            if (block.type === 'text' && typeof block.text === 'string') {
              if (!block.text.trim()) return null;
              return <MarkdownText key={key} text={block.text} theme={theme} />;
            }
            if (block.type === 'thinking' && typeof block.thinking === 'string') {
              if (!block.thinking.trim()) return null;
              return <ThinkingBlock key={key} text={block.thinking} theme={theme} />;
            }
            if (block.type === 'toolCall' || block.type === 'tool_use') {
              const callId = typeof block.id === 'string' ? block.id : '';
              const pairedResult = callId ? toolResults.get(callId) : undefined;
              const isCallRunning = Boolean(isLive && !pairedResult);
              return (
                <ToolExecutionRow
                  key={key}
                  name={String(block.name || 'tool')}
                  argSummary={summarizeToolArgs(block)}
                  result={pairedResult}
                  liveRunning={isCallRunning}
                  theme={theme}
                />
              );
            }
            if (block.type === 'image') {
              return (
                <View
                  key={key}
                  style={[
                    styles.imageAttachmentPill,
                    { backgroundColor: theme.chrome, borderColor: theme.border },
                  ]}
                >
                  <ImageIcon size={13} color={theme.text2} />
                  <Text style={[styles.imageAttachmentText, { color: theme.text2 }]}>
                    图片附件 · 请在桌面端查看原图
                  </Text>
                </View>
              );
            }
            return null;
          });
        })}

        {orphanResults.map((res, idx) => (
          <ToolExecutionRow
            key={res.id || `orphan-${idx}`}
            name={typeof res.toolName === 'string' && res.toolName ? res.toolName : '工具结果'}
            result={res}
            theme={theme}
          />
        ))}

        {/* Live streaming section inside the SAME assistant turn */}
        {isLive && (
          <>
            {streamingThinking.trim() ? (
              <ThinkingBlock
                text={streamingThinking}
                theme={theme}
                active={!streamingText.trim() && activeLiveTools.length === 0}
              />
            ) : !hasLiveContent && messages.length === 0 ? (
              <View
                style={[
                  styles.thinkingPlaceholder,
                  {
                    backgroundColor: theme.chrome,
                    borderColor: theme.border,
                    borderWidth: 1,
                    borderRadius: 12,
                  },
                ]}
              >
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={[styles.thinkingPlaceholderText, { color: theme.text2 }]}>
                  正在思考…
                </Text>
              </View>
            ) : null}

            {activeLiveTools.map((tool, i) => (
              <ToolExecutionRow
                key={`${tool.id || tool.name}-${i}`}
                name={tool.name}
                liveRunning
                theme={theme}
              />
            ))}

            {streamingText.trim() ? <MarkdownText text={streamingText} theme={theme} streaming /> : null}
          </>
        )}
      </View>

      {!isLive && copyableAnswer ? (
        <View style={styles.msgActionBar}>
          <Pressable style={styles.msgActionBtn} onPress={() => void handleCopy()} hitSlop={8}>
            {copied ? <Check size={13} color={theme.ok} /> : <Copy size={13} color={theme.text3} />}
            <Text style={[styles.msgActionText, { color: copied ? theme.ok : theme.text3 }]}>
              {copied ? '已复制' : '复制回复'}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
});

export function ConversationScreen({
  theme,
  conversation,
  phase,
  scopes,
  messages,
  streamingText,
  streamingThinking,
  streamingTools,
  running,
  canContinue,
  loading,
  loadError,
  sending,
  sendError,
  models,
  selectedModelRef,
  selectedThinking,
  pendingApprovalCount,
  todoCount,
  diffFileCount,
  onBack,
  onReconnect,
  onRetryLoad,
  onSend,
  onInterrupt,
  onContinue,
  onOpenModelPicker,
  onOpenThinkingPicker,
  onOpenApprovals,
  onOpenWorkSheet,
}: ConversationScreenProps) {
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const stickToBottomRef = useRef(true);
  const isUserDraggingRef = useRef(false);
  const userGestureActiveRef = useRef(false);
  const lastContentHeightRef = useRef(0);
  const initialScrolledConvRef = useRef('');
  const scrollRafRef = useRef<number | null>(null);

  const [draft, setDraft] = useState('');
  const [showScrollDown, setShowScrollDown] = useState(false);

  const canWrite = scopes.includes('write');
  const activeModel = models.find((m) => m.ref === selectedModelRef);
  const workBadge = todoCount + diffFileCount;
  const shadow = useMemo(() => cardShadowStyle(theme), [theme]);

  useEffect(() => () => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  }, []);

  const { turns, toolResults } = useMemo(() => groupConversationTurns(messages), [messages]);
  const showLive = running || Boolean(streamingText) || Boolean(streamingThinking) || streamingTools.length > 0;
  const lastTurnIsAssistant = turns.length > 0 && turns[turns.length - 1].kind === 'assistant';
  const needsStandaloneLiveTurn = showLive && !lastTurnIsAssistant;

  // Reset scroll tracking when switching conversations
  useEffect(() => {
    stickToBottomRef.current = true;
    isUserDraggingRef.current = false;
    userGestureActiveRef.current = false;
    lastContentHeightRef.current = 0;
    initialScrolledConvRef.current = '';
    setShowScrollDown(false);
  }, [conversation.id]);

  // Snap to bottom once when initial messages load for a conversation
  useEffect(() => {
    if (messages.length > 0 && initialScrolledConvRef.current !== conversation.id) {
      initialScrolledConvRef.current = conversation.id;
      stickToBottomRef.current = true;
      requestAnimationFrame(() => {
        scrollRef.current?.scrollToEnd({ animated: false });
      });
    }
  }, [messages.length, conversation.id]);

  function scrollToBottom(animated = true) {
    stickToBottomRef.current = true;
    userGestureActiveRef.current = false;
    setShowScrollDown(false);
    scrollRef.current?.scrollToEnd({ animated });
  }

  function handleContentSizeChange(_w: number, contentHeight: number) {
    const prevHeight = lastContentHeightRef.current;
    lastContentHeightRef.current = contentHeight;
    // Coalesce rapid streaming layout bumps into a single per-frame scroll update
    if (stickToBottomRef.current && !isUserDraggingRef.current && contentHeight > prevHeight) {
      if (scrollRafRef.current === null) {
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = null;
          if (stickToBottomRef.current && !isUserDraggingRef.current) {
            scrollRef.current?.scrollToEnd({ animated: false });
          }
        });
      }
    }
  }

  function handleScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    const distanceFromBottom = contentSize.height - (layoutMeasurement.height + contentOffset.y);

    if (userGestureActiveRef.current) {
      if (distanceFromBottom > 48) {
        // User scrolled or flicked upward — immediately unlock sticky bottom
        stickToBottomRef.current = false;
      } else if (distanceFromBottom <= 28) {
        stickToBottomRef.current = true;
      }
    }

    const shouldShowBtn = distanceFromBottom > 120;
    setShowScrollDown((prev) => (prev === shouldShowBtn ? prev : shouldShowBtn));
  }

  function handleScrollEndDrag(e: NativeSyntheticEvent<NativeScrollEvent>) {
    isUserDraggingRef.current = false;
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    const distanceFromBottom = contentSize.height - (layoutMeasurement.height + contentOffset.y);
    if (distanceFromBottom > 48) {
      stickToBottomRef.current = false;
    } else if (distanceFromBottom <= 28) {
      stickToBottomRef.current = true;
      setShowScrollDown(false);
    }
  }

  function handleMomentumScrollEnd(e: NativeSyntheticEvent<NativeScrollEvent>) {
    userGestureActiveRef.current = false;
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    const distanceFromBottom = contentSize.height - (layoutMeasurement.height + contentOffset.y);
    if (distanceFromBottom > 48) {
      stickToBottomRef.current = false;
    } else if (distanceFromBottom <= 28) {
      stickToBottomRef.current = true;
      setShowScrollDown(false);
    }
  }

  async function submitText(raw: string) {
    const text = raw.trim();
    if (!text || !canWrite || sending || phase !== 'online') return;
    Keyboard.dismiss();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setDraft('');
    stickToBottomRef.current = true;
    setShowScrollDown(false);
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    await onSend(text);
  }

  const hasDraft = Boolean(draft.trim());
  const showStopAction = running && !hasDraft && canWrite && phase === 'online';
  const sendDisabled = !hasDraft || sending || phase !== 'online';

  const statusHint = streamingTools.length > 0
    ? `正在调用 ${formatToolLabel(streamingTools[streamingTools.length - 1].name).title}…`
    : streamingText
      ? '正在输出回复…'
      : '正在思考…';

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: theme.canvas }]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={0}
    >
      <ThemeBackdrop theme={theme} />

      <View
        style={[
          styles.topbar,
          {
            paddingTop: insets.top + 10,
            borderBottomColor: theme.divider,
            backgroundColor: theme.tabBarBg,
          },
        ]}
      >
        <TouchableOpacity
          activeOpacity={0.6}
          style={[
            styles.iconBtn,
            {
              backgroundColor: theme.chrome,
              borderColor: theme.border,
              borderWidth: theme.id === 'paper-pop' ? theme.borderWidth : 1,
            },
          ]}
          onPress={onBack}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        >
          <ChevronLeft size={20} color={theme.text1} />
        </TouchableOpacity>

        <View style={styles.topCenter}>
          <View style={styles.topTitleRow}>
            <View style={[styles.dot, { backgroundColor: phase === 'online' ? theme.ok : theme.warn }]} />
            <Text numberOfLines={1} style={[styles.topTitle, { color: theme.text1 }]}>
              {conversation.title || '会话'}
            </Text>
          </View>
          <Text numberOfLines={1} style={[styles.topSub, { color: running ? theme.accent : theme.text3 }]}>
            {running ? statusHint : conversation.workspaceName || 'Pi Studio'}
          </Text>
        </View>

        <View style={styles.topRightSpacer} />
      </View>

      {phase !== 'online' && (
        <View style={[styles.banner, { backgroundColor: theme.warnSoft, borderBottomColor: theme.divider }]}>
          <Text style={[styles.bannerText, { color: theme.warn }]}>连接已中断，恢复后将自动续传</Text>
          <Pressable onPress={onReconnect}>
            <Text style={[styles.bannerCta, { color: theme.warn }]}>重连</Text>
          </Pressable>
        </View>
      )}

      {pendingApprovalCount > 0 && (
        <Pressable
          style={[styles.banner, { backgroundColor: theme.approvalCardBg, borderBottomColor: theme.divider }]}
          onPress={onOpenApprovals}
        >
          <View style={styles.bannerLeft}>
            <ShieldAlert size={15} color={theme.approvalCardText} />
            <Text style={[styles.bannerText, { color: theme.approvalCardText, fontWeight: '600' }]}>
              有 {pendingApprovalCount} 条工具权限等待确认
            </Text>
          </View>
          <Text style={[styles.bannerCta, { color: theme.approvalCardText }]}>去处理</Text>
        </Pressable>
      )}

      <View style={styles.flex}>
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={styles.thread}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          onScrollBeginDrag={() => {
            isUserDraggingRef.current = true;
            userGestureActiveRef.current = true;
          }}
          onScroll={handleScroll}
          onScrollEndDrag={handleScrollEndDrag}
          onMomentumScrollEnd={handleMomentumScrollEnd}
          onContentSizeChange={handleContentSizeChange}
          scrollEventThrottle={32}
        >
          {loading && messages.length === 0 ? (
            <View style={styles.centerEmpty}>
              <ActivityIndicator size="small" color={theme.text3} />
              <Text style={[styles.emptyDesc, { color: theme.text3 }]}>正在加载会话…</Text>
            </View>
          ) : loadError && messages.length === 0 ? (
            <View style={styles.centerEmpty}>
              <Text style={[styles.emptyTitle, { color: theme.text1 }]}>加载会话失败</Text>
              <Text style={[styles.emptyDesc, { color: theme.text3 }]}>{loadError}</Text>
              {onRetryLoad && (
                <Pressable
                  style={[
                    styles.retryBtn,
                    { backgroundColor: theme.chrome, borderColor: theme.border, borderWidth: 1 },
                  ]}
                  onPress={onRetryLoad}
                >
                  <Text style={[styles.retryBtnText, { color: theme.text1 }]}>重新加载</Text>
                </Pressable>
              )}
            </View>
          ) : turns.length === 0 && !showLive ? (
            <View style={styles.centerEmpty}>
              <Text style={[styles.emptyTitle, { color: theme.text1 }]}>
                {conversation.title || '新会话'}
              </Text>
              <Text style={[styles.emptyDesc, { color: theme.text3 }]}>
                发送消息开始对话
              </Text>
            </View>
          ) : (
            <>
              {turns.map((turn, idx) => {
                if (turn.kind === 'user') {
                  return (
                    <UserTurnRow
                      key={turn.key}
                      content={turn.message.content}
                      theme={theme}
                    />
                  );
                }

                const attachLive = showLive && idx === turns.length - 1;
                return (
                  <AssistantTurnCard
                    key={turn.key}
                    messages={turn.messages}
                    orphanResults={turn.orphanResults}
                    toolResults={toolResults}
                    theme={theme}
                    isLive={attachLive}
                    streamingText={attachLive ? streamingText : ''}
                    streamingThinking={attachLive ? streamingThinking : ''}
                    streamingTools={attachLive ? streamingTools : EMPTY_STREAM_TOOLS}
                  />
                );
              })}

              {needsStandaloneLiveTurn && (
                <AssistantTurnCard
                  messages={EMPTY_MESSAGES}
                  orphanResults={EMPTY_MESSAGES}
                  toolResults={toolResults}
                  theme={theme}
                  isLive
                  streamingText={streamingText}
                  streamingThinking={streamingThinking}
                  streamingTools={streamingTools}
                />
              )}
            </>
          )}
        </ScrollView>

        {showScrollDown && (
          <Pressable
            style={[
              styles.scrollDownBtn,
              shadow,
              {
                backgroundColor: theme.chrome,
                borderColor: theme.borderStrong,
                borderWidth: 1,
              },
            ]}
            onPress={() => scrollToBottom(true)}
            hitSlop={8}
          >
            <View pointerEvents="none">
              <ArrowDown size={17} color={theme.text1} />
            </View>
          </Pressable>
        )}
      </View>

      <View
        style={[
          styles.dock,
          {
            paddingBottom: Math.max(insets.bottom, 10),
            backgroundColor: theme.tabBarBg,
            borderTopColor: theme.divider,
          },
        ]}
      >
        {sendError ? (
          <View style={[styles.errorBar, { backgroundColor: theme.dangerSoft }]}>
            <Text style={[styles.errorText, { color: theme.danger }]}>{sendError}</Text>
          </View>
        ) : null}

        {canContinue && !running && canWrite && phase === 'online' && (
          <Pressable
            style={[
              styles.continueBar,
              { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder },
            ]}
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              void onContinue();
            }}
          >
            <Play size={13} color={theme.accent} />
            <Text style={[styles.continueText, { color: theme.accent }]}>从上次断点继续执行</Text>
          </Pressable>
        )}

        {canWrite ? (
          <View
            style={[
              styles.composerCard,
              shadow,
              {
                backgroundColor: theme.chrome,
                borderColor: theme.borderStrong,
                borderWidth: theme.borderWidth,
                borderRadius: Math.max(theme.cardRadius, 20),
              },
            ]}
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.pillRow}
            >
              {models.length > 0 && (
                <Pressable
                  style={[styles.ctrlPill, { backgroundColor: theme.canvas, borderColor: theme.border }]}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onOpenModelPicker();
                  }}
                >
                  <Cpu size={12} color={theme.text2} />
                  <Text numberOfLines={1} style={[styles.ctrlPillText, { color: theme.text2 }]}>
                    {activeModel?.name || '默认模型'}
                  </Text>
                  <ChevronDown size={12} color={theme.text3} />
                </Pressable>
              )}

              <Pressable
                style={[styles.ctrlPill, { backgroundColor: theme.canvas, borderColor: theme.border }]}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onOpenThinkingPicker();
                }}
              >
                <Brain size={12} color={theme.text2} />
                <Text style={[styles.ctrlPillText, { color: theme.text2 }]}>
                  {THINKING_SHORT[selectedThinking] || `思考 · ${selectedThinking}`}
                </Text>
                <ChevronDown size={12} color={theme.text3} />
              </Pressable>

              <Pressable
                style={[
                  styles.ctrlPill,
                  {
                    backgroundColor: workBadge > 0 ? theme.accentSoft : theme.canvas,
                    borderColor: workBadge > 0 ? theme.accentBorder : theme.border,
                  },
                ]}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onOpenWorkSheet();
                }}
              >
                <FolderKanban size={12} color={workBadge > 0 ? theme.accent : theme.text2} />
                <Text
                  style={[
                    styles.ctrlPillText,
                    { color: workBadge > 0 ? theme.accent : theme.text2 },
                  ]}
                >
                  {workBadge > 0 ? `工作区 · ${workBadge}` : '工作区'}
                </Text>
              </Pressable>
            </ScrollView>

            <View style={styles.inputRow}>
              <TextInput
                style={[styles.input, { color: theme.text1 }]}
                placeholder={running ? '输入追问并加入队列…' : '给本机 Pi Studio 发消息…'}
                placeholderTextColor={theme.text3}
                value={draft}
                onChangeText={setDraft}
                multiline
                maxLength={12000}
                editable={phase === 'online'}
                blurOnSubmit={false}
              />

              {showStopAction ? (
                <Pressable
                  style={({ pressed }) => [
                    styles.circleBtn,
                    {
                      backgroundColor: theme.dangerSoft,
                      borderColor: theme.dangerBorder,
                      borderWidth: 1,
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                  hitSlop={6}
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                    void onInterrupt();
                  }}
                >
                  <View pointerEvents="none">
                    <Square size={12} color={theme.danger} fill={theme.danger} />
                  </View>
                </Pressable>
              ) : (
                <Pressable
                  style={({ pressed }) => [
                    styles.circleBtn,
                    {
                      backgroundColor: theme.primaryBtn,
                      borderColor: theme.border,
                      borderWidth: theme.id === 'paper-pop' ? theme.borderWidth : 0,
                      opacity: sendDisabled ? 0.3 : pressed ? 0.75 : 1,
                    },
                  ]}
                  disabled={sendDisabled}
                  hitSlop={6}
                  onPress={() => void submitText(draft)}
                >
                  <View pointerEvents="none">
                    <ArrowUp size={18} color={theme.onPrimaryBtn} strokeWidth={2.4} />
                  </View>
                </Pressable>
              )}
            </View>
          </View>
        ) : (
          <Text style={[styles.readonlyNote, { color: theme.text3 }]}>
            当前设备仅有只读权限，可在桌面端开启写入权限。
          </Text>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    gap: 10,
    zIndex: 20,
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topRightSpacer: {
    width: 40,
    height: 40,
  },
  topCenter: { flex: 1, minWidth: 0, overflow: 'hidden', alignItems: 'center' },
  topTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  dot: { width: 7, height: 7, borderRadius: 4 },
  topTitle: { fontSize: 15.5, fontWeight: '600', flexShrink: 1 },
  topSub: { fontSize: 11.5, marginTop: 1 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: 1,
    gap: 10,
  },
  bannerLeft: { flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 },
  bannerText: { fontSize: 13 },
  bannerCta: { fontSize: 13, fontWeight: '700' },
  thread: { paddingHorizontal: 18, paddingTop: 18, paddingBottom: 28, gap: 22 },
  centerEmpty: { alignItems: 'center', paddingVertical: 84, paddingHorizontal: 24, gap: 8 },
  emptyTitle: { fontSize: 16.5, fontWeight: '600', textAlign: 'center' },
  emptyDesc: { fontSize: 13.5, textAlign: 'center', lineHeight: 20 },
  retryBtn: {
    marginTop: 8,
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 999,
  },
  retryBtnText: { fontSize: 13.5, fontWeight: '600' },
  imageAttachmentPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    alignSelf: 'flex-start',
    marginTop: 4,
  },
  imageAttachmentText: { fontSize: 12.5 },
  userRow: { alignItems: 'flex-end' },
  userBubble: {
    maxWidth: '85%',
    borderRadius: 20,
    borderBottomRightRadius: 6,
    paddingHorizontal: 15,
    paddingVertical: 11,
    overflow: 'hidden',
  },
  userText: { fontSize: 15, lineHeight: 22.5 },
  assistantBlock: { gap: 9, width: '100%', minWidth: 0 },
  assistantHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  assistantLabel: { fontSize: 13.5, fontWeight: '600' },
  assistantModel: { fontSize: 11.5, flexShrink: 1 },
  assistantBody: { gap: 10, width: '100%', minWidth: 0 },
  msgActionBar: { flexDirection: 'row', alignItems: 'center', marginTop: 2 },
  msgActionBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 3, paddingRight: 8 },
  msgActionText: { fontSize: 12 },
  liveStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  liveStatusText: { fontSize: 11, fontWeight: '600' },
  pulseDot: { width: 6, height: 6, borderRadius: 3 },
  thinkingPlaceholder: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 13,
    paddingVertical: 10,
    alignSelf: 'flex-start',
  },
  thinkingPlaceholderText: { fontSize: 13.5 },
  stepLeadingIcon: {
    width: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thinkingCard: { width: '100%', overflow: 'hidden' },
  thinkingHeader: {
    height: 42,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
  },
  thinkingTitle: { fontSize: 13, fontWeight: '600', flexShrink: 1 },
  thinkingLiveViewport: {
    maxHeight: 132,
    borderTopWidth: 1,
    overflow: 'hidden',
  },
  thinkingBodyInner: {
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  thinkingBody: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderTopWidth: 1,
    overflow: 'hidden',
  },
  toolCard: { width: '100%', overflow: 'hidden' },
  toolHeaderRow: {
    height: 42,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    minWidth: 0,
  },
  toolInlineMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  toolBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    flexShrink: 0,
  },
  toolBadgeText: { fontSize: 10, fontWeight: '700' },
  toolName: { flexShrink: 1, fontSize: 13, fontWeight: '600' },
  toolArgsInline: { flex: 1, flexShrink: 1, minWidth: 0, fontSize: 12 },
  toolRightMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  toolStatusText: { fontSize: 11.5, fontWeight: '500' },
  toolResultBody: { padding: 11, borderTopWidth: 1, overflow: 'hidden' },
  toolExpandedCmd: { fontSize: 12, lineHeight: 18, fontWeight: '500' },
  toolResultText: { fontSize: 12, lineHeight: 18 },
  scrollDownBtn: {
    position: 'absolute',
    right: 16,
    bottom: 14,
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dock: { paddingHorizontal: 12, paddingTop: 8, borderTopWidth: 1, gap: 8 },
  errorBar: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  errorText: { fontSize: 13 },
  continueBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 11,
    borderWidth: 1,
    paddingVertical: 9,
  },
  continueText: { fontSize: 13, fontWeight: '600' },
  composerCard: { paddingHorizontal: 12, paddingVertical: 8, gap: 6 },
  pillRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  ctrlPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 190,
  },
  ctrlPillText: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: {
    flex: 1,
    fontSize: 15.5,
    lineHeight: 22,
    maxHeight: 116,
    minHeight: 34,
    paddingTop: 6,
    paddingBottom: 6,
  },
  circleBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  readonlyNote: { textAlign: 'center', fontSize: 13, paddingVertical: 10 },
});
