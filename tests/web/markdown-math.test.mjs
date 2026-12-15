import test from 'node:test';
import assert from 'node:assert/strict';
import katex from 'katex';
import { decodeMathCodeToken, protectMarkdownMath } from '../../web/src/shared/markdown/markdown-math.ts';

function extractCodeTokens(markdown) {
  const matches = [...markdown.matchAll(/`([^`]+)`/g)];
  return matches.map((m) => decodeMathCodeToken(m[1])).filter(Boolean);
}

test('protectMarkdownMath extracts inline, display, table, and bold LaTeX formulas cleanly', () => {
  const sample = [
    '| 公式 | 表达式 |',
    '| --- | --- |',
    '| 和角公式 | $\\cos(a\\pm b)=\\cos a\\cos b\\mp\\sin a\\sin b$ |',
    '| 绝对值 | $|x| + \\|A\\|$ |',
    '',
    '$$\\cos x=\\sum_{n=0}^{\\infty}\\frac{(-1)^n x^{2n}}{(2n)!}=1-\\frac{x^2}{2!}+\\frac{x^4}{4!}-\\cdots$$',
    '',
    '**欧拉公式**：$e^{ix}=\\cos x+i\\sin x$，因此',
    '',
    '$$\\cos\\theta = \\frac{\\text{邻边}}{\\text{斜边}}$$',
    '',
    '- **注意与双曲余弦 $\\cosh$ 区分**：$\\cosh x=\\dfrac{e^x+e^{-x}}{2}$，值域 $[1,+\\infty)$。',
    '- 行内括号语法 \\(\\sin^2\\theta + \\cos^2\\theta = 1\\) 与块级 \\[E = mc^2\\]。',
  ].join('\n');

  const protectedMd = protectMarkdownMath(sample);
  const tokens = extractCodeTokens(protectedMd);
  assert.equal(tokens.length, 10);

  // Verify table pipe was escaped inside the sentinel so GFM table columns stay intact
  const absLine = protectedMd.split('\n')[3];
  assert.equal((absLine.match(/\|/g) || []).length, 3);
  assert.deepEqual(tokens[1], { tex: '|x| + \\|A\\|', display: false });

  // Verify display vs inline classification
  assert.equal(tokens[2].display, true);
  assert.match(tokens[2].tex, /\\sum_\{n=0\}\^\{\\infty\}/);
  assert.equal(tokens[3].display, false);
  assert.equal(tokens[3].tex, 'e^{ix}=\\cos x+i\\sin x');
  assert.equal(tokens[4].display, true);
  assert.equal(tokens[4].tex, '\\cos\\theta = \\frac{\\text{邻边}}{\\text{斜边}}');
  assert.equal(tokens[5].tex, '\\cosh');
  assert.equal(tokens[6].tex, '\\cosh x=\\dfrac{e^x+e^{-x}}{2}');
  assert.equal(tokens[7].tex, '[1,+\\infty)');
  assert.equal(tokens[8].tex, '\\sin^2\\theta + \\cos^2\\theta = 1');
  assert.equal(tokens[9].display, true);
  assert.equal(tokens[9].tex, 'E = mc^2');

  // Verify every extracted formula renders cleanly via KaTeX MathML
  for (const token of tokens) {
    const html = katex.renderToString(token.tex, {
      output: 'mathml',
      displayMode: token.display,
      trust: false,
      throwOnError: true,
      strict: 'ignore',
    });
    assert.match(html, /<math/);
  }
});

test('protectMarkdownMath leaves fenced code, inline code, escaped dollars, and currency amounts untouched', () => {
  const prose = [
    '价格在 $100 左右，区间是 $10 and $20 或 $10-$20，同行代码 `$HOME`，转义 \\$x\\$ 也不解析。',
    '行内代码 `$HOME` 和 `$$not_math$$` 保持原样。',
    '```bash',
    'echo "$PATH" && echo $$',
    '```',
  ].join('\n');

  assert.equal(protectMarkdownMath(prose), prose);
});
