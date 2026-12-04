import { useMemo, useState } from 'react';
import { Bot } from 'lucide-react';
import { useVisualStyle } from '../../shared/lib/visual-style';
import './styles/team-bot-avatar.css';

const portraits = import.meta.glob<string>('./avatars/*.webp', { eager: true, import: 'default' });
const popPortraits = import.meta.glob<string>('./avatars/pop3d/*.webp', { eager: true, import: 'default' });
const portraitPaths = Object.keys(portraits).sort((a, b) => a.localeCompare(b));

export type AvatarStylePack = 'anime' | 'mecha';

const AVATAR_LABELS: Record<string, string> = {
  'anime-lead-mina': '深蓝架构师 · Mina',
  'anime-reviewer-sora': '银发审阅官 · Sora',
  'anime-dev-hana': '珊瑚全栈 · Hana',
  'anime-backend-ren': '松绿后端 · Ren',
  'anime-design-momo': '粉贝雷设计 · Momo',
  'anime-sec-kai': '墨蓝安全官 · Kai',
  'anime-qa-yuzu': '元气测开 · Yuzu',
  'anime-ai-rei': '星紫研究员 · Rei',
  'anime-ops-haru': '疾风运维 · Haru',
  'anime-neko-rin': '猫耳前端 · Rin',
  'anime-fox-leo': '狐耳架构 · Leo',
  'anime-cyber-nova': '赛博极客 · Nova',
  'anime-samurai-jin': '静谧主程 · Jin',
  'anime-writer-saki': '暖咖文档 · Saki',
  'anime-bunny-mei': '兔耳速攻 · Mei',
  'anime-pet-shiba': '柴犬程序员 · Mochi',
  'anime-pet-kuro': '黑猫架构师 · Kuro',
  'anime-pet-panda': '小熊猫侦察 · Pao',
  'bot-cobalt-visor': '钴蓝领航员',
  'bot-amber-lens': '琥珀侦察机',
  'bot-mint-cube': '薄荷工程师',
  'bot-coral-ears': '珊瑚编排者',
  'bot-obsidian-owl': '曜黑审阅官',
  'bot-violet-orb': '星紫悬浮核',
  'bot-jade-cat': '翡翠机甲猫',
  'bot-copper-retro': '赤铜终端机',
  'bot-slate-knight': '板岩守卫者',
  'bot-fox-mech': '赤狐快攻手',
  'bot-octo-coder': '章鱼多线程',
  'bot-panda-core': '熊猫稳健核',
  'bot-astro-helm': '宇航探索者',
  'bot-shiba-scout': '柴犬测试员',
  'bot-duck-debug': '橡皮鸭调试',
  'bot-bear-ops': '泰迪运维官',
  'bot-bunny-fast': '灵兔极速版',
  'bot-whale-architect': '蓝鲸架构师',
};

function fallbackPortraitPath(id?: string): string | undefined {
  if (!portraitPaths.length) return undefined;
  const key = id || 'anime-lead-mina';
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = ((hash * 31) + key.charCodeAt(i)) >>> 0;
  }
  return portraitPaths[hash % portraitPaths.length];
}

export function isAnimeAvatarId(id?: string): boolean {
  return Boolean(id && id.startsWith('anime-'));
}

export function TeamBotAvatar({ id, className = '' }: { id?: string; className?: string }) {
  const style = useVisualStyle();
  const requestedPath = `./avatars/${id}.webp`;
  const path = id && portraits[requestedPath] ? requestedPath : fallbackPortraitPath(id);
  const popPath = path?.replace('./avatars/', './avatars/pop3d/');
  const styledPortrait = style === 'pop3d' && popPath ? popPortraits[popPath] : undefined;
  const src = styledPortrait || (path ? portraits[path] : undefined);
  const cls = className ? `team-bot-avatar ${className}` : 'team-bot-avatar';
  return src
    ? <img className={cls} src={src} alt="" draggable={false} />
    : <Bot className={cls} aria-hidden="true" />;
}

export function TeamAvatarPicker({
  avatars,
  value,
  onChange,
  ariaLabel = '选择头像',
}: {
  avatars: string[];
  value: string;
  onChange: (nextId: string) => void;
  ariaLabel?: string;
}) {
  const animeIds = useMemo(() => avatars.filter((id) => isAnimeAvatarId(id)), [avatars]);
  const mechaIds = useMemo(() => avatars.filter((id) => !isAnimeAvatarId(id)), [avatars]);
  const hasBoth = animeIds.length > 0 && mechaIds.length > 0;
  const [pack, setPack] = useState<AvatarStylePack>(() => (
    !value || isAnimeAvatarId(value) || animeIds.length > 0 && !mechaIds.includes(value)
      ? 'anime'
      : 'mecha'
  ));

  const visibleIds = hasBoth ? (pack === 'anime' ? animeIds : mechaIds) : avatars;

  return (
    <div className="team-avatar-picker">
      {hasBoth && (
        <div className="team-avatar-pack-bar">
          <div className="tm-segmented" role="tablist" aria-label="切换头像风格">
            <button
              type="button"
              role="tab"
              aria-selected={pack === 'anime'}
              className={pack === 'anime' ? 'is-active' : ''}
              onClick={() => setPack('anime')}
            >
              3D 动漫角色 ({animeIds.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={pack === 'mecha'}
              className={pack === 'mecha' ? 'is-active' : ''}
              onClick={() => setPack('mecha')}
            >
              3D 机械工坊 ({mechaIds.length})
            </button>
          </div>
          {AVATAR_LABELS[value] && (
            <span className="team-avatar-selected-label">已选：{AVATAR_LABELS[value]}</span>
          )}
        </div>
      )}
      <div className="team-avatar-grid" role="radiogroup" aria-label={ariaLabel}>
        {visibleIds.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value === id}
            title={AVATAR_LABELS[id] || id}
            className={'team-avatar-choice' + (value === id ? ' is-selected' : '')}
            onClick={() => onChange(id)}
          >
            <TeamBotAvatar id={id} />
          </button>
        ))}
      </div>
    </div>
  );
}
