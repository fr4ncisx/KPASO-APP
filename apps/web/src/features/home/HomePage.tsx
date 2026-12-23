import { useEffect, useState, type MouseEvent } from 'react';
import { Icon } from '../../components/ui/icon.tsx';
import { getEventPage, type EventListItem } from '../events/events-api.ts';
import { LatestDeck } from './LatestDeck.tsx';
import styles from './HomePage.module.css';

export function HomePage({
  refreshRevision,
  onOpenMap,
  onPublish,
}: {
  refreshRevision: number;
  onOpenMap: () => void;
  onPublish: () => void;
}) {
  const [items, setItems] = useState<EventListItem[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');

  useEffect(() => {
    const controller = new AbortController();
    void getEventPage({ category: '', localityId: '', hours: '24' }, null, controller.signal, 4)
      .then((page) => {
        if (controller.signal.aborted) return;
        const latest = page.items.slice(0, 4);
        setItems(latest);
        setStatus(latest.length > 0 ? 'ready' : 'empty');
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setItems([]);
        setStatus('error');
      });
    return () => controller.abort();
  }, [refreshRevision]);

  function handleNav(event: MouseEvent<HTMLAnchorElement>, callback: () => void) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    callback();
  }

  return (
    <div className={styles.home}>
      <section className={styles.hero} aria-labelledby="home-hero-title">
        <h1 id="home-hero-title" className={styles.heroTitle}>
          Mirá qué pasa cerca y ayudá a mantenerlo al día
        </h1>
        <p className={styles.heroLead}>
          Avisos comunitarios en Santa Fe, Santo Tomé y alrededores. Sin registro, con ubicación aproximada y gravedad estimada.
        </p>
        <div className={styles.heroActions}>
          <a className={styles.heroPrimary} href="/map" onClick={(event) => handleNav(event, onOpenMap)}>
            <Icon name="map" />
            Explorar el mapa
          </a>
        </div>
      </section>

      <LatestDeck
        items={items}
        status={status}
        onOpenMap={onOpenMap}
        onPublish={onPublish}
      />

      <section className={styles.pillars} aria-label="Cómo funciona KPASÓ">
        <article className={styles.pillar}>
          <span className={styles.pillarIcon}><Icon name="layers" />Gravedad estimada</span>
          <h3 className={styles.pillarTitle}>Prioridad clara en el mapa</h3>
          <p className={styles.pillarText}>La IA revisa cada título y estima su nivel para que un hecho crítico no quede tapado.</p>
        </article>
        <article className={styles.pillar}>
          <span className={styles.pillarIcon}><Icon name="lock" />Zona aproximada</span>
          <h3 className={styles.pillarTitle}>Sin domicilios exactos</h3>
          <p className={styles.pillarText}>Agrupamos cada aviso en círculos desde 250 m para orientarte sin exponer direcciones.</p>
        </article>
        <article className={styles.pillar}>
          <span className={styles.pillarIcon}><Icon name="thumbsUp" />Vigencia vecinal</span>
          <h3 className={styles.pillarTitle}>Sigue o ya pasó</h3>
          <p className={styles.pillarText}>Con un toque indicás si el hecho continúa, sin cuentas ni hilos de comentarios.</p>
        </article>
      </section>
    </div>
  );
}
