import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { studioIcons } from './studio-icons';
import downloads from '../assets/files.webp';
import archives from '../assets/settings/archives.webp';
import models from '../assets/settings/models.webp';
import requests from '../assets/settings/requests.webp';
import search from '../assets/settings/search.webp';
import secrets from '../assets/settings/secrets.webp';
import usage from '../assets/settings/usage.webp';
import '../styles/studio-artwork.css';

export type ArtworkSubject = keyof typeof studioIcons;

const illustrations: Partial<Record<ArtworkSubject, string>> = {
  archives, downloads, history: requests, models, 'request-events': requests, search, secrets, usage,
};

export function StudioArtwork({ scene, size = 'small' }: {
  scene: ArtworkSubject;
  size?: 'glyph' | 'small' | 'large';
}) {
  const image = illustrations[scene];
  if (image && size !== 'glyph') {
    return <img className="studio-artwork settings-illustration" data-size={size} data-scene={scene}
      src={image} width={320} height={250} alt="" aria-hidden="true" draggable={false} />;
  }
  const Icon = studioIcons[scene] ?? Info;
  return <span className="studio-artwork" data-scene={scene} data-size={size} aria-hidden="true">
    {size !== 'glyph' && <svg viewBox="0 0 120 104" fill="none" className="studio-artwork-paper">
      <rect x="19" y="18" width="68" height="74" rx="12" transform="rotate(-12 53 55)" />
      <rect x="32" y="12" width="68" height="76" rx="12" transform="rotate(7 66 50)" />
    </svg>}
    <Icon />
  </span>;
}

/** Full-page entry point with a single invitation and contextual controls. */
export function FeatureEmptyState({ scene, title, children, description, heading: Heading = 'h1' }: {
  scene: ArtworkSubject;
  title: string;
  description?: string;
  children?: ReactNode;
  heading?: 'h1' | 'h2' | 'h3';
}) {
  return <section className="feature-empty">
    <StudioArtwork scene={scene} size="large" />
    <div className="feature-empty-content">
      <Heading>{title}</Heading>
      {description && <p>{description}</p>}
      {children && <div className="feature-empty-actions">{children}</div>}
    </div>
  </section>;
}
