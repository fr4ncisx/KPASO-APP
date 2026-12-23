import { useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import { Skeleton } from '../../components/ui/skeleton.tsx';
import {
  EVENT_CATEGORY_SHORT_LABELS,
  type EventListItem,
} from '../events/events-api.ts';
import { relativeAge } from '../events/event-age.ts';
import { SeverityLabel } from '../events/SeverityLabel.tsx';
import { categoryIcons } from '../map/map-context.ts';
import styles from './LatestDeck.module.css';

const maxDeckItems = 4;
const cardStepPx = 50;
const frontCardBasePx = 176;

export function LatestDeck({
  items,
  status,
  onOpenMap,
  onPublish,
}: {
  items: EventListItem[];
  status: 'loading' | 'ready' | 'empty' | 'error';
  onOpenMap: () => void;
  onPublish: () => void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [showInitialSkeleton, setShowInitialSkeleton] = useState(false);
  const visible = items.slice(0, maxDeckItems);
  const safeActive = visible.length > 0 ? activeIndex % visible.length : 0;

  useEffect(() => {
    if (status !== 'loading' || visible.length > 0) {
      setShowInitialSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowInitialSkeleton(true), 120);
    return () => window.clearTimeout(timer);
  }, [status, visible.length]);

  if (status === 'error') return null;

  function handleNav(event: MouseEvent<HTMLAnchorElement>, callback: () => void) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    callback();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (visible.length <= 1) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % visible.length);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + visible.length) % visible.length);
    }
  }

  const deckHeight = visible.length > 0 ? frontCardBasePx + (visible.length - 1) * cardStepPx : 0;

  return (
    <section className={styles.section} aria-labelledby="latest-deck-title">
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <h2 id="latest-deck-title" className={styles.title}>Últimos avisos en las últimas 24 h</h2>
          {visible.length > 0 && <span className={styles.counter}>{safeActive + 1} / {visible.length}</span>}
        </div>
        <div className={styles.links}>
          <a className={styles.link} href="/map" onClick={(event) => handleNav(event, onOpenMap)}>
            Ver en el mapa
            <Icon name="arrowRight" />
          </a>
        </div>
      </div>

      {status === 'loading' ? (
        showInitialSkeleton ? (
          <div className={styles.skeletonCard} data-slot="deck-skeleton" role="group" aria-busy="true" aria-label="Cargando últimos avisos">
            <div className={styles.skeletonTop}>
              <Skeleton className={styles.skeletonCategory} />
              <Skeleton className={styles.skeletonAge} />
            </div>
            <Skeleton className={styles.skeletonTitle} />
            <div className={styles.skeletonBottom}>
              <Skeleton className={styles.skeletonMeta} />
              <Skeleton className={styles.skeletonVote} />
            </div>
          </div>
        ) : null
      ) : visible.length === 0 ? (
        <div className={styles.emptyCard}>
          <div className={styles.emptyCopy}>
            <p className={styles.emptyTitle}>Todavía no hay avisos publicados en las últimas 24 h</p>
            <p className={styles.emptyText}>Publicá el primero para orientar a tus vecinos o explorá el mapa.</p>
          </div>
          <Button variant="default" onClick={onPublish}>
            <Icon name="plus" />
            Publicar el primer aviso
          </Button>
        </div>
      ) : (
        <>
          <ul className={styles.deck} style={{ height: `${deckHeight}px` }}>
            {visible.map((item, index) => {
              const depth = (index - safeActive + visible.length) % visible.length;
              const isFront = depth === 0;
              const layerOrder = visible.length - 1 - depth;
              const scale = 1 - depth * 0.02;
              const translateY = layerOrder * cardStepPx;
              return (
                <li
                  key={item.id}
                  className={styles.slot}
                  style={{
                    zIndex: visible.length - depth,
                    transform: `translateY(${translateY}px) scale(${scale})`,
                  }}
                >
                  <button
                    type="button"
                    className={`${styles.card} ${isFront ? styles.cardActive : styles.cardBack}`}
                    aria-current={isFront ? 'true' : undefined}
                    onClick={() => setActiveIndex(index)}
                    onMouseEnter={() => setActiveIndex(index)}
                    onKeyDown={handleKeyDown}
                  >
                    {isFront ? (
                      <>
                        <div className={styles.cardTop}>
                          <span className={styles.category}>
                            <Icon name={categoryIcons[item.category]} />
                            {EVENT_CATEGORY_SHORT_LABELS[item.category]}
                          </span>
                          <span className={styles.age}>{relativeAge(item.createdAt)}</span>
                        </div>
                        <p className={styles.headline}>{item.title}</p>
                        <div className={styles.cardBottom}>
                          <div className={styles.metaLeft}>
                            <span className={styles.locality}>
                              {item.neighborhood ? `${item.neighborhood.name} · ` : ''}{item.locality.name}
                            </span>
                            <SeverityLabel severity={item.severity} source={item.severitySource} />
                          </div>
                          <span className={styles.votes}>
                            <Icon name="thumbsUp" />
                            {item.voteSummary.up}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className={styles.peekRow}>
                        <span className={styles.peekMain}>
                          <Icon name={categoryIcons[item.category]} />
                          <span className={styles.peekTitle}>{item.title}</span>
                        </span>
                        <span className={styles.age}>{relativeAge(item.createdAt)}</span>
                      </div>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {visible.length > 1 && (
            <p className={styles.hint}>Tocá una tarjeta o usá las flechas para traer otro aviso al frente.</p>
          )}
        </>
      )}
    </section>
  );
}
