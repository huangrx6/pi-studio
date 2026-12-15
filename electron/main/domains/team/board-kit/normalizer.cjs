'use strict';

// Adaptive positional & prop normalizer for Weave Board Visual Kit.
// Tolerates harmless LLM quirks (variant aliases, varied row arities, numeric strings)
// while never masking invalid types (nested arrays/objects) or unsafe paths.
const {
  CLOCK_VARIANTS,
  CALENDAR_VARIANTS,
  GAUGE_VARIANTS,
  METRICS_VARIANTS,
  CHART_KINDS,
  TABLE_VARIANTS,
  FLOW_VARIANTS,
  MINDMAP_VARIANTS,
  LAYERS_VARIANTS,
  MATRIX_VARIANTS,
  CARDS_VARIANTS,
  TIMELINE_VARIANTS,
  PROCON_VARIANTS,
  DIFF_VARIANTS,
  NOTE_TONES,
  PATTERN_NAMES,
  ILLUSTRATION_NAMES,
} = require('./catalog.cjs');

const isScalar = value => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

// Compare decimal values after a JS round trip. Ignore notation differences
// (0.10, 1e-1) without converting the original significand to a Number.
function decimalKey(raw) {
  const [mantissa, exponent = '0'] = raw.toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.replace(/^[+-]/, '').split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  let end = digits.length;
  while (digits[end - 1] === '0') end--;
  return (raw.startsWith('-') ? '-' : '') + digits.slice(0, end) + 'e' +
    (Number(exponent) - fraction.length + digits.length - end);
}

function isExactJsNumber(raw, value) {
  return typeof raw === 'string' && !!raw.trim() && Number.isFinite(value)
    && (!Number.isInteger(value) || Number.isSafeInteger(value))
    && decimalKey(raw.trim()) === decimalKey(String(value));
}

// JSON.parse supplies the original lexeme for primitive values. Keep the
// same precision policy for streamed and final editor operations as for DSL.
function parseBoardJson(text) {
  return JSON.parse(text, (_key, value, context) =>
    typeof value === 'number' && !isExactJsNumber(context.source, value) ? context.source : value);
}

function trimStr(value) {
  return typeof value === 'string' ? value.trim() : value;
}

function scalarToStr(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return value;
}

function joinScalars(values, sep) {
  return values.map(v => String(v ?? '').trim()).filter(Boolean).join(sep);
}

function pickEnum(raw, allowed, fallback, aliases = {}) {
  if (typeof raw !== 'string') return fallback;
  const key = raw.trim().toLowerCase();
  const mapped = aliases[key] || key;
  return allowed.includes(mapped) ? mapped : fallback;
}

