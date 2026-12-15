import { useEffect, useState } from 'react';
import { PreferenceRow } from '../../shared/settings/PreferenceGroup';
import { Select, type SelectOption } from '../../shared/ui/Select';
import type { TeamSettings } from '../../types/team';

type BoardModelOption = SelectOption & { provider?: string };
type DrawingPreferences = Pick<TeamSettings, 'boardAutoDraw' | 'boardModelRef'>;

export function boardModelValue(settings: DrawingPreferences) {
  return settings.boardAutoDraw ? settings.boardModelRef || '' : 'local';
}

export function boardModelPatch(value: string): DrawingPreferences {
  return { boardAutoDraw: value !== 'local', boardModelRef: value };
}

async function loadOptions(): Promise<BoardModelOption[]> {
  // Only use the global catalog. A workspace default must not leak into this setting.
  const [catalog, title] = await Promise.all([
    window.piApi.models().catch(() => null),
    window.piApi.conversationTitleSettings().catch(() => null),
  ]);
  const models = catalog?.models.filter(m => !catalog.enabled.length || catalog.enabled.includes(m.id)) || [];
  return [
    { value: 'local', label: '仅本地整理', description: '实时更新，不调用额外模型' },
    { value: '', label: '自动选择', description: '优先使用本轮会话模型' },
    { value: 'title', label: '跟随会话命名模型', description: title?.modelRef || '未指定命名模型' },
    ...models.map(m => ({ value: m.id, label: m.name, provider: m.providerName, description: m.providerName + ' · ' + m.model })),
  ];
}

export function useBoardModelOptions(value?: string): BoardModelOption[] | undefined {
  const [options, setOptions] = useState<BoardModelOption[]>();
  useEffect(() => {
    let active = true;
    void loadOptions().then(result => { if (active) setOptions(result); });
    return () => { active = false; };
  }, []);
  if (!options || value === undefined) return;
  if (options.some(o => o.value === value)) return options;
  return [...options, { value, label: value, description: '当前模型不可用', disabled: true }];
}

export function BoardModelFields({ settings, patch, disabled }: {
  settings: DrawingPreferences; patch: (delta: DrawingPreferences) => void; disabled?: boolean;
}) {
  const value = boardModelValue(settings);
  const options = useBoardModelOptions(value);
  return <PreferenceRow title="OpenUI 图解"
    description="本地整理不消耗模型用量。启用模型后，仅发送公开回答片段和任务回执，含外部引擎的公开输出。每轮回答完成后最多自动生成一次，手动重绘会另行调用模型。"
    control={<Select label="排版模型" value={value} options={options || []} disabled={disabled || !options}
      onChange={next => patch(boardModelPatch(next))} />} />;
}
