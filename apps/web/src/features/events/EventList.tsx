import { categoryIcons } from '../map/map-context.ts';
import { SeverityLabel } from './SeverityLabel.tsx';
import { relativeAge } from './event-age.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { EVENT_CATEGORY_OPTIONS, impactScopeLabel, EventsApiError, getEventPage, getLocalities, putEventVote } from './events-api.ts';
import type { EventFilters, EventListItem, LocalityOption, VoteValue } from './events-api.ts';
import styles from './EventList.module.css';
import { EventReport } from './EventReport.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select.tsx';
import { Skeleton } from '../../components/ui/skeleton.tsx';
import { isSharedReadFailure, type ReadAvailabilityChange } from './read-recovery.ts';

function reactionCountLabel(count: number, direction: 'sigue ocurriendo' | 'ya pasó') {
  return `${new Intl.NumberFormat('es-AR').format(count)} ${count === 1 ? 'persona indica' : 'personas indican'} que ${direction}`;
}

function formatPauseDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes === 0) return `${remainingSeconds} s`;
  return remainingSeconds === 0 ? `${minutes} min` : `${minutes} min ${remainingSeconds} s`;
}

function eventCountAnnouncement(count: number) {
  return `${new Intl.NumberFormat('es-AR').format(count)} ${count === 1 ? 'aviso disponible' : 'avisos disponibles'}.`;
}

function failureMessage(error: unknown) {
  if (error instanceof EventsApiError && error.status === 429) {
    return 'Volveremos a consultar en ' + (error.retryAfter ?? 60) + ' s.';
  }
  if (error instanceof EventsApiError && error.status < 500 && error.status !== 408) {
    return 'No se pudieron aplicar estos filtros.';
  }
  return 'Avisos no disponibles.';
}

type VoteFailure = { eventId: string; value: VoteValue; error: unknown };
type VoteCooldown = { retryAt: number };

function voteFailureMessage(error: unknown) {
  if (error instanceof EventsApiError && error.status === 404) {
    return 'Este aviso ya no está disponible. Actualizá la lista para ver los avisos vigentes.';
  }
  return 'No se pudo actualizar la reacción. Podés intentarlo de nuevo.';
}

