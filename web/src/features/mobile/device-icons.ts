import type { VisualStyle } from '../../shared/lib/preferences';
import iphoneLight from './assets/devices/iphone-light.jpg';
import iphoneDark from './assets/devices/iphone-dark.jpg';
import ipadLight from './assets/devices/ipad-light.jpg';
import ipadDark from './assets/devices/ipad-dark.jpg';
import androidPhoneLight from './assets/devices/android-phone-light.jpg';
import androidPhoneDark from './assets/devices/android-phone-dark.jpg';
import androidTabletLight from './assets/devices/android-tablet-light.jpg';
import androidTabletDark from './assets/devices/android-tablet-dark.jpg';
import webBrowserLight from './assets/devices/web-browser-light.jpg';
import webBrowserDark from './assets/devices/web-browser-dark.jpg';
import genericMobileLight from './assets/devices/generic-mobile-light.jpg';
import genericMobileDark from './assets/devices/generic-mobile-dark.jpg';
import popIphoneLight from './assets/devices/pop-iphone-light.webp';
import popIphoneDark from './assets/devices/pop-iphone-dark.webp';
import popIpadLight from './assets/devices/pop-ipad-light.webp';
import popIpadDark from './assets/devices/pop-ipad-dark.webp';
import popAndroidPhoneLight from './assets/devices/pop-android-phone-light.webp';
import popAndroidPhoneDark from './assets/devices/pop-android-phone-dark.webp';
import popAndroidTabletLight from './assets/devices/pop-android-tablet-light.webp';
import popAndroidTabletDark from './assets/devices/pop-android-tablet-dark.webp';
import popWebBrowserLight from './assets/devices/pop-web-browser-light.webp';
import popWebBrowserDark from './assets/devices/pop-web-browser-dark.webp';
import popGenericMobileLight from './assets/devices/pop-generic-mobile-light.webp';
import popGenericMobileDark from './assets/devices/pop-generic-mobile-dark.webp';

export type DeviceIconKind =
  | 'iphone'
  | 'ipad'
  | 'android-phone'
  | 'android-tablet'
  | 'web-browser'
  | 'generic-mobile';

export interface ResolvedDeviceVisual {
  kind: DeviceIconKind;
  lightSrc: string;
  darkSrc: string;
  label: string;
}

const ICONS: Record<DeviceIconKind, ResolvedDeviceVisual> = {
  iphone: { kind: 'iphone', lightSrc: iphoneLight, darkSrc: iphoneDark, label: 'iPhone' },
  ipad: { kind: 'ipad', lightSrc: ipadLight, darkSrc: ipadDark, label: 'iPad' },
  'android-phone': {
    kind: 'android-phone',
    lightSrc: androidPhoneLight,
    darkSrc: androidPhoneDark,
    label: 'Android 手机',
  },
  'android-tablet': {
    kind: 'android-tablet',
    lightSrc: androidTabletLight,
    darkSrc: androidTabletDark,
    label: 'Android 平板',
  },
  'web-browser': {
    kind: 'web-browser',
    lightSrc: webBrowserLight,
    darkSrc: webBrowserDark,
    label: '网页端',
  },
  'generic-mobile': {
    kind: 'generic-mobile',
    lightSrc: genericMobileLight,
    darkSrc: genericMobileDark,
    label: '移动设备',
  },
};

const POP_ICONS: Record<DeviceIconKind, ResolvedDeviceVisual> = {
  iphone: { kind: 'iphone', lightSrc: popIphoneLight, darkSrc: popIphoneDark, label: 'iPhone' },
  ipad: { kind: 'ipad', lightSrc: popIpadLight, darkSrc: popIpadDark, label: 'iPad' },
  'android-phone': {
    kind: 'android-phone',
    lightSrc: popAndroidPhoneLight,
    darkSrc: popAndroidPhoneDark,
    label: 'Android 手机',
  },
  'android-tablet': {
    kind: 'android-tablet',
    lightSrc: popAndroidTabletLight,
    darkSrc: popAndroidTabletDark,
    label: 'Android 平板',
  },
  'web-browser': {
    kind: 'web-browser',
    lightSrc: popWebBrowserLight,
    darkSrc: popWebBrowserDark,
    label: '网页端',
  },
  'generic-mobile': {
    kind: 'generic-mobile',
    lightSrc: popGenericMobileLight,
    darkSrc: popGenericMobileDark,
    label: '移动设备',
  },
};

const ANDROID_PHONE_RE =
  /\b(android|pixel|xiaomi|redmi|mi\s?\d|huawei|honor|oppo|vivo|oneplus|samsung|galaxy|meizu|iqoo|realme|nothing|moto|sony|nubia|poco)\b/i;
const TABLET_RE = /\b(matepad|mi\s*pad|redmi\s*pad|galaxy\s*tab|tablet|pad)\b/i;
const WEB_RE = /\b(safari|chrome|edge|firefox|browser|web|pwa|arc)\b/i;

export function resolveDeviceVisual(
  platform?: string,
  name?: string,
  visualStyle: VisualStyle = 'sculpture',
): ResolvedDeviceVisual {
  const registry = visualStyle === 'pop3d' ? POP_ICONS : ICONS;
  const p = (platform || '').trim().toLowerCase();
  const n = (name || '').trim();

  if (p === 'ipad' || /\bipad\b/i.test(n)) {
    return registry.ipad;
  }
  if (p === 'ios' || /\biphone\b/i.test(n)) {
    return registry.iphone;
  }
  if (p === 'android-tablet' || (p === 'android' && TABLET_RE.test(n))) {
    return registry['android-tablet'];
  }
  if (p === 'android' || ANDROID_PHONE_RE.test(n)) {
    return registry['android-phone'];
  }
  if (TABLET_RE.test(n)) {
    return registry['android-tablet'];
  }
  if (p === 'web' || p === 'pwa' || WEB_RE.test(n)) {
    return registry['web-browser'];
  }
  return registry['generic-mobile'];
}

export const DEFAULT_MOBILE_DEVICE_ART = {
  lightSrc: iphoneLight,
  darkSrc: iphoneDark,
};

export const POP_DEFAULT_MOBILE_DEVICE_ART = {
  lightSrc: popIphoneLight,
  darkSrc: popIphoneDark,
};
