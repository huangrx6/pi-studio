import catalog from '../../../../assets/settings/agent-avatars.json' with { type: 'json' };

const portraits = import.meta.glob<string>('./avatars/*.svg', { eager: true, import: 'default' });
export const avatars: Record<string, string> = catalog;
export const avatarEntries = Object.entries(avatars);
const ids = Object.keys(avatars);

export function avatarId(value?: string) {
  if (value && Object.hasOwn(avatars, value)) return value;
  return ids[0];
}

export function avatarSrc(value?: string) {
  return portraits[`./avatars/${avatarId(value)}.svg`];
}

export function nextAvatar(agents: readonly { avatarId?: string }[]) {
  const counts = new Map(ids.map(id => [id, 0]));
  for (const agent of agents) {
    const id = avatarId(agent.avatarId);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const min = Math.min(...counts.values());
  return ids.find(id => counts.get(id) === min) ?? ids[0];
}
