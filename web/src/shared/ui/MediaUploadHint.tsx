import { Info } from 'lucide-react';
import '../styles/icon-badge-picker.css';

export type MediaUploadSpecVariant = 'icon' | 'cover' | 'wallpaper';

export type MediaUploadSpec = {
  title: string;
  transparency: string;
  dimensions: string;
  formats: string;
  tip: string;
};

export const MEDIA_UPLOAD_SPECS: Record<MediaUploadSpecVariant, MediaUploadSpec> = {
  icon: {
    title: '图标上传建议',
    transparency: '推荐透明背景（PNG / WebP）或居中构图不透明图标',
    dimensions: '至少 128×128 px（推荐 256×256 px，1:1 正方形）',
    formats: 'PNG / WebP / JPG / GIF / AVIF，单文件 ≤ 5 MB',
    tip: '主体四周留约 12% 边距，在深浅主题徽章框内都会清晰利落。',
  },
  cover: {
    title: '卡片封面上传建议',
    transparency: '推荐不透明横幅图（避免纯白/纯黑生硬白边）',
    dimensions: '至少 960×320 px（推荐 1600×540 px，16:5 ~ 16:9 宽图）',
    formats: 'JPG / WebP / PNG / GIF / AVIF，单文件 ≤ 15 MB',
    tip: '主体居中偏右、边缘柔和暗调更适配切角主机卡片。',
  },
  wallpaper: {
    title: '窗口壁纸上传建议',
    transparency: '推荐不透明高清横图或静音循环视频',
    dimensions: '至少 1920×1080 px（推荐 2560×1440+，16:9 横屏）',
    formats: 'PNG / JPG / WebP / GIF / AVIF / MP4 / MOV / WebM，最大 2 GB',
    tip: '画面简洁低噪点并配合下方透明度/柔化滑块，文字阅读更舒适。',
  },
};

export function MediaUploadHint({
  variant,
  compact = false,
  className = '',
}: {
  variant: MediaUploadSpecVariant;
  compact?: boolean;
  className?: string;
}) {
  const spec = MEDIA_UPLOAD_SPECS[variant];
  return (
    <div className={`media-upload-hint${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}>
      <span className="media-upload-hint-icon" aria-hidden="true">
        <Info size={14} />
      </span>
      <div className="media-upload-hint-body">
        <div className="media-upload-hint-head">
          <strong>{spec.title}</strong>
          <span>{spec.formats}</span>
        </div>
        <p className="media-upload-hint-line">
          {spec.transparency} · {spec.dimensions}
        </p>
        {!compact && <p className="media-upload-hint-tip">{spec.tip}</p>}
      </div>
    </div>
  );
}
