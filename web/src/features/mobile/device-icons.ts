import { AppWindow, Smartphone, Tablet } from 'lucide-react';

const ANDROID_PHONE_RE =
  /\b(android|pixel|xiaomi|redmi|mi\s?\d|huawei|honor|oppo|vivo|oneplus|samsung|galaxy|meizu|iqoo|realme|nothing|moto|sony|nubia|poco)\b/i;
const TABLET_RE = /\b(matepad|mi\s*pad|redmi\s*pad|galaxy\s*tab|tablet|pad)\b/i;
const WEB_RE = /\b(safari|chrome|edge|firefox|browser|web|pwa|arc)\b/i;

export function resolveDeviceVisual(
  platform?: string,
  name?: string,
) {
  const p = (platform || '').trim().toLowerCase();
  const n = (name || '').trim();

  if (p === 'ipad' || /\bipad\b/i.test(n)) {
    return { label: 'iPad', Icon: Tablet };
  }
  if (p === 'ios' || /\biphone\b/i.test(n)) {
    return { label: 'iPhone', Icon: Smartphone };
  }
  if (p === 'android-tablet' || (p === 'android' && TABLET_RE.test(n))) {
    return { label: 'Android 平板', Icon: Tablet };
  }
  if (p === 'android' || ANDROID_PHONE_RE.test(n)) {
    return { label: 'Android 手机', Icon: Smartphone };
  }
  if (TABLET_RE.test(n)) {
    return { label: 'Android 平板', Icon: Tablet };
  }
  if (p === 'web' || p === 'pwa' || WEB_RE.test(n)) {
    return { label: '网页端', Icon: AppWindow };
  }
  return { label: '移动设备', Icon: Smartphone };
}
