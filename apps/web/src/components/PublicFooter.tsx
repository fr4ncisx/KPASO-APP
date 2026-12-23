import styles from '../App.module.css';
import { BrandLogo } from './BrandLogo.tsx';
import { Icon } from './ui/icon.tsx';

export function PublicFooter({ origin = '' }: { origin?: string } = {}) {
  return <footer className={styles.footer}>
    <div className={styles.footerBrand}>
      <BrandLogo className={`${styles.footerLogo} brand-logo`} />
      <p>Información compartida por la comunidad.</p>
    </div>
    <nav className={styles.footerNavigation} aria-label="Navegación del pie">
      <span className={styles.footerLabel}>Información</span>
      <a href={`${origin}/privacy`}>Privacidad</a>
      <a href={`${origin}/terms`}>Normas de uso</a>
      <a href={`${origin}/help`}>Cómo funciona</a>
    </nav>
    <div className={styles.footerMeta}>
      <p className={styles.emergencyNote}><Icon name="alert" />No reemplaza a los servicios de emergencia.</p>
      <a href="https://www.openstreetmap.org/copyright">Cartografía © OpenStreetMap contributors · ODbL</a>
      <small className={styles.copyright}>© {new Date().getFullYear()} KPASÓ</small>
    </div>
  </footer>;
}