const ENUM_RULES = {
  Clock: { idx: 2, allowed: CLOCK_VARIANTS, fallback: 'analog', aliases: { dial: 'analog', watch: 'analog', led: 'digital', timer: 'countdown', timezone: 'world', zones: 'world' } },
  Calendar: { idx: 2, allowed: CALENDAR_VARIANTS, fallback: 'tearoff', aliases: { card: 'tearoff', date: 'tearoff', grid: 'month', agenda: 'schedule', day: 'schedule', span: 'range' } },
  Gauge: { idx: 2, allowed: GAUGE_VARIANTS, fallback: 'dial', aliases: { meter: 'dial', speed: 'dial', speedometer: 'dial', arc: 'dial', circle: 'ring', progress: 'ring', bar: 'segments', level: 'battery', temp: 'thermometer', water: 'thermometer' } },
  Metrics: { idx: 1, allowed: METRICS_VARIANTS, fallback: 'cards', aliases: { grid: 'cards', kpi: 'hero', big: 'hero', inline: 'compact', row: 'compact', counter: 'flip' } },
  Chart: { idx: 1, allowed: CHART_KINDS, fallback: null, aliases: { column: 'bar', columns: 'bar', donut: 'pie', doughnut: 'pie', heat: 'heatmap', matrix: 'heatmap' } },
  Table: { idx: 3, allowed: TABLE_VARIANTS, fallback: 'default', aliases: { dense: 'compact', normal: 'default' } },
  Flow: { idx: 2, allowed: FLOW_VARIANTS, fallback: 'lr', aliases: { horizontal: 'lr', vertical: 'tb', td: 'tb', loop: 'cycle', ring: 'cycle' } },
  MindMap: { idx: 3, allowed: MINDMAP_VARIANTS, fallback: 'tree', aliases: { horizontal: 'tree', mind: 'radial', star: 'radial' } },
  Layers: { idx: 2, allowed: LAYERS_VARIANTS, fallback: 'stack', aliases: { tiered: 'stack', triangle: 'pyramid', onion: 'concentric', rings: 'concentric' } },
  Matrix: { idx: 2, allowed: MATRIX_VARIANTS, fallback: 'quadrant', aliases: { '2x2': 'quadrant', quad: 'quadrant', table: 'grid', score: 'grid' } },
  Cards: { idx: 2, allowed: CARDS_VARIANTS, fallback: 'grid', aliases: { cards: 'grid', person: 'profile', people: 'profile', character: 'profile', quotes: 'quote', faq: 'accordion', qa: 'accordion' } },
  Timeline: { idx: 2, allowed: TIMELINE_VARIANTS, fallback: 'vertical', aliases: { list: 'vertical', roadmap: 'horizontal', milestones: 'horizontal', alt: 'zigzag', story: 'zigzag' } },
  ProCon: { idx: 3, allowed: PROCON_VARIANTS, fallback: 'balance', aliases: { scale: 'balance', columns: 'split', versus: 'split', vs: 'split' } },
  Diff: { idx: 2, allowed: DIFF_VARIANTS, fallback: 'split', aliases: { side: 'split', list: 'inline', unified: 'inline' } },
  Note: { idx: 2, allowed: NOTE_TONES, fallback: 'info', aliases: { tip: 'info', hint: 'info', warn: 'warning', caution: 'warning', error: 'danger', critical: 'danger', ok: 'success', good: 'success' } },
};

// Pre-SDK positional normalization so enum validation inside @openuidev/lang-core never rejects safe aliases.
function coerceBooleans(name, values) {
  const mapVal = v => {
    if (typeof v === 'boolean') {
      if (name === 'Checklist') return v ? 'done' : 'todo';
      return v ? '是' : '否';
    }
    if (Array.isArray(v)) return v.map(mapVal);
    return v;
  };
  return values.map(mapVal);
}

function normalizeCallArgs(name, normalized) {
  const out = coerceBooleans(name, normalized.slice());
  const rule = ENUM_RULES[name];
  // Tolerate LLM putting variant before the data array, e.g. Flow("标题", "lr", [[...]]) or Metrics("cards", [[...]]).
  if (name === 'Metrics' && out.length >= 2 && typeof out[0] === 'string' && Array.isArray(out[1])) {
    const asVariant = pickEnum(out[0], rule.allowed, null, rule.aliases);
    if (asVariant && out.length === 2) {
      out[0] = out[1];
      out[1] = asVariant;
    } else if (out.length === 2 || (out.length === 3 && typeof out[2] === 'string')) {
      // Model passed an extra leading title: Metrics("关键指标", [[...]], "cards") -> Metrics([[...]], "cards").
      out.shift();
    }
  } else if (rule && rule.idx === 2 && out.length >= 3 && typeof out[1] === 'string' && Array.isArray(out[2])) {
    const asVariant = pickEnum(out[1], rule.allowed, null, rule.aliases);
    if (asVariant) {
      out[1] = out[2];
      out[2] = asVariant;
    }
  } else if (rule && (name === 'Table' || name === 'ProCon') && out.length >= 4 && typeof out[1] === 'string' && Array.isArray(out[2]) && Array.isArray(out[3])) {
    const asVariant = pickEnum(out[1], rule.allowed, null, rule.aliases);
    if (asVariant) {
      const rest = out.slice(4);
      out.splice(1, out.length - 1, out[2], out[3], asVariant, ...rest);
    }
  }
  if (rule && typeof out[rule.idx] === 'string') {
    const picked = pickEnum(out[rule.idx], rule.allowed, rule.fallback, rule.aliases);
    if (picked) out[rule.idx] = picked;
  }
  if (name === 'Formula' && out.length === 2) {
    out.push('');
  }
  if (name === 'Note' && out.length === 1) {
    out.unshift('要点');
  }
  if (name === 'HeroBanner') {
    if (out.length === 1) out.push('');
    if (typeof out[2] === 'string') {
      out[2] = pickEnum(out[2], ILLUSTRATION_NAMES, 'architecture', {
        arch: 'architecture', system: 'architecture', chart: 'analytics', data: 'analytics',
        robot: 'ai', agent: 'ai', llm: 'ai', people: 'team', collab: 'team',
        history: 'timeline', roadmap: 'timeline', dev: 'code', engineering: 'code',
        shield: 'security', lock: 'security', rocket: 'launch', release: 'launch',
        book: 'reading', story: 'reading', choice: 'decision', compare: 'decision',
        explore: 'search', plan: 'planning', schedule: 'planning',
      });
    }
    if (typeof out[3] === 'string') {
      out[3] = pickEnum(out[3], PATTERN_NAMES, 'dots', {
        dot: 'dots', lines: 'diagonal', stripe: 'diagonal', stripes: 'diagonal',
        topography: 'topo', map: 'topo', tech: 'circuit', wave: 'waves', plus: 'cross',
      });
    }
  }
  return out;
}