function EventItem({
  event,
  compact,
  pending,
  voteInProgress,
  cooldownSeconds,
  voteFailure,
  onVote,
  onRefresh,
}: {
  event: EventListItem;
  compact: boolean;
  pending: boolean;
  voteInProgress: boolean;
  cooldownSeconds: number;
  voteFailure: VoteFailure | null;
  onVote: (value: VoteValue) => void;
  onRefresh: () => void;
}) {
  const category = EVENT_CATEGORY_OPTIONS.find(({ value }) => value === event.category)?.label ?? 'Otro';
  const territory = event.neighborhood ? `${event.neighborhood.name} · ${event.locality.name}` : event.locality.name;
  const eventVoteFailure = voteFailure?.eventId === event.id ? voteFailure : null;
  const voteNeedsCooldown = eventVoteFailure?.error instanceof EventsApiError
    && (eventVoteFailure.error.status === 429 || (eventVoteFailure.error.status === 503 && eventVoteFailure.error.retryAfter !== null));
  const hasNegativeMajority = event.voteSummary.up + event.voteSummary.down >= 5
    && event.voteSummary.down > (event.voteSummary.up + event.voteSummary.down) / 2;

  return (
      <article aria-labelledby={`event-${event.id}`}>
        <div className={styles.meta}>
          <span className={styles.category} data-category={event.category}><Icon name={categoryIcons[event.category]} />{category}</span>
          <time dateTime={event.createdAt}>{relativeAge(event.createdAt)}</time>
        </div>
        <h3 id={`event-${event.id}`} tabIndex={-1}>{event.title}</h3>
        {!compact && event.description && <p className={styles.description}>{event.description}</p>}
        <div className={styles.details}>
          <div className={styles.territoryGroup}><p className={styles.territory}>Zona aproximada: {territory}</p>
          {!compact && event.impactScope && event.impactScope !== 'unspecified' && <p className={styles.impactScope}><Icon name="ruler" />{impactScopeLabel(event.impactScope)}</p>}
          <SeverityLabel severity={event.severity} source={event.severitySource} /></div>
          <div className={styles.participation}>
            <div className={styles.actions}>
              <div className={styles.voteControls} role="group" aria-label="Reacciones: vigencia del aviso">
                <motion.button
                  className={styles.voteButton}
                  type="button"
                  data-reaction="up"
                  aria-label={`Sigue ocurriendo. ${reactionCountLabel(event.voteSummary.up, 'sigue ocurriendo')}`}
                  aria-pressed={event.myVote === 'up'}
                  aria-disabled={voteInProgress || cooldownSeconds > 0}
                  aria-busy={pending || undefined}
                  {...(voteInProgress || cooldownSeconds > 0 ? {} : { whileTap: { scale: 0.98 } })}
                  onClick={() => onVote('up')}
                >
                  <span className={styles.reactionIcon} data-slot="reaction-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10v11H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3Zm0 0 4-8c2 0 3 1 3 3l-1 5h5a3 3 0 0 1 3 3l-2 6a3 3 0 0 1-3 2H7" /></svg></span>
                  <span className={styles.reactionCount} aria-hidden="true">{new Intl.NumberFormat('es-AR').format(event.voteSummary.up)}</span>
                  <span className={styles.actionLabel} aria-hidden="true">Sigue</span>
                </motion.button>
                <motion.button
                  className={styles.voteButton}
                  type="button"
                  data-reaction="down"
                  aria-label={`Ya pasó. ${reactionCountLabel(event.voteSummary.down, 'ya pasó')}`}
                  aria-pressed={event.myVote === 'down'}
                  aria-disabled={voteInProgress || cooldownSeconds > 0}
                  aria-busy={pending || undefined}
                  {...(voteInProgress || cooldownSeconds > 0 ? {} : { whileTap: { scale: 0.98 } })}
                  onClick={() => onVote('down')}
                >
                  <span className={styles.reactionIcon} data-slot="reaction-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 14V3H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3Zm0 0 4 8c2 0 3-1 3-3l-1-5h5a3 3 0 0 0 3-3l-2-6a3 3 0 0 0-3-2H7" /></svg></span>
                  <span className={styles.reactionCount} aria-hidden="true">{new Intl.NumberFormat('es-AR').format(event.voteSummary.down)}</span>
                  <span className={styles.actionLabel} aria-hidden="true">Ya pasó</span>
                </motion.button>
              </div>
              <EventReport eventId={event.id} eventTitle={event.title} onRefresh={onRefresh} />
            </div>
            {hasNegativeMajority && <p className={styles.voteWarning}>La mayoría indica que quizá ya pasó.</p>}
            {eventVoteFailure && !voteNeedsCooldown && (
              <div className={styles.voteError}>
                <p role="alert"><Icon name="alert" />{voteFailureMessage(eventVoteFailure.error)}</p>
                {eventVoteFailure.error instanceof EventsApiError && eventVoteFailure.error.status === 404
                  ? <button type="button" onClick={onRefresh}>Actualizar avisos</button>
                  : <button type="button" onClick={() => onVote(eventVoteFailure.value)}><Icon name="check" />Reintentar</button>}
              </div>
            )}
          </div>
        </div>
      </article>
  );
}

function EventSkeleton({ compact }: { compact: boolean }) {
  return <li className={styles.item} data-slot="event-skeleton">
    <div className={styles.meta}>
      <span className={styles.skeletonCategory}><Skeleton className={styles.skeletonDot} /><Skeleton className={styles.skeletonCategoryName} /></span>
      <Skeleton className={styles.skeletonAge} />
    </div>
    <Skeleton className={styles.skeletonTitle} />
    {!compact && <div className={styles.skeletonDescription}>
      <Skeleton className={styles.skeletonDescriptionLine} />
      <Skeleton className={styles.skeletonDescriptionLineShort} />
    </div>}
    <Skeleton className={styles.skeletonTerritory} />
    <div className={styles.skeletonActions}>
      <Skeleton className={styles.skeletonReaction} />
      <Skeleton className={styles.skeletonReaction} />
      <Skeleton className={styles.skeletonReport} />
    </div>
  </li>;
}

