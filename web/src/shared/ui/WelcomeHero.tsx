import type { ReactNode } from 'react';
import '../styles/welcome-hero.css';

export type WelcomeHeroProps = {
  badge: string;
  title: string;
  subtitle: string;
  headingLevel?: 1 | 2;
  ariaLabel?: string;
  className?: string;
  children?: ReactNode;
};

/** Unified 3-tier welcome header shared by New Conversation and Temporary Chat. */
export function WelcomeHero({
  badge,
  title,
  subtitle,
  headingLevel = 2,
  ariaLabel,
  className = '',
  children,
}: WelcomeHeroProps) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const classes = `welcome-hero ${className}`.trim();

  return (
    <section className={classes} aria-label={ariaLabel}>
      <span className="welcome-hero-badge">
        <i aria-hidden="true" />
        <span>{badge}</span>
      </span>
      <Heading className="welcome-hero-title">{title}</Heading>
      <p className="welcome-hero-subtitle">{subtitle}</p>
      {children}
    </section>
  );
}
