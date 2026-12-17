import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Select } from '../../shared/ui/Select';
import './styles/secret-picker.css';

/** Keep stored values out of the form and the clipboard. */
export function SecretPicker({ disabled, onPick }: { disabled?: boolean; onPick: (reference: string) => void }) {
  const [names, setNames] = useState<string[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    window.piApi.listSecrets().then(items => {
      if (current) setNames(items.map(item => item.name));
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);
  const hint = failed ? '密钥读取失败' : !names ? '正在读取…' : names.length ? '选择密钥' : '暂无已存密钥';
  return <Select className="secret-picker" menuClassName="secret-picker-menu" minMenuWidth={240} label="选择已保存的密钥" placeholder={hint}
    title={names?.length ? '插入密钥引用' : '请先在「设置 → 密钥管理」中添加密钥'}
    disabled={disabled || !names?.length} leadingIcon={<KeyRound />} value=""
    options={(names ?? []).map(name => ({ value: name, label: name }))}
    onChange={name => onPick(`{{secret:${name}}}`)} />;
}
