import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { motion } from 'motion/react';
import { BrandLogo } from './BrandLogo.tsx';
import { Icon, type IconName } from './ui/icon.tsx';
import styles from './PublicNavbar.module.css';

export type PublicRoute = 'home' | 'map' | 'events' | 'publish' | 'help' | 'privacy' | 'terms' | 'error';

const primaryItems: readonly { route: 'home' | 'map' | 'events' | 'help'; href: '/' | '/map' | '/events' | '/help'; label: string; icon: IconName }[] = [
  { route: 'home', href: '/', label: 'Inicio', icon: 'home' },
  { route: 'map', href: '/map', label: 'Mapa', icon: 'map' },
  { route: 'events', href: '/events', label: 'Avisos', icon: 'list' },
  { route: 'help', href: '/help', label: 'Cómo funciona', icon: 'help' },
];

const infoItems: readonly { route: 'privacy' | 'terms'; href: '/privacy' | '/terms'; label: string; hint: string; icon: IconName }[] = [
  { route: 'privacy', href: '/privacy', label: 'Privacidad', hint: 'Ubicación aproximada, datos y plazos', icon: 'lock' },
  { route: 'terms', href: '/terms', label: 'Normas de uso', hint: 'Qué publicar y cómo moderamos', icon: 'fileText' },
];

export function PublicNavbar({
  current,
  onNavigate,
}: {
  current: PublicRoute;
  onNavigate?: (path: '/' | '/map' | '/events' | '/publish') => void;
}) {
  const [infoOpen, setInfoOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const mobileMenuId = useId();
  const infoMenuId = useId();
  const isInfoCurrent = current === 'privacy' || current === 'terms';

  useEffect(() => {
    setInfoOpen(false);
    setMobileOpen(false);
  }, [current]);

  useEffect(() => {
    if (!infoOpen && !mobileOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setInfoOpen(false);
        setMobileOpen(false);
      }
    }
    function handlePointerDown(event: PointerEvent) {
      if (infoOpen && dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setInfoOpen(false);
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [infoOpen, mobileOpen]);

  function handleAppLink(event: MouseEvent<HTMLAnchorElement>, path: '/' | '/map' | '/events' | '/publish') {
    setInfoOpen(false);
    setMobileOpen(false);
    if (!onNavigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }

  return (
    <header className={styles.header} aria-label="Encabezado de KPASÓ">
      <div className={styles.bar}>
        <a className={styles.brand} href="/" aria-label="KPASÓ, inicio" onClick={(event) => handleAppLink(event, '/')}>
          <BrandLogo className={`${styles.logo} brand-logo`} />
        </a>

        <nav className={styles.desktopNav} aria-label="Navegación principal">
          {primaryItems.map(({ route, href, label, icon }) => {
            const active = current === route;
            return (
              <a
                key={route}
                className={styles.navLink}
                href={href}
                aria-current={active ? 'page' : undefined}
                onClick={href === '/help' ? () => { setInfoOpen(false); setMobileOpen(false); } : (event) => handleAppLink(event, href)}
              >
                {active && (
                  <motion.span
                    className={styles.navIndicator}
                    layoutId="kpaso-primary-navigation"
                    transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                    aria-hidden="true"
                  />
                )}
                <Icon name={icon} />
                <span>{label}</span>
              </a>
            );
          })}

          <div className={styles.dropdownWrap} ref={dropdownRef}>
            <button
              type="button"
              className={`${styles.dropdownTrigger} ${isInfoCurrent ? styles.dropdownTriggerActive : ''}`}
              aria-expanded={infoOpen}
              aria-controls={infoMenuId}
              aria-haspopup="true"
              onClick={() => setInfoOpen((open) => !open)}
            >
              <span>Información</span>
              <Icon name="chevronDown" className={`${styles.chevron} ${infoOpen ? styles.chevronOpen : ''}`} />
            </button>
            {infoOpen && (
              <div id={infoMenuId} className={styles.dropdownMenu}>
                {infoItems.map(({ route, href, label, hint, icon }) => (
                  <a
                    key={route}
                    className={styles.dropdownItem}
                    href={href}
                    aria-current={current === route ? 'page' : undefined}
                    onClick={() => setInfoOpen(false)}
                  >
                    <Icon name={icon} className={styles.dropdownIcon ?? ''} />
                    <span className={styles.dropdownTitle}>{label}</span>
                    <span className={styles.dropdownHint}>{hint}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        </nav>

        <div className={styles.actions}>
          {current !== 'publish' && (
            <a
              className={styles.publishCta}
              href="/publish"
              aria-label="Publicar un aviso"
              onClick={(event) => handleAppLink(event, '/publish')}
            >
              <Icon name="plus" />
              <span>Publicar<span className={styles.publishLabelLong}> aviso</span></span>
            </a>
          )}
          <button
            type="button"
            className={styles.menuToggle}
            aria-expanded={mobileOpen}
            aria-controls={mobileMenuId}
            aria-label={mobileOpen ? 'Cerrar menú' : 'Abrir menú'}
            onClick={() => setMobileOpen((open) => !open)}
          >
            <Icon name={mobileOpen ? 'close' : 'menu'} />
            <span className={styles.menuToggleLabel}>Menú</span>
          </button>
        </div>
      </div>

      {mobileOpen && (
        <nav id={mobileMenuId} className={styles.mobileDrawer} aria-label="Navegación móvil">
          <div className={styles.mobileList}>
            {primaryItems.map(({ route, href, label, icon }) => (
              <a
                key={route}
                className={styles.mobileLink}
                href={href}
                aria-current={current === route ? 'page' : undefined}
                onClick={href === '/help' ? () => setMobileOpen(false) : (event) => handleAppLink(event, href)}
              >
                <Icon name={icon} />
                <span>{label}</span>
              </a>
            ))}
            <div className={styles.mobileDivider} aria-hidden="true" />
            {infoItems.map(({ route, href, label, icon }) => (
              <a
                key={route}
                className={styles.mobileLink}
                href={href}
                aria-current={current === route ? 'page' : undefined}
                onClick={() => setMobileOpen(false)}
              >
                <Icon name={icon} />
                <span>{label}</span>
              </a>
            ))}
          </div>
        </nav>
      )}
    </header>
  );
}
