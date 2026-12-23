import styles from './skeleton.module.css';

export function Skeleton({ className = '' }: { className?: string | undefined }) {
  return <span data-slot="skeleton" className={`${styles.skeleton} ${className}`} aria-hidden="true" />;
}
