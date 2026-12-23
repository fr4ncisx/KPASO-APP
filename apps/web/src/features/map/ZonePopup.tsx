import { SeverityLabel } from '../events/SeverityLabel.tsx';
import { severityLevels, severityLabels } from '../events/severity.ts';
import { zoneContext } from './map-context.ts';
import { useEffect, useRef, useState } from 'react';
import { EVENT_CATEGORY_OPTIONS, EVENT_CATEGORY_SHORT_LABELS, impactScopeLabel, getEventPage, type EventFilters, type EventListItem, type HeatmapCell } from '../events/events-api.ts';
import { relativeAge } from '../events/event-age.ts';
import { Button } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import { Skeleton } from '../../components/ui/skeleton.tsx';
import styles from './ReferenceMap.module.css';

export function ZonePopup({ cell, filters, revision, position, onClose, onExplore }: {
  cell: HeatmapCell;
  filters: EventFilters;
  revision: number;
  position: { left: number; top: number; maxHeight: number };
  onClose: () => void;
  onExplore: (zone: string) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const hasLoadedItems = useRef(false);
  const [items, setItems] = useState<EventListItem[] | null>(null);
  const [error, setError] = useState(false);
  const [showInitialSkeleton, setShowInitialSkeleton] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let skeletonTimer = 0;
    setError(false);
    if (!cell.zone) return;
    if (!hasLoadedItems.current) skeletonTimer = window.setTimeout(() => setShowInitialSkeleton(true), 120);
    void getEventPage({ ...filters, zone: cell.zone }, null, controller.signal, 3, () => {
      if (!controller.signal.aborted) {
        window.clearTimeout(skeletonTimer);
        setShowInitialSkeleton(false);
        setError(true);
      }
    }).then((page) => {
      if (controller.signal.aborted) return;
      window.clearTimeout(skeletonTimer);
      hasLoadedItems.current = true;
      setShowInitialSkeleton(false);
      setItems(page.items);
      setError(false);
    }).catch(() => {
      if (!controller.signal.aborted) {
        window.clearTimeout(skeletonTimer);
        setShowInitialSkeleton(false);
        setError(true);
      }
    });
    return () => { controller.abort(); window.clearTimeout(skeletonTimer); };
  }, [cell.zone, filters.category, filters.localityId, filters.hours, revision]);

  useEffect(() => {
    panel.current?.focus();
  }, []);

  return <div ref={panel} className={styles.zonePopup} style={position} role="dialog" aria-label="Avisos de esta zona" tabIndex={-1}
    onPointerDown={(event) => event.stopPropagation()}
    onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
    <header className={styles.zoneHeader}>
      <div><span className={styles.zoneEyebrow}><Icon name={zoneContext(cell).icon} />{zoneContext(cell).label}</span><h2>{new Intl.NumberFormat('es-AR').format(cell.count)} {cell.count === 1 ? 'aviso' : 'avisos'}</h2></div>
      <Button variant="ghost" size="icon" aria-label="Cerrar avisos de la zona" onClick={() => onClose()}><Icon name="close" /></Button>
    </header>
    <SeverityLabel severity={cell.severity} />
    {cell.severityCounts && <ul className={styles.zoneSeverityCounts} aria-label="Avisos por gravedad">{severityLevels.filter((level) => (cell.severityCounts?.[level] ?? 0) > 0).map((level) => <li key={level}><span>{level === 'critical' ? 'Crítico' : level === 'high' ? 'Alto' : severityLabels[level]}</span><strong>{cell.severityCounts![level]}</strong></li>)}</ul>}
    <div className={styles.zoneBody} role="region" aria-label="Contenido de la zona" aria-busy={!items && !error} tabIndex={0}>

    {items && <ul className={styles.zoneNotices}>{items.map((item) => <li key={item.id}><h3>{item.title}</h3><span>{EVENT_CATEGORY_OPTIONS.find(({ value }) => value === item.category)?.label} · <time dateTime={item.createdAt}>{relativeAge(item.createdAt)}</time></span>{item.impactScope && item.impactScope !== 'unspecified' && <p className={styles.zoneStatus}><Icon name="ruler" />{impactScopeLabel(item.impactScope)}</p>}</li>)}</ul>}
    {!items && showInitialSkeleton && !error && <ul className={`${styles.zoneNotices} ${styles.zoneSkeletonList}`} aria-hidden="true">
      {Array.from({ length: 3 }, (_, index) => <li key={index} data-slot="zone-skeleton"><Skeleton className={styles.zoneSkeletonTitle} /><Skeleton className={styles.zoneSkeletonMeta} /></li>)}
    </ul>}
    {!items && <p role="status" className={`${styles.zoneStatus} ${showInitialSkeleton && !error ? styles.zoneStatusHidden : ''}`}>{error ? 'Los avisos de esta zona no están disponibles por ahora.' : 'Cargando avisos…'}</p>}
    {items && error && <p role="status" className={styles.zoneStatus}>Mostrando los últimos avisos disponibles.</p>}
    {items?.length === 0 && <p className={styles.zoneStatus}>Ya no hay avisos para estos filtros.</p>}

    <ul className={styles.zoneCategories} aria-label="Avisos por categoría">{EVENT_CATEGORY_OPTIONS.filter(({ value }) => (cell.categories?.[value] ?? 0) > 0).map(({ value, label }) => <li key={value}><span title={label}>{EVENT_CATEGORY_SHORT_LABELS[value]}</span><strong>{new Intl.NumberFormat('es-AR').format(cell.categories![value]!)}</strong></li>)}</ul>
    <p className={styles.zoneStatus}>Estimación de IA con posibles ajustes de moderación. No verifica el hecho.</p>
    </div>
    {cell.zone && <footer className={styles.zoneFooter}><Button variant="outline" size="small" className={styles.zoneExplore} onClick={() => onExplore(cell.zone!)}><Icon name="list" />Ver avisos de esta zona</Button></footer>}
  </div>;
}