function normalizeChart(props) {
  if (!props || typeof props !== 'object') return props;
  const kind = pickEnum(props.kind, CHART_KINDS, props.kind, ENUM_RULES.Chart.aliases);
  if (!Array.isArray(props.labels) || !Array.isArray(props.series)) return { ...props, kind };
  const labels = props.labels.map(x => (typeof x === 'number' && Number.isFinite(x)) ? String(x) : x);
  const series = props.series.map(row => !Array.isArray(row) ? row : row.map((x, i) => {
    if (!i || typeof x !== 'string' || !/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(x.trim())) return x;
    const n = Number(x);
    return isExactJsNumber(x, n) ? n : x;
  }));
  return { ...props, kind, labels, series };
}

function normalizeBlockProps(name, rawProps) {
  if (!rawProps || typeof rawProps !== 'object') return rawProps;
  const props = name === 'Chart' ? normalizeChart(rawProps) : { ...rawProps };

  if (props.title !== undefined) props.title = scalarToStr(props.title);
  if (props.subtitle !== undefined) props.subtitle = scalarToStr(props.subtitle);
  if (props.badge !== undefined) props.badge = scalarToStr(props.badge);
  if (props.anchor !== undefined) props.anchor = scalarToStr(props.anchor);
  if (props.center !== undefined) props.center = scalarToStr(props.center);
  if (props.body !== undefined) props.body = scalarToStr(props.body);

  if (name === 'Note' && typeof props.tone === 'string') {
    props.tone = pickEnum(props.tone, NOTE_TONES, 'info', ENUM_RULES.Note.aliases);
  }
  if (name === 'Formula') {
    if (props.latex !== undefined) props.latex = scalarToStr(props.latex);
    props.explanation = props.explanation === undefined ? '' : scalarToStr(props.explanation);
  }
  if (name === 'Code') {
    if (props.language !== undefined) props.language = scalarToStr(props.language);
  }
  if (Array.isArray(props.columns) && name === 'Table') {
    props.columns = props.columns.map(c => scalarToStr(c));
  }
  if (Array.isArray(props.columns) && name === 'Kanban') {
    props.columns = props.columns.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      if (row.length === 1) return [trimStr(row[0]), ''];
      return row.map(c => trimStr(c));
    });
  }
  if (Array.isArray(props.questions)) {
    props.questions = props.questions.map(q => scalarToStr(q));
  }
  if (Array.isArray(props.axes)) {
    props.axes = props.axes.map(a => scalarToStr(a));
  }
  if (Array.isArray(props.overlap)) {
    props.overlap = props.overlap.map(a => scalarToStr(a));
  }
  if (Array.isArray(props.pros)) {
    props.pros = props.pros.map(a => scalarToStr(a));
  }
  if (Array.isArray(props.cons)) {
    props.cons = props.cons.map(a => scalarToStr(a));
  }
  if (Array.isArray(props.branches)) {
    props.branches = props.branches.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      return row.map(c => trimStr(c));
    });
  }
  if (Array.isArray(props.sets)) {
    props.sets = props.sets.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      if (row.length === 1) return [trimStr(row[0]), ''];
      return row.map(c => trimStr(c));
    });
  }
  if (Array.isArray(props.events)) {
    props.events = props.events.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      if (row.length === 1) return ['', trimStr(row[0])];
      if (row.length > 3) return [trimStr(row[0]), trimStr(row[1]), joinScalars(row.slice(2), ' · ')];
      return row.map(c => trimStr(c));
    });
  }
  if (Array.isArray(props.tiers)) {
    props.tiers = props.tiers.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      if (row.length === 1) return [trimStr(row[0]), ''];
      if (row.length > 3) return [trimStr(row[0]), trimStr(row[1]), joinScalars(row.slice(2), '、')];
      return row.map(c => trimStr(c));
    });
  }
  if (Array.isArray(props.rows)) {
    props.rows = props.rows.map(row => (Array.isArray(row) ? row.map(c => trimStr(c)) : row));
  }
  if (Array.isArray(props.messages)) {
    props.messages = props.messages.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      if (row.length === 2) return [trimStr(row[0]), '', trimStr(row[1])];
      if (row.length > 4) return [trimStr(row[0]), joinScalars(row.slice(1, -2), ' · '), trimStr(row[row.length - 2]), trimStr(row[row.length - 1])];
      return row.map(c => trimStr(c));
    });
  }
  if (Array.isArray(props.tasks)) {
    props.tasks = props.tasks.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      if (row.length === 2) return [trimStr(row[0]), trimStr(row[1]), trimStr(row[1])];
      if (row.length > 5) return [trimStr(row[0]), trimStr(row[1]), trimStr(row[2]), joinScalars(row.slice(3, -1), ' · '), trimStr(row[row.length - 1])];
      return row.map(c => trimStr(c));
    });
  }
  if (Array.isArray(props.edges)) {
    props.edges = props.edges.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      if (row.length === 2) return [trimStr(row[0]), '', trimStr(row[1])];
      if (row.length > 3) return [trimStr(row[0]), joinScalars(row.slice(1, -1), ' · '), trimStr(row[row.length - 1])];
      return row.map(c => trimStr(c));
    });
  }
  if (Array.isArray(props.options)) {
    props.options = props.options.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      if (row.length === 2) return [trimStr(row[0]), trimStr(row[1]), ''];
      if (row.length > 3) return [trimStr(row[0]), trimStr(row[1]), joinScalars(row.slice(2), ' · ')];
      return row.map(c => trimStr(c));
    });
  }
  if (Array.isArray(props.items)) {
    props.items = props.items.map(row => {
      if (!Array.isArray(row) || !row.every(isScalar)) return row;
      if (name === 'Steps') {
        if (row.length === 1) return [trimStr(row[0]), ''];
        if (row.length === 2) return [trimStr(row[0]), trimStr(row[1])];
        return [joinScalars(row.slice(0, 2), ' · '), joinScalars(row.slice(2), ' · ')];
      }
      if (name === 'Diff') {
        if (row.length === 2) return ['变更', trimStr(row[0]), trimStr(row[1])];
        if (row.length > 3) return [trimStr(row[0]), trimStr(row[1]), joinScalars(row.slice(2), ' · ')];
        return row.map(c => trimStr(c));
      }
      if (name === 'SpecSheet') {
        if (row.length === 1) return [trimStr(row[0]), ''];
        if (row.length > 3) return [trimStr(row[0]), joinScalars(row.slice(1, -1), ' · '), trimStr(row[row.length - 1])];
        return row.map(c => trimStr(c));
      }
      if (name === 'Checklist') {
        if (row.length > 3) return [trimStr(row[0]), trimStr(row[1]), joinScalars(row.slice(2), ' · ')];
        return row.map(c => trimStr(c));
      }
      if (['Cards', 'Metrics', 'Clock', 'Calendar', 'Gauge', 'Matrix', 'StatusBoard'].includes(name)) {
        if (['Cards', 'Gauge', 'Matrix', 'StatusBoard', 'Metrics'].includes(name) && row.length === 1) {
          return [trimStr(row[0]), ''];
        }
        if (row.length > 4) {
          return [trimStr(row[0]), trimStr(row[1]), joinScalars(row.slice(2, -1), ' · '), trimStr(row[row.length - 1])];
        }
        return row.map(c => trimStr(c));
      }
      return row.map(c => trimStr(c));
    });
  }
  return props;
}

module.exports = {
  parseBoardJson,
  isExactJsNumber,
  trimStr,
  scalarToStr,
  normalizeCallArgs,
  normalizeBlockProps,
};
