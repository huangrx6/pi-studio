import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Check, Copy } from 'lucide-react-native';
import type { AppTheme } from '../theme';

type Block =
  | { type: 'code'; lang: string; content: string }
  | { type: 'heading'; level: number; content: string }
  | { type: 'quote'; content: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'hr' }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'paragraph'; content: string };

/**
 * Smoothly paces incoming network bursts at 60fps so streaming over cellular / public relay
 * glides cleanly like native typewriter rendering without lagging behind fast outputs.
 */
export function useSmoothStreamingText(target: string, active: boolean): string {
  const [displayed, setDisplayed] = useState(target);
  const targetRef = useRef(target);
  const shownLenRef = useRef(target.length);
  const rafRef = useRef<number | null>(null);

  targetRef.current = target;

  useEffect(() => {
    if (!active || !target) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      shownLenRef.current = target.length;
      setDisplayed(target);
      return;
    }

    setDisplayed((prev) => {
      if (!target.startsWith(prev)) {
        shownLenRef.current = target.length;
        return target;
      }
      shownLenRef.current = prev.length;
      return prev;
    });

    if (rafRef.current !== null) return;

    const tick = () => {
      const full = targetRef.current;
      const cur = shownLenRef.current;
      if (cur >= full.length) {
        rafRef.current = null;
        return;
      }
      const backlog = full.length - cur;
      let step = backlog <= 4 ? backlog : Math.max(2, Math.ceil(backlog / 5));
      let nextLen = Math.min(full.length, cur + step);
      // Avoid splitting UTF-16 surrogate pairs (emoji / CJK ext)
      if (nextLen < full.length) {
        const code = full.charCodeAt(nextLen - 1);
        if (code >= 0xd800 && code <= 0xdbff) {
          nextLen = Math.min(full.length, nextLen + 1);
        }
      }
      shownLenRef.current = nextLen;
      setDisplayed(full.slice(0, nextLen));
      if (nextLen < full.length) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [target, active]);

  useEffect(() => () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  return active ? displayed : target;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isTableDivider(line: string): boolean {
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(line.trim());
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    const fence = /^```([\w-]*)\s*$/.exec(trimmed);
    if (fence) {
      const lang = fence[1] || '';
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        buf.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, content: buf.join('\n') });
      continue;
    }

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && !lines[i].trim().startsWith('```')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, content: heading[2].trim() });
      i += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', content: buf.join('\n') });
      continue;
    }

    if (/^[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    const buf: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^```/.test(lines[i].trim()) &&
      !/^([-*_])\1{2,}$/.test(lines[i].trim()) &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^[-*+]\s+/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i])
    ) {
      buf.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'paragraph', content: buf.join('\n') });
  }

  return blocks;
}

function renderInline(text: string, theme: AppTheme): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <Text
          key={`i-${idx++}`}
          style={{
            fontFamily: theme.monoFont,
            fontSize: 13.5,
            backgroundColor: theme.codeBg,
            color: theme.text1,
          }}
        >
          {` ${token.slice(1, -1)} `}
        </Text>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <Text key={`i-${idx++}`} style={{ fontWeight: '600', color: theme.text1 }}>
          {token.slice(2, -2)}
        </Text>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <Text key={`i-${idx++}`} style={{ fontStyle: 'italic' }}>
          {token.slice(1, -1)}
        </Text>
      );
    } else if (match[2] && match[3]) {
      const url = match[3];
      parts.push(
        <Text
          key={`i-${idx++}`}
          style={{ color: theme.accent, textDecorationLine: 'underline' }}
          onPress={() => void Linking.openURL(url).catch(() => {})}
        >
          {match[2]}
        </Text>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

const CodeBlockCard = React.memo(function CodeBlockCard({
  lang,
  content,
  theme,
}: {
  lang: string;
  content: string;
  theme: AppTheme;
}) {
  const [copied, setCopied] = useState(false);

  async function onCopy() {
    await Clipboard.setStringAsync(content);
    void Haptics.selectionAsync();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <View style={[styles.codeBox, { backgroundColor: theme.codeBg, borderColor: theme.border }]}>
      <View style={[styles.codeHeader, { backgroundColor: theme.codeHeader, borderBottomColor: theme.divider }]}>
        <Text style={[styles.codeLang, { color: theme.text2, fontFamily: theme.monoFont }]}>
          {lang || 'text'}
        </Text>
        <Pressable onPress={() => void onCopy()} style={styles.copyBtn} hitSlop={8}>
          {copied ? <Check size={13} color={theme.ok} /> : <Copy size={13} color={theme.text2} />}
          <Text style={[styles.copyLabel, { color: copied ? theme.ok : theme.text2 }]}>
            {copied ? '已复制' : '复制'}
          </Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.codeScroll}>
        <Text selectable style={[styles.codeText, { color: theme.text1, fontFamily: theme.monoFont }]}>
          {content}
        </Text>
      </ScrollView>
    </View>
  );
});

function measureTextUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 255 ? 2 : 1;
  }
  return units;
}

function computeColumnWidths(headers: string[], rows: string[][]): number[] {
  const colCount = Math.max(
    headers.length,
    ...rows.map((r) => r.length),
    1
  );
  const widths: number[] = [];
  for (let c = 0; c < colCount; c += 1) {
    let maxUnits = measureTextUnits(headers[c] || '');
    for (const row of rows) {
      maxUnits = Math.max(maxUnits, measureTextUnits(row[c] || ''));
    }
    const ideal = Math.round(maxUnits * 7.5 + 26);
    widths.push(Math.max(92, Math.min(210, ideal)));
  }
  return widths;
}

const MarkdownTable = React.memo(function MarkdownTable({
  headers,
  rows,
  theme,
}: {
  headers: string[];
  rows: string[][];
  theme: AppTheme;
}) {
  const colWidths = useMemo(() => computeColumnWidths(headers, rows), [headers, rows]);
  const colCount = colWidths.length;

  return (
    <View style={[styles.tableOuter, { borderColor: theme.border, backgroundColor: theme.chrome }]}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View>
          <View
            style={[
              styles.tableRow,
              { backgroundColor: theme.codeHeader, borderBottomColor: theme.border },
            ]}
          >
            {Array.from({ length: colCount }).map((_, ci) => (
              <View
                key={ci}
                style={[
                  styles.tableCellBox,
                  { width: colWidths[ci] },
                  ci < colCount - 1 && { borderRightWidth: 1, borderRightColor: theme.divider },
                ]}
              >
                <Text selectable style={[styles.tableCellText, styles.tableHead, { color: theme.text1 }]}>
                  {renderInline(headers[ci] || '', theme)}
                </Text>
              </View>
            ))}
          </View>
          {rows.map((row, ri) => (
            <View
              key={ri}
              style={[
                styles.tableRow,
                ri % 2 === 1 && { backgroundColor: theme.subtle },
                ri < rows.length - 1
                  ? { borderBottomColor: theme.divider }
                  : { borderBottomWidth: 0 },
              ]}
            >
              {Array.from({ length: colCount }).map((__, ci) => (
                <View
                  key={ci}
                  style={[
                    styles.tableCellBox,
                    { width: colWidths[ci] },
                    ci < colCount - 1 && { borderRightWidth: 1, borderRightColor: theme.divider },
                  ]}
                >
                  <Text selectable style={[styles.tableCellText, { color: theme.text2 }]}>
                    {renderInline(row[ci] || '', theme)}
                  </Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
});

function blocksEqual(a: Block, b: Block): boolean {
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'hr':
      return true;
    case 'code':
      return b.type === 'code' && a.lang === b.lang && a.content === b.content;
    case 'heading':
      return b.type === 'heading' && a.level === b.level && a.content === b.content;
    case 'quote':
      return b.type === 'quote' && a.content === b.content;
    case 'paragraph':
      return b.type === 'paragraph' && a.content === b.content;
    case 'list':
      if (b.type !== 'list' || a.ordered !== b.ordered || a.items.length !== b.items.length) return false;
      for (let i = 0; i < a.items.length; i += 1) {
        if (a.items[i] !== b.items[i]) return false;
      }
      return true;
    case 'table':
      if (b.type !== 'table' || a.headers.length !== b.headers.length || a.rows.length !== b.rows.length) return false;
      for (let i = 0; i < a.headers.length; i += 1) {
        if (a.headers[i] !== b.headers[i]) return false;
      }
      for (let r = 0; r < a.rows.length; r += 1) {
        if (a.rows[r].length !== b.rows[r].length) return false;
        for (let c = 0; c < a.rows[r].length; c += 1) {
          if (a.rows[r][c] !== b.rows[r][c]) return false;
        }
      }
      return true;
  }
}

const MarkdownBlockItem = React.memo(
  function MarkdownBlockItem({
    block,
    theme,
    compact,
    showCursor,
  }: {
    block: Block;
    theme: AppTheme;
    compact: boolean;
    showCursor: boolean;
  }) {
    const textStyle = compact
      ? [styles.compactBodyText, { color: theme.text2 }]
      : [styles.bodyText, { color: theme.text1 }];
    const bulletStyle = compact
      ? [styles.compactBullet, { color: theme.text3 }]
      : [styles.bullet, { color: theme.text3 }];
    const cursorNode = showCursor ? (
      <Text style={[styles.streamCursor, { color: theme.accent }]}> ▍</Text>
    ) : null;

    if (block.type === 'code') {
      return <CodeBlockCard lang={block.lang} content={block.content} theme={theme} />;
    }
    if (block.type === 'hr') {
      return <View style={[styles.hr, { backgroundColor: theme.divider }]} />;
    }
    if (block.type === 'table') {
      return <MarkdownTable headers={block.headers} rows={block.rows} theme={theme} />;
    }
    if (block.type === 'heading') {
      const size = compact
        ? block.level === 1 ? 14.5 : block.level === 2 ? 13.8 : 13.2
        : block.level === 1 ? 18 : block.level === 2 ? 16.5 : 15;
      return (
        <Text
          selectable
          style={[
            styles.heading,
            compact && styles.compactHeading,
            { fontSize: size, color: compact ? theme.text2 : theme.text1 },
          ]}
        >
          {renderInline(block.content, theme)}
          {cursorNode}
        </Text>
      );
    }
    if (block.type === 'quote') {
      return (
        <View style={[styles.quote, { borderLeftColor: theme.borderStrong }]}>
          <Text selectable style={[textStyle, styles.shrinkText, { color: theme.text2 }]}>
            {renderInline(block.content, theme)}
            {cursorNode}
          </Text>
        </View>
      );
    }
    if (block.type === 'list') {
      return (
        <View style={[styles.list, compact && styles.compactList]}>
          {block.items.map((item, itemIdx) => (
            <View key={itemIdx} style={styles.listRow}>
              <Text style={bulletStyle}>
                {block.ordered ? `${itemIdx + 1}.` : '•'}
              </Text>
              <Text selectable style={[textStyle, styles.listText]}>
                {renderInline(item, theme)}
                {showCursor && itemIdx === block.items.length - 1 ? cursorNode : null}
              </Text>
            </View>
          ))}
        </View>
      );
    }
    return (
      <Text selectable style={[textStyle, styles.shrinkText]}>
        {renderInline(block.content, theme)}
        {cursorNode}
      </Text>
    );
  },
  (prev, next) =>
    prev.compact === next.compact &&
    prev.showCursor === next.showCursor &&
    prev.theme.id === next.theme.id &&
    blocksEqual(prev.block, next.block)
);

export const MarkdownText = React.memo(function MarkdownText({
  text,
  theme,
  compact = false,
  streaming = false,
}: {
  text: string;
  theme: AppTheme;
  compact?: boolean;
  streaming?: boolean;
}) {
  const renderedText = useSmoothStreamingText(text, streaming);
  const blocks = useMemo(() => parseBlocks(renderedText), [renderedText]);

  return (
    <View style={[styles.root, compact && styles.compactRoot]}>
      {blocks.map((block, idx) => (
        <MarkdownBlockItem
          key={idx}
          block={block}
          theme={theme}
          compact={compact}
          showCursor={streaming && idx === blocks.length - 1}
        />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  root: { gap: 8, width: '100%', minWidth: 0 },
  compactRoot: { gap: 5 },
  bodyText: { fontSize: 15, lineHeight: 23.5, letterSpacing: -0.1 },
  compactBodyText: { fontSize: 13, lineHeight: 20, letterSpacing: -0.05 },
  shrinkText: { flexShrink: 1 },
  streamCursor: { fontSize: 13.5, fontWeight: '700' },
  heading: { fontWeight: '600', letterSpacing: -0.25, marginTop: 8, marginBottom: 2, flexShrink: 1 },
  compactHeading: { marginTop: 4, marginBottom: 1 },
  hr: { height: 1, marginVertical: 8 },
  quote: { borderLeftWidth: 2.5, paddingLeft: 12, paddingVertical: 2, minWidth: 0 },
  list: { gap: 5, minWidth: 0 },
  compactList: { gap: 3 },
  listRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, minWidth: 0 },
  bullet: { fontSize: 14.5, lineHeight: 23.5, width: 18, textAlign: 'right' },
  compactBullet: { fontSize: 12.5, lineHeight: 20, width: 16, textAlign: 'right' },
  listText: { flex: 1, flexShrink: 1, minWidth: 0 },
  codeBox: { width: '100%', borderRadius: 13, borderWidth: 1, overflow: 'hidden', marginVertical: 4 },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  codeLang: { fontSize: 12, flexShrink: 1 },
  copyBtn: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  copyLabel: { fontSize: 12, fontWeight: '500' },
  codeScroll: { padding: 13 },
  codeText: { fontSize: 13, lineHeight: 20 },
  tableOuter: { width: '100%', borderRadius: 12, borderWidth: 1, overflow: 'hidden', marginVertical: 4 },
  tableRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: 'transparent' },
  tableCellBox: { paddingHorizontal: 11, paddingVertical: 9, justifyContent: 'flex-start' },
  tableCellText: { fontSize: 13.5, lineHeight: 20 },
  tableHead: { fontWeight: '600' },
});
