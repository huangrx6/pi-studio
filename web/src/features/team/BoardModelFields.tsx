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
    { value: 'local', label: '不额外生成图解', description: '直接排版原文，不消耗额外模型额度' },
    { value: '', label: '自动匹配模型', description: '默认复用当前对话所用的模型' },
    { value: 'title', label: '复用自动命名模型', description: title?.modelRef || '与「通用 → 自动命名」保持一致' },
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
  return <PreferenceRow title="画板自动图解"
    description="关闭时不消耗额外额度；开启后仅整理回答正文，每轮完成后自动生成一次图解，手动重绘会另行调用模型。"
    control={<Select label="图解模型" value={value} options={options || []} disabled={disabled || !options}
      onChange={next => patch(boardModelPatch(next))} />} />;
}
