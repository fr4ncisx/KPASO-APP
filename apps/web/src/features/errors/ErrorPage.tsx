import { useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { buttonVariants } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import { BrandLogo } from '../../components/BrandLogo.tsx';
import { PublicFooter } from '../../components/PublicFooter.tsx';
import { PublicNavbar } from '../../components/PublicNavbar.tsx';
import { getModerationOrigin, isModerationHost } from '../moderation/moderation-origin.ts';
import styles from './ErrorPage.module.css';

const messages = {
  400: { title: 'No pudimos completar la solicitud', description: 'Revisá los datos y volvé a intentarlo.' },
  401: { title: 'Este acceso es privado', description: 'Solo el equipo de moderación puede entrar con una cuenta autorizada.' },
  404: { title: 'No encontramos esta página', description: 'Revisá la dirección o volvé al mapa.' },
  500: { title: 'Algo salió mal', description: 'No pudimos abrir esta página. Volvé al mapa para continuar.' },
  503: { title: 'Los avisos no están disponibles', description: 'No podemos cargar el mapa y los avisos en este momento.' },
} as const;

export type ErrorStatus = keyof typeof messages;
const errorIcons = {
  400: 'alertCircle',
  401: 'lock',
  404: 'searchX',
  500: 'serverCrash',
  503: 'mapPinOff',
} as const;

export function ErrorPage({ status, recovering = false }: { status: ErrorStatus; recovering?: boolean }) {
  const message = messages[status];
  const recoveryState = useRef<HTMLElement>(null);
  useEffect(() => { if (recovering) recoveryState.current?.focus(); }, [recovering]);
  const title = recovering ? 'No podemos cargar los avisos ahora' : message.title;
  const description = recovering ? 'Seguimos intentando conectar. Esta pantalla se actualizará cuando vuelva el servicio.' : message.description;
  const moderationOrigin = getModerationOrigin(window.location.origin, import.meta.env.VITE_MODERATION_ORIGIN);
  const moderationHost = isModerationHost(window.location.origin, moderationOrigin);
  const showModeratorLink = status === 401 && !moderationHost;
  return <div className={`${styles.page} ${recovering ? styles.recovering : ''}`}>
    {moderationHost ? (
      <header className={styles.header}>
        {recovering
          ? <BrandLogo className={`${styles.logo} brand-logo`} />
          : <a href="/" aria-label="KPASÓ, inicio"><BrandLogo className={`${styles.logo} brand-logo`} /></a>}
      </header>
    ) : (
      <div className={styles.shellContainer}>
        <PublicNavbar current="error" />
      </div>
    )}
    <main className={styles.main}>
      <motion.section ref={recoveryState} className={styles.panel} data-status={status} aria-labelledby="error-title" role={recovering ? 'alert' : undefined} tabIndex={recovering ? -1 : undefined} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
        <div className={`${styles.signalArt} ${recovering ? styles.signalRecovering : ''}`} data-slot="error-signal-art" data-status={status} aria-hidden="true">
          <div className={styles.signalRings} />
          <div className={styles.symbol} data-slot="error-symbol">
            <Icon name={errorIcons[status]} />
          </div>
        </div>
        <div className={styles.content}>
          <p className={styles.status}>Error</p>
          <h1 id="error-title" className={styles.title}>{title}</h1>
          <p className={styles.description}>{description}</p>
          {!recovering && <div className={styles.actions}>
            <a className={buttonVariants({ variant: 'default' })} href={moderationHost ? '/' : '/map'}>Volver al mapa</a>
            {showModeratorLink && <a className={buttonVariants({ variant: 'secondary' })} href={`${moderationOrigin}/`}><Icon name="lock" />Acceso de moderación</a>}
          </div>}
          {recovering && <nav className={styles.actions} aria-label="Información durante la recuperación"><a href="/help">Cómo funciona</a><a href="/privacy">Privacidad</a></nav>}
        </div>
      </motion.section>
    </main>
    {!moderationHost && (
      <div className={styles.shellContainer}>
        <PublicFooter />
      </div>
    )}
  </div>;
}