type EventListProps = {
  refreshRevision?: number;
  onReadAvailabilityChange?: ReadAvailabilityChange;
  compact?: boolean;
  filters?: EventFilters;
  onFiltersChange?: (filters: EventFilters) => void;
  onViewAll?: () => void;
};

export function EventList({
  refreshRevision = 0,
  onReadAvailabilityChange,
  compact = false,
  filters: controlledFilters,
  onFiltersChange,
  onViewAll,
}: EventListProps) {
  const [internalFilters, setInternalFilters] = useState<EventFilters>({ category: '', localityId: '', hours: '24' });
  const filters = controlledFilters ?? internalFilters;
  const [localities, setLocalities] = useState<LocalityOption[]>([]);
  const [localitiesStatus, setLocalitiesStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [transientLocalitiesError, setTransientLocalitiesError] = useState(false);
  const localitiesLoaded = useRef(false);
  const [items, setItems] = useState<EventListItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [showInitialSkeleton, setShowInitialSkeleton] = useState(false);
  const [announcement, setAnnouncement] = useState('Cargando avisos…');
  const [error, setError] = useState<string | null>(null);
  const [transientReadError, setTransientReadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [pendingVote, setPendingVote] = useState<{ eventId: string; value: VoteValue } | null>(null);
  const [voteFailure, setVoteFailure] = useState<VoteFailure | null>(null);
  const [voteCooldown, setVoteCooldown] = useState<VoteCooldown | null>(null);
  const [voteClock, setVoteClock] = useState(0);
  const requestVersion = useRef(0);
  const moreController = useRef<AbortController | null>(null);
  const refreshController = useRef<AbortController | null>(null);
  const loadedPageCount = useRef(1);
  const handledRefreshRevision = useRef(refreshRevision);
  const voteInFlight = useRef(false);
  const pendingEndFocus = useRef(false);
  const pendingRecoveryFocus = useRef(false);
  const itemsList = useRef<HTMLUListElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const emptyHeading = useRef<HTMLHeadingElement>(null);
  const errorPanel = useRef<HTMLDivElement>(null);
  const pageSize = compact ? 3 : 20;

  useEffect(() => {
    if (status !== 'loading' || items.length > 0) {
      setShowInitialSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowInitialSkeleton(true), 120);
    return () => window.clearTimeout(timer);
  }, [items.length, status]);

  useLayoutEffect(() => {
    if (pendingRecoveryFocus.current && status !== 'loading') {
      pendingRecoveryFocus.current = false;
      if (status === 'error') (errorPanel.current ?? listHeading.current)?.focus();
      else {
        const target = itemsList.current?.querySelector<HTMLHeadingElement>('li:first-child h3')
          ?? emptyHeading.current
          ?? listHeading.current;
        target?.focus();
      }
    }
    if (pendingEndFocus.current && !loadingMore && !nextCursor) {
      pendingEndFocus.current = false;
      itemsList.current?.querySelector<HTMLHeadingElement>('li:last-child h3')?.focus();
    }
  }, [items.length, loadingMore, nextCursor, status]);

  useEffect(() => {
    if (compact || localitiesLoaded.current) return;
    const controller = new AbortController();
    setLocalitiesStatus('loading');
    void getLocalities(controller.signal, (failure) => {
      setLocalitiesStatus('error');
      const sharedFailure = isSharedReadFailure(failure);
      setTransientLocalitiesError(sharedFailure);
      onReadAvailabilityChange?.('localities', sharedFailure);
    }).then((result) => {
      if (controller.signal.aborted) return;
      setLocalities(result.items);
      localitiesLoaded.current = true;
      setLocalitiesStatus('ready');
      setTransientLocalitiesError(false);
      onReadAvailabilityChange?.('localities', false);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setLocalitiesStatus('error');
        setTransientLocalitiesError(false);
        onReadAvailabilityChange?.('localities', false);
      }
    });
    return () => {
      controller.abort();
      onReadAvailabilityChange?.('localities', false);
    };
  }, [compact, onReadAvailabilityChange, refreshRevision]);

  useEffect(() => {
    const controller = new AbortController();
    const version = ++requestVersion.current;
    loadedPageCount.current = 1;
    setStatus('loading');
    setAnnouncement('Cargando avisos…');
    setError(null);
    setTransientReadError(false);
    onReadAvailabilityChange?.('events', false);
    setNextCursor(null);
    setMoreError(null);
    setLoadingMore(false);
    void getEventPage(filters, null, controller.signal, pageSize, (failure) => {
      if (!controller.signal.aborted) {
        setError(failureMessage(failure));
        const sharedFailure = isSharedReadFailure(failure);
        setTransientReadError(sharedFailure);
        onReadAvailabilityChange?.('events', sharedFailure);
        setStatus('error');
      }
    }).then((page) => {
      if (requestVersion.current !== version) return;
      setItems(page.items);
      setError(null);
      setTransientReadError(false);
      onReadAvailabilityChange?.('events', false);
      setNextCursor(page.nextCursor);
      setAnnouncement(page.items.length === 0
        ? filters.category || filters.localityId
          ? 'No hay avisos con estos filtros.'
          : `Sin avisos en ${filters.hours === '24' ? 'las últimas 24 h' : filters.hours === '72' ? 'las últimas 72 h' : 'los últimos 6 días'}.`
        : eventCountAnnouncement(page.items.length));
      setStatus('ready');
    }).catch((failure) => {
      if (controller.signal.aborted || requestVersion.current !== version) return;
      setError(failureMessage(failure));
      setTransientReadError(false);
      onReadAvailabilityChange?.('events', false);
      setAnnouncement('');
      setStatus('error');
    });
    return () => {
      controller.abort();
      onReadAvailabilityChange?.('events', false);
      moreController.current?.abort();
      if (requestVersion.current === version) requestVersion.current += 1;
    };
  }, [filters.category, filters.localityId, filters.hours, filters.zone, onReadAvailabilityChange, pageSize, retry]);

  useEffect(() => {
    if (refreshRevision === handledRefreshRevision.current || status !== 'ready') return;
    handledRefreshRevision.current = refreshRevision;
    const controller = new AbortController();
    const version = ++requestVersion.current;
      const pageCount = compact ? 1 : loadedPageCount.current;
    const currentFilters = { ...filters };
    refreshController.current?.abort();
    moreController.current?.abort();
    moreController.current = null;
    pendingEndFocus.current = false;
    setLoadingMore(false);
    refreshController.current = controller;

    void (async () => {
      const refreshedItems: EventListItem[] = [];
      let cursor: string | null = null;
      let refreshedPageCount = 0;
      while (refreshedPageCount < pageCount) {
        const page = await getEventPage(currentFilters, cursor, controller.signal, pageSize, (failure) => {
          setError(failureMessage(failure));
          const sharedFailure = isSharedReadFailure(failure);
          setTransientReadError(sharedFailure);
          onReadAvailabilityChange?.('events', sharedFailure);
        });
        if (controller.signal.aborted || requestVersion.current !== version) return;
        refreshedItems.push(...page.items);
        cursor = page.nextCursor;
        refreshedPageCount += 1;
        if (!cursor) break;
      }
      if (controller.signal.aborted || requestVersion.current !== version) return;
      setItems(refreshedItems);
      setError(null);
      setTransientReadError(false);
      onReadAvailabilityChange?.('events', false);
      setNextCursor(cursor);
      setMoreError(null);
      loadedPageCount.current = refreshedPageCount;
    })().catch((failure) => {
      if (!controller.signal.aborted && requestVersion.current === version) {
        setError(failureMessage(failure));
        setTransientReadError(false);
        onReadAvailabilityChange?.('events', false);
      }
    });

    return () => {
      controller.abort();
      onReadAvailabilityChange?.('events', false);
      if (refreshController.current === controller) refreshController.current = null;
      if (requestVersion.current === version) requestVersion.current += 1;
    };
  }, [compact, filters.category, filters.localityId, filters.hours, filters.zone, onReadAvailabilityChange, pageSize, refreshRevision, status]);

  useEffect(() => {
    if (!voteCooldown) return;
    let timer: number;
    const update = () => {
      const now = Date.now();
      setVoteClock(now);
      const remaining = voteCooldown.retryAt - now;
      if (remaining > 0) timer = window.setTimeout(update, Math.min(1000, remaining));
      else {
        setAnnouncement('Ya podés reaccionar en cualquier aviso.');
        timer = window.setTimeout(() => setVoteCooldown(null), 4500);
      }
    };
    update();
    return () => window.clearTimeout(timer);
  }, [voteCooldown]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    const version = requestVersion.current;
    const controller = new AbortController();
    moreController.current = controller;
    pendingEndFocus.current = true;
    setLoadingMore(true);
    setAnnouncement('Cargando más avisos…');
    setMoreError(null);
    setTransientReadError(false);
    onReadAvailabilityChange?.('events', false);
    try {
      const page = await getEventPage(filters, nextCursor, controller.signal, pageSize, (failure) => {
        setMoreError(failureMessage(failure));
        const sharedFailure = isSharedReadFailure(failure);
        setTransientReadError(sharedFailure);
        onReadAvailabilityChange?.('events', sharedFailure);
      });
      if (requestVersion.current !== version) return;
      setItems((current) => [...current, ...page.items]);
      setMoreError(null);
      setTransientReadError(false);
      onReadAvailabilityChange?.('events', false);
      setNextCursor(page.nextCursor);
      loadedPageCount.current += 1;
      pendingEndFocus.current = !page.nextCursor;
      const newCount = page.items.length;
      const totalCount = items.length + newCount;
      setAnnouncement(newCount === 0
        ? `No se agregaron avisos. Hay ${totalCount} en la lista.`
        : `Se carg${newCount === 1 ? 'ó' : 'aron'} ${new Intl.NumberFormat('es-AR').format(newCount)} ${newCount === 1 ? 'aviso' : 'avisos'} más. Hay ${new Intl.NumberFormat('es-AR').format(totalCount)} en la lista.`);
    } catch (failure) {
      if (!controller.signal.aborted && requestVersion.current === version) {
        setMoreError(failureMessage(failure));
        setTransientReadError(false);
        onReadAvailabilityChange?.('events', false);
        setAnnouncement('No se pudieron cargar más avisos.');
      }
    } finally {
      if (requestVersion.current === version) setLoadingMore(false);
      if (moreController.current === controller) moreController.current = null;
    }
  }

  function updateFilter(key: keyof EventFilters, value: string) {
    const nextFilters = { ...filters, [key]: value };
    if (onFiltersChange) onFiltersChange(nextFilters);
    else setInternalFilters(nextFilters);
  }

  async function submitVote(eventId: string, value: VoteValue) {
    if (voteInFlight.current || (voteCooldown && voteCooldown.retryAt > Date.now())) return;
    voteInFlight.current = true;
    setPendingVote({ eventId, value });
    setVoteFailure(null);
    setVoteCooldown(null);
    try {
      const result = await putEventVote(eventId, value);
      setItems((current) => current.map((item) => item.id === eventId
        ? { ...item, myVote: result.value, voteSummary: result.summary }
        : item));
      setAnnouncement(`Marcaste «${value === 'up' ? 'Sigue' : 'Ya pasó'}». ${reactionCountLabel(result.summary.up, 'sigue ocurriendo')}; ${reactionCountLabel(result.summary.down, 'ya pasó')}.`);
      setVoteCooldown(null);
      setVoteFailure(null);
    } catch (failure) {
      setVoteFailure({ eventId, value, error: failure });
      if (failure instanceof EventsApiError && (failure.status === 429 || (failure.status === 503 && failure.retryAfter !== null))) {
        const retryAfter = failure.retryAfter ?? 60;
        setVoteCooldown({ retryAt: Date.now() + retryAfter * 1000 });
        setAnnouncement(`Por ahora no podés reaccionar en ningún aviso. Probá de nuevo en ${formatPauseDuration(retryAfter)}.`);
      }
    } finally {
      voteInFlight.current = false;
      setPendingVote(null);
    }
  }

  const voteCooldownSeconds = voteCooldown
    ? Math.max(0, Math.ceil((voteCooldown.retryAt - (voteClock || Date.now())) / 1000))
    : 0;

  const hasScopeFilters = Boolean(filters.category || filters.localityId || filters.zone);
  const emptyPeriod = filters.hours === '24' ? 'las últimas 24 h' : filters.hours === '72' ? 'las últimas 72 h' : 'los últimos 6 días';

  return (
    <section className={`${styles.list} ${compact ? styles.compact : ''}`} aria-labelledby="event-list-heading">
      <div className={styles.heading}>
        {compact
          ? <h2 id="event-list-heading" ref={listHeading} tabIndex={-1}>Avisos recientes</h2>
          : <h1 id="event-list-heading" ref={listHeading} tabIndex={-1}>{filters.zone ? 'Avisos de esta zona' : 'Avisos de la comunidad'}</h1>}
        {compact && onViewAll && <button className={styles.viewAll} type="button" aria-label="Ver todos los avisos" onClick={onViewAll}>Ver todos</button>}
      </div>

      {!compact && <div className={styles.filters}>
        <label htmlFor="event-locality-filter">
          Localidad
          <NativeSelect id="event-locality-filter" value={filters.localityId} disabled={localitiesStatus !== 'ready'} onChange={(event) => updateFilter('localityId', event.target.value)} className={styles.filterSelect}>
            <NativeSelectOption value="">{localitiesStatus === 'loading' ? 'Cargando localidades…' : localitiesStatus === 'error' ? 'No disponibles' : 'Todas las localidades'}</NativeSelectOption>
            {localities.map((locality) => <NativeSelectOption key={locality.id} value={locality.id}>{locality.name}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label htmlFor="event-category-filter">
          Tipo de aviso
          <NativeSelect id="event-category-filter" value={filters.category} onChange={(event) => updateFilter('category', event.target.value)} className={styles.filterSelect}>
            <NativeSelectOption value="">Todas</NativeSelectOption>
            {EVENT_CATEGORY_OPTIONS.map(({ value, label }) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label htmlFor="event-period-filter">
          Período
          <NativeSelect id="event-period-filter" aria-describedby="period-filter-description" value={filters.hours} onChange={(event) => updateFilter('hours', event.target.value)} className={styles.filterSelect}>
            <NativeSelectOption value="24">24 h</NativeSelectOption>
            <NativeSelectOption value="72">72 h</NativeSelectOption>
            <NativeSelectOption value="144">144 h</NativeSelectOption>
          </NativeSelect>
        </label>
      </div>}
      {!compact && <p id="period-filter-description" className={styles.srOnly}>El período muestra los avisos de las últimas horas.</p>}

      {localitiesStatus === 'error' && !(onReadAvailabilityChange && transientLocalitiesError) && (
        <div className={styles.localityError} role="alert">
          <p><Icon name="alert" />Localidades no disponibles.</p>
        </div>
      )}

      {items.length > 0 && <p className={styles.reactionGuide}>
        <span>Vigencia:</span><span><Icon name="thumbsUp" />Sigue</span><span><Icon name="thumbsDown" />Ya pasó</span>
      </p>}

      <p className={styles.status} aria-hidden="true">
        {loadingMore ? 'Cargando más avisos…' : status === 'loading' && items.length > 0 ? 'Actualizando avisos…' : ''}
      </p>
      <p className={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">{announcement}</p>

      {status === 'loading' && items.length === 0 && showInitialSkeleton && <div className={styles.initialSkeleton} role="group" aria-label="Avisos en carga" aria-busy="true">
        <ul className={styles.items} aria-hidden="true">
          {Array.from({ length: Math.min(pageSize, 3) }, (_, index) => <EventSkeleton key={index} compact={compact} />)}
        </ul>
      </div>}

      {voteCooldown && <div className={`${styles.reactionPause} ${voteCooldownSeconds > 0 ? '' : styles.reactionPauseResolved}`}>
        <Icon name={voteCooldownSeconds > 0 ? 'alert' : 'check'} />
        <div>
          <p>
            {voteCooldownSeconds > 0
              ? 'Por ahora no podés reaccionar en ningún aviso.'
              : 'Ya podés reaccionar en cualquier aviso.'}
          </p>
          {voteCooldownSeconds > 0 && <span aria-hidden="true">Probá de nuevo en {formatPauseDuration(voteCooldownSeconds)}.</span>}
        </div>
      </div>}

      {error && !(onReadAvailabilityChange && transientReadError) && (
        <div ref={errorPanel} className={styles.error} role="alert" tabIndex={-1}>
          <p><Icon name="alert" />{error}{items.length > 0 && ' Se conservan los últimos avisos cargados.'}</p>
        </div>
      )}

      {status === 'ready' && items.length === 0 && <motion.div className={styles.empty} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
        <div className={styles.emptyVisual} aria-hidden="true"><Icon name="map" /></div>
        <div className={styles.emptyContent}>
          <h3 ref={emptyHeading} tabIndex={-1}>{hasScopeFilters ? 'No hay avisos con estos filtros.' : `Sin avisos en ${emptyPeriod}.`}</h3>
          <p>{hasScopeFilters ? 'Probá otro tipo de aviso, localidad o período.' : 'Ampliá el período o compartí el primer aviso.'}</p>
          {hasScopeFilters ? <button className={styles.emptyAction} type="button" onClick={() => { const next = { category: '', localityId: '', hours: filters.hours }; if (onFiltersChange) onFiltersChange(next); else setInternalFilters(next); }}>Quitar filtros</button>
            : Number(filters.hours) < (compact ? 72 : 144) ? <button className={styles.emptyAction} type="button" onClick={() => updateFilter('hours', filters.hours === '24' ? '72' : '144')}>Ampliar a {filters.hours === '24' ? '72 h' : '6 días'}</button>
              : <a className={styles.emptyAction} href="/publish">Publicar un aviso</a>}
        </div>
      </motion.div>}

      {items.length > 0 && <>
        <motion.ul ref={itemsList} layout="position" className={styles.items} aria-label="Avisos recientes" aria-busy={loadingMore}>
          <AnimatePresence mode="popLayout">
            {items.map((item, index) => <motion.li
              key={item.id}
              className={styles.item}
              layout="position"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
              transition={{ duration: 0.18, delay: Math.min(index * 0.04, 0.12) }}
            >
              <EventItem
                event={item}
                compact={compact}
                pending={pendingVote?.eventId === item.id}
                voteInProgress={pendingVote !== null}
                cooldownSeconds={voteCooldownSeconds}
                voteFailure={voteFailure}
                onVote={(value) => { void submitVote(item.id, value); }}
                onRefresh={() => {
                  pendingRecoveryFocus.current = true;
                  setVoteFailure(null);
                  setRetry((current) => current + 1);
                }}
              />
            </motion.li>)}
          </AnimatePresence>
        </motion.ul>
        {moreError && !(onReadAvailabilityChange && transientReadError) && <p className={styles.moreError} role="alert">{moreError}</p>}
        {nextCursor && !compact && (
          <button className={styles.more} type="button" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? 'Cargando más avisos…' : 'Cargar más avisos'}
          </button>
        )}
      </>}

      {pendingVote && !items.some((item) => item.id === pendingVote.eventId) && (
        <p className={`${styles.voteStatus} ${styles.srOnly}`} role="status">Actualizando la reacción…</p>
      )}
    </section>
  );
}
