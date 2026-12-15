import { Images, Mic } from 'lucide-react';
import { Select } from '../../shared/ui/Select';
import { Accordion } from '../../shared/ui/Accordion';
import type { MediaModelCandidate, ProviderMediaModels } from './model-settings-types';

export function ProviderMediaFields({ models, catalog, onChange, disabled = false }: {
  disabled?: boolean;
  models: ProviderMediaModels; catalog: MediaModelCandidate[]; onChange: (models: ProviderMediaModels) => void;
}) {
  const candidates = new Map<string, string>();
  for (const value of [...models.image, ...models.speech]) {
    const id = value.trim();
    if (id) candidates.set(id, id);
  }
  for (const item of catalog) candidates.set(item.id, item.name || item.id);
  const count = [...models.speech, ...models.image].filter(id => id.trim()).length;
  return <Accordion compact className="settings-form-section provider-editor-section provider-media-fields" aria-label="媒体生成模型"
    summary="媒体生成模型" badge={count ? `${count} 个` : undefined} defaultOpen={count > 0}>
    <p className="provider-editor-note">使用此来源的连接，每行填写一个兼容 OpenAI 媒体接口的模型 ID。</p>
    <div className="provider-media-columns">{(['speech', 'image'] as const).map(kind => {
      const speech = kind === 'speech';
      const title = speech ? '语音合成' : '图像生成';
      const Icon = speech ? Mic : Images;
      const ids = models[kind];
      const assigned = new Set(ids.map(id => id.trim()));
      const options = [...candidates].filter(([id]) => !assigned.has(id)).map(([id, name]) => ({
        value: id, label: name, description: name !== id ? id : undefined,
      }));
      return <div className="provider-media-kind" key={kind}>
        <label className="settings-field"><span className="settings-field-heading"><Icon aria-hidden />{title}</span>
          <textarea disabled={disabled} aria-label={title + '模型 ID'} rows={2} spellCheck={false} value={ids.join('\n')}
            placeholder={speech ? '语音合成模型 ID' : '图像生成模型 ID'}
            onChange={event => onChange({ ...models, [kind]: event.target.value.split('\n') })} /></label>
        {options.length > 0 && <Select disabled={disabled} label={title + ' · 从已有模型选择'} value="" options={[
          { value: '', label: '从已有模型选择', disabled: true }, ...options,
        ]} onChange={id => onChange({ ...models, [kind]: [...ids.map(value => value.trim()).filter(Boolean), id] })} />}
      </div>;
    })}</div>
  </Accordion>;
}
