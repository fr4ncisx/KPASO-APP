import { SeverityLabel } from '../events/SeverityLabel.tsx';
import { EmailVerification } from './EmailVerification.tsx';
import { SeverityCorrection } from './SeverityCorrection.tsx';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { severityMapLabels, type Severity } from '../events/severity.ts';
import { BrandLogo } from '../../components/BrandLogo.tsx';
import { PublicFooter } from '../../components/PublicFooter.tsx';
import { EVENT_CATEGORY_OPTIONS } from '../events/events-api.ts';
import { Button } from '../../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import { Skeleton } from '../../components/ui/skeleton.tsx';
import { getPublicOrigin } from './moderation-origin.ts';
import { ModerationStatusPanel, ModerationStatusSkeleton, ModerationUnavailableState } from './ModerationStatusPanel.tsx';
import styles from './ModerationPage.module.css';
import {
  getModeratorSession,
  getModerationQueuePage,
  ModerationApiError,
  postModerationAction,
  type ModerationAction,
  type ModerationReasonCode,
  type ModeratorRole,
  type GeminiModerationSignal,
  type LocalModerationSignal,
  type ModerationPriority,
  type ModerationQueueItem,
  type ReportReason,
} from './moderation-api.ts';

const reportReasonLabels: Record<ReportReason, string> = {
  duplicate: 'Aviso duplicado',
  misleading: 'Información engañosa',
  inappropriate: 'Contenido inapropiado',
  personal_data: 'Datos personales expuestos',
};

const priorityLabels: Record<ModerationPriority, string> = {
  urgent: 'Revisar primero',
  elevated: 'Prioridad alta',
  review: 'Revisión',
};

const localSignalLabels: Record<LocalModerationSignal, string> = {
  personal_data: 'Posibles datos personales',
  duplicate: 'Posible duplicado',
};

const geminiSignalLabels: Record<GeminiModerationSignal, string> = {
  inappropriate: 'Contenido posiblemente inapropiado',
  threat: 'Posible amenaza',
};

const actionReasonOptions: Record<ModerationAction, { value: ModerationReasonCode; label: string }[]> = {
  hide: [
    { value: 'duplicate', label: 'Aviso duplicado' },
    { value: 'misleading', label: 'Información engañosa' },
    { value: 'inappropriate', label: 'Contenido inapropiado' },
    { value: 'personal_data', label: 'Datos personales expuestos' },
  ],
  restore: [
    { value: 'mistaken_hide', label: 'Ocultamiento equivocado' },
    { value: 'new_evidence', label: 'Nueva evidencia' },
  ],
};

const categoryLabels: Record<string, string> = Object.fromEntries(EVENT_CATEGORY_OPTIONS.map(({ value, label }) => [value, label]));
const authErrorMessages: Record<string, string> = {
  EMAIL_DELIVERY_UNAVAILABLE: 'El envío de códigos todavía no está habilitado. Volvé más tarde.',
  TEMPORARILY_UNAVAILABLE: 'No pudimos completar el acceso. Esperá un momento y volvé a iniciar sesión.',
  INVALID_AUTHENTICATION_RESPONSE: 'El inicio de sesión venció o no es válido. Volvé a iniciar sesión con Google.',
  FORBIDDEN: 'Esta cuenta no tiene acceso a la revisión privada. Consultá con la persona que administra el equipo.',
  RATE_LIMITED: 'Alcanzaste el límite de intentos. Esperá al menos un minuto antes de volver a probar.',
};

function formatDate(value: string) {
  return new Intl.DateTimeFormat('es-AR', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function formatCount(value: number) {
  return new Intl.NumberFormat('es-AR').format(value);
}

function GoogleMark() {
  return (
    <svg className={styles.googleIcon} viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" focusable="false">
      <path fill="#4285F4" d="M17.64 9.2045c0-.6381-.0573-1.2518-.1636-1.8409H9v3.4814h4.8436c-.2086 1.125-.8427 2.0782-1.7959 2.7164v2.2581h2.9087c1.7018-1.5668 2.6836-3.874 2.6836-6.615Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.4673-.806 5.9564-2.1805l-2.9087-2.2581c-.8059.54-1.8368.859-3.0477.859-2.344 0-4.3282-1.5831-5.036-3.7104H.9574v2.3318C2.4382 15.9832 5.4818 18 9 18Z" />
      <path fill="#FBBC05" d="M3.964 10.71c-.18-.54-.2822-1.1168-.2822-1.71s.1023-1.17.2823-1.71V4.9582H.9573A8.9965 8.9965 0 0 0 0 9c0 1.4523.3477 2.8268.9573 4.0418L3.964 10.71Z" />
      <path fill="#EA4335" d="M9 3.5795c1.3214 0 2.5077.4541 3.4405 1.346l2.5813-2.5814C13.4632.8918 11.4259 0 9 0 5.4818 0 2.4382 2.0168.9573 4.9582L3.964 7.29C4.6718 5.1627 6.6559 3.5795 9 3.5795Z" />
    </svg>
  );
}

function ModerationQueueSkeleton() {
  return <div className={styles.reportList} data-slot="moderation-skeleton" aria-hidden="true">
    {Array.from({ length: 3 }, (_, index) => <div className={styles.reportSkeletonCard} data-slot="moderation-skeleton-card" key={index}>
      <div className={styles.reportSkeletonMetaRow}><Skeleton className={styles.reportSkeletonChip} /><Skeleton className={styles.reportSkeletonMeta} /></div>
      <div className={styles.reportSkeletonTitleGroup}><Skeleton className={styles.reportSkeletonTitle} /><Skeleton className={styles.reportSkeletonDate} /></div>
      <Skeleton className={styles.reportSkeletonDescription} />
      <div className={styles.signalGroups}>
        {Array.from({ length: 3 }, (_, group) => <div className="grid gap-1" key={group}>
          <Skeleton className={styles.reportSkeletonSourceLabel} />
          <div className={styles.reportSkeletonReasons}><Skeleton className={styles.reportSkeletonReason} /><Skeleton className={styles.reportSkeletonReasonShort} /></div>
        </div>)}
      </div>
      <div className={styles.reportSkeletonActions}><Skeleton className={styles.reportSkeletonAction} /></div>
    </div>)}
  </div>;
}

function isExpiredSession(error: unknown) {
  return error instanceof ModerationApiError && error.status === 401;
}

function isModerationUnavailable(error: unknown) {
  return error instanceof ModerationApiError && error.status === 404;
}

export function ModerationPage() {
  const publicOrigin = getPublicOrigin(window.location.origin, import.meta.env.VITE_PUBLIC_ORIGIN);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unauthenticated' | 'email' | 'unavailable' | 'recovering' | 'error'>('loading');
  const [showAccessSkeleton, setShowAccessSkeleton] = useState(false);
  const [isLoadingInitialQueue, setIsLoadingInitialQueue] = useState(false);
  const [showInitialQueueSkeleton, setShowInitialQueueSkeleton] = useState(false);
  const [role, setRole] = useState<ModeratorRole | null>(null);
  const [items, setItems] = useState<ModerationQueueItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'all' | ModerationPriority>('all');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'visible' | 'hidden'>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | Severity>('all');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [statusMessage, setStatusMessage] = useState(() => authErrorMessages[new URLSearchParams(window.location.search).get('auth_error') ?? ''] ?? '');
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [pendingAction, setPendingAction] = useState<{ eventId: string; title: string; action: ModerationAction; publicExpired: boolean } | null>(null);
  const [reasonCode, setReasonCode] = useState<ModerationReasonCode | ''>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const accessTitleRef = useRef<HTMLHeadingElement>(null);
  const queueController = useRef<AbortController | null>(null);
  const showReadFailure = () => setErrorMessage(items.length ? 'No pudimos actualizar la cola. Mostramos los avisos disponibles.' : 'No pudimos cargar la cola de revisión.');

  useEffect(() => () => queueController.current?.abort(), []);

  useEffect(() => {
    if (status === 'unauthenticated') accessTitleRef.current?.focus();
  }, [status]);

  useEffect(() => {
    if (status !== 'loading') return;
    const timer = window.setTimeout(() => setShowAccessSkeleton(true), 120);
    return () => window.clearTimeout(timer);
  }, [status]);

  useEffect(() => {
    if (!isLoadingInitialQueue) {
      setShowInitialQueueSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowInitialQueueSkeleton(true), 120);
    return () => window.clearTimeout(timer);
  }, [isLoadingInitialQueue]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const session = await getModeratorSession(controller.signal, () => {
          setErrorMessage('No pudimos comprobar el acceso. La recuperación es automática.');
          setStatus('recovering');
        });
        setRole(session.role);
        setErrorMessage('');
        setIsLoadingInitialQueue(true);
        setStatus('ready');
        const page = await getModerationQueuePage(null, controller.signal, () => {
          showReadFailure(); setStatus('recovering');
        });
        setItems(page.items);
        setNextCursor(page.nextCursor);
        setStatus('ready');
        setErrorMessage('');
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ModerationApiError && error.code === 'EMAIL_VERIFICATION_REQUIRED') { setStatus('email'); return; }
        if (isExpiredSession(error)) {
          setRole(null);
          setStatus('unauthenticated');
          setStatusMessage((current) => current || 'Tu sesión no está activa. Iniciá sesión para revisar la cola.');
          return;
        }
        if (isModerationUnavailable(error)) {
          setStatus('unavailable');
          return;
        }
        setErrorMessage('No pudimos cargar la cola de revisión.');
        setStatus('error');
      } finally {
        if (!controller.signal.aborted) setIsLoadingInitialQueue(false);
      }
    })();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (pendingAction && !dialog.open) dialog.showModal();
    if (!pendingAction && dialog.open) dialog.close();
  }, [pendingAction]);

  async function loadMore() {
    if (!nextCursor) return;
    setIsLoadingMore(true);
    setErrorMessage('');
    try {
      queueController.current?.abort();
      const controller = new AbortController();
      queueController.current = controller;
      const page = await getModerationQueuePage(nextCursor, controller.signal, showReadFailure);
      setErrorMessage('');
      setItems((current) => [...current, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (error) {
      if (isExpiredSession(error)) {
        setItems([]);
        setNextCursor(null);
        setRole(null);
        setStatus('unauthenticated');
        setStatusMessage('Tu sesión no está activa. Iniciá sesión para revisar la cola.');
      } else if (isModerationUnavailable(error)) {
        setItems([]);
        setNextCursor(null);
        setRole(null);
        setStatus('unavailable');
      } else {
        setErrorMessage('No pudimos cargar más avisos.');
      }
    } finally {
      setIsLoadingMore(false);
    }
  }

  async function confirmAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pendingAction || !reasonCode) return;
    setIsSubmitting(true);
    setErrorMessage('');
    try {
      const result = await postModerationAction(pendingAction.eventId, pendingAction.action, reasonCode);
      setItems((current) => current.map((item) => item.eventId === result.eventId ? { ...item, hidden: result.hidden } : item));
      setStatusMessage(result.changed
        ? result.hidden ? 'Aviso oculto.' : 'Aviso restaurado.'
        : result.hidden ? 'El aviso ya estaba oculto.' : 'El aviso ya estaba visible.');
      setPendingAction(null);
      setReasonCode('');
    } catch (error) {
      if (isExpiredSession(error)) {
        setItems([]);
        setNextCursor(null);
        setRole(null);
        setPendingAction(null);
        setStatus('unauthenticated');
        setStatusMessage('Tu sesión venció. Iniciá sesión para revisar la cola.');
      } else {
        setErrorMessage('No pudimos confirmar el cambio. Revisá la conexión e intentá de nuevo.');
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  function openAction(item: ModerationQueueItem, action: ModerationAction) {
    setReasonCode('');
    setErrorMessage('');
    setPendingAction({ eventId: item.eventId, title: item.title, action, publicExpired: item.publicExpired });
  }

  const reasonOptions = pendingAction ? actionReasonOptions[pendingAction.action] : [];
  const counts = useMemo(() => ({
    total: items.length,
    urgent: items.filter((item) => item.priority === 'urgent').length,
    highRisk: items.filter((item) => item.severity === 'high' || item.severity === 'critical').length,
    hidden: items.filter((item) => item.hidden).length,
  }), [items]);
  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false;
      if (visibilityFilter === 'visible' && item.hidden) return false;
      if (visibilityFilter === 'hidden' && !item.hidden) return false;
      if (severityFilter !== 'all' && (item.severity ?? 'unknown') !== severityFilter) return false;
      if (query && !item.title.toLowerCase().includes(query) && !item.locality.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [items, priorityFilter, searchQuery, severityFilter, visibilityFilter]);
  const hasActiveFilters = searchQuery.trim() !== '' || priorityFilter !== 'all' || visibilityFilter !== 'all' || severityFilter !== 'all';
  const selectedItem = filteredItems.find((item) => item.eventId === selectedId) ?? filteredItems[0] ?? null;

  function clearFilters() {
    setSearchQuery('');
    setPriorityFilter('all');
    setVisibilityFilter('all');
    setSeverityFilter('all');
  }

  function handleQueueKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (filteredItems.length <= 1) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedId(filteredItems[(index + 1) % filteredItems.length]!.eventId);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedId(filteredItems[(index - 1 + filteredItems.length) % filteredItems.length]!.eventId);
    }
  }

  return (
    <div className={styles.page}>
      <a className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground" href="#moderation-content">Saltar al contenido</a>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <a href={`${publicOrigin}/`} aria-label="KPASÓ, ir al inicio"><BrandLogo className="brand-logo h-10 w-auto" /></a>
          <div className="flex items-center gap-2 sm:gap-4">
            <a href={`${publicOrigin}/map`} className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline-offset-4 hover:text-primary hover:underline">Volver al mapa</a>
            {role && <span className="hidden rounded-lg border border-border px-3 py-1 text-xs text-muted-foreground sm:inline">{role === 'admin' ? 'Administración' : 'Moderación'}</span>}
            {role && <form action="/api/v1/admin/auth/logout" method="post"><Button variant="secondary" size="small" type="submit">Cerrar sesión</Button></form>}
          </div>
        </div>
      </header>

      <main id="moderation-content" className={styles.inner}>
        {status === 'loading' && (
          <>
            <p className="sr-only" role="status">Verificando acceso…</p>
            {showAccessSkeleton
              ? <ModerationStatusSkeleton />
              : <p className={styles.loading} aria-hidden="true"><Icon name="map" />Verificando acceso…</p>}
          </>
        )}

        {status === 'unauthenticated' && (
          <ModerationStatusPanel
            tone="access"
            icon="lock"
            title="Acceso restringido"
            description={statusMessage || 'Iniciá sesión con una cuenta autorizada para revisar la cola.'}
            headingRef={accessTitleRef}
          >
            <a className={styles.googleButton} href="/api/v1/admin/auth/login">
              <GoogleMark />
              <span>Iniciar sesión con Google</span>
            </a>
          </ModerationStatusPanel>
        )}

        {status === 'email' && <EmailVerification onVerified={() => window.location.reload()} />}
        {status === 'unavailable' && <ModerationUnavailableState />}

        {(status === 'error' || status === 'recovering') && (
          <ModerationStatusPanel
            tone={status === 'recovering' ? 'recovery' : 'error'}
            icon={status === 'recovering' ? 'map' : 'alert'}
            title="No se pudo abrir la revisión"
            description={errorMessage}
          />
        )}

        {status === 'ready' && (
          <>
            <section className={styles.pageIntro} aria-labelledby="page-title">
              <div>
                <h1 id="page-title">Revisión de avisos</h1>
                <p>Reportes y señales orientan la revisión; la decisión siempre es de una persona moderadora.</p>
              </div>
              <p className={styles.retentionNote}>Los avisos salen de las vistas públicas a las 144 horas y se eliminan a los 14 días.</p>
            </section>

            <section className={styles.kpiGrid} aria-label="Resumen de la cola">
              <button
                type="button"
                className={`${styles.kpiButton} ${!hasActiveFilters ? styles.kpiButtonActive : ''}`}
                onClick={clearFilters}
              >
                <span className={styles.kpiLabel}>En cola</span>
                <span className={styles.kpiValue}>{formatCount(counts.total)}</span>
              </button>
              <button
                type="button"
                className={`${styles.kpiButton} ${priorityFilter === 'urgent' ? styles.kpiButtonActive : ''}`}
                onClick={() => setPriorityFilter((current) => current === 'urgent' ? 'all' : 'urgent')}
              >
                <span className={styles.kpiLabel}>Urgentes</span>
                <span className={`${styles.kpiValue} ${styles.kpiUrgent}`}>{formatCount(counts.urgent)}</span>
              </button>
              <button
                type="button"
                className={`${styles.kpiButton} ${severityFilter === 'critical' ? styles.kpiButtonActive : ''}`}
                onClick={() => setSeverityFilter((current) => current === 'critical' ? 'all' : 'critical')}
              >
                <span className={styles.kpiLabel}>Peligro alto o crítico</span>
                <span className={`${styles.kpiValue} ${styles.kpiHigh}`}>{formatCount(counts.highRisk)}</span>
              </button>
              <button
                type="button"
                className={`${styles.kpiButton} ${visibilityFilter === 'hidden' ? styles.kpiButtonActive : ''}`}
                onClick={() => setVisibilityFilter((current) => current === 'hidden' ? 'all' : 'hidden')}
              >
                <span className={styles.kpiLabel}>Ocultos</span>
                <span className={styles.kpiValue}>{formatCount(counts.hidden)}</span>
              </button>
            </section>

            <section className={styles.toolbar} aria-label="Filtros de la cola">
              <label className={styles.filterField}>
                Buscar
                <input
                  type="search"
                  className={styles.filterInput}
                  placeholder="Título o localidad…"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                />
              </label>
              <label className={styles.filterField}>
                Prioridad
                <select className={styles.filterSelect} value={priorityFilter} onChange={(event) => setPriorityFilter(event.target.value as 'all' | ModerationPriority)}>
                  <option value="all">Todas</option>
                  <option value="urgent">Urgente</option>
                  <option value="elevated">Alta</option>
                  <option value="review">Normal</option>
                </select>
              </label>
              <label className={styles.filterField}>
                Visibilidad
                <select className={styles.filterSelect} value={visibilityFilter} onChange={(event) => setVisibilityFilter(event.target.value as 'all' | 'visible' | 'hidden')}>
                  <option value="all">Todos</option>
                  <option value="visible">Visibles</option>
                  <option value="hidden">Ocultos</option>
                </select>
              </label>
              <label className={styles.filterField}>
                Gravedad
                <select className={styles.filterSelect} value={severityFilter} onChange={(event) => setSeverityFilter(event.target.value as 'all' | Severity)}>
                  <option value="all">Todas</option>
                  <option value="critical">{severityMapLabels.critical}</option>
                  <option value="high">{severityMapLabels.high}</option>
                  <option value="caution">{severityMapLabels.caution}</option>
                  <option value="informational">{severityMapLabels.informational}</option>
                  <option value="unknown">{severityMapLabels.unknown}</option>
                </select>
              </label>
              {hasActiveFilters && (
                <Button variant="secondary" size="small" onClick={clearFilters}>
                  <Icon name="reset" />
                  Limpiar
                </Button>
              )}
            </section>

            <section className={styles.queue} aria-labelledby="queue-title" aria-busy={isLoadingInitialQueue || isLoadingMore}>
              {isLoadingInitialQueue && <p className="sr-only" role="status">Cargando avisos para revisar…</p>}
              <div className={styles.queueHeader}>
                <h2 id="queue-title">Prioridad de revisión</h2>
                {isLoadingInitialQueue
                  ? showInitialQueueSkeleton ? <Skeleton className={styles.reportSkeletonQueueCount} /> : <span className={styles.reportSkeletonQueueCountSpace} aria-hidden="true" />
                  : <p className="text-xs tabular-nums text-muted-foreground">{formatCount(filteredItems.length)} {filteredItems.length === 1 ? 'aviso' : 'avisos'}</p>}
              </div>

              {errorMessage && !pendingAction && <p className="mb-4 flex items-start gap-2 rounded-md border border-destructive/50 bg-destructive/5 px-4 py-3 text-sm text-destructive" role="alert"><Icon name="alert" />{errorMessage}</p>}
              {statusMessage && <p className="mb-4 rounded-md border border-primary/40 bg-primary/5 px-4 py-3 text-sm text-foreground" role="status">{statusMessage}</p>}

              {showInitialQueueSkeleton ? <ModerationQueueSkeleton /> : filteredItems.length === 0 && !isLoadingInitialQueue ? (
                <div className={styles.emptyQueue}>
                  <h3>{hasActiveFilters ? 'Ningún aviso coincide con los filtros' : 'No hay avisos para revisar'}</h3>
                  <p>{hasActiveFilters ? 'Probá limpiar los filtros para ver toda la cola activa.' : 'Los reportes y las señales que requieran atención aparecerán acá.'}</p>
                  {hasActiveFilters && <Button variant="secondary" onClick={clearFilters}><Icon name="reset" />Ver toda la cola</Button>}
                </div>
              ) : selectedItem ? (
                <div className={styles.workspace}>
                  <div className={styles.masterColumn}>
                    <ul className={styles.masterList} aria-label="Cola de avisos">
                      {filteredItems.map((item, index) => {
                        const isSelected = item.eventId === selectedItem.eventId;
                        const priorityClass = item.priority === 'urgent'
                          ? styles.masterItemUrgent
                          : item.priority === 'elevated'
                            ? styles.masterItemElevated
                            : styles.masterItemReview;
                        return (
                          <li key={item.eventId}>
                            <button
                              type="button"
                              className={`${styles.masterItem} ${priorityClass} ${isSelected ? styles.masterItemSelected : ''}`}
                              aria-current={isSelected ? 'true' : undefined}
                              onClick={() => setSelectedId(item.eventId)}
                              onKeyDown={(event) => handleQueueKeyDown(event, index)}
                            >
                              <span className={styles.masterTitle}>{item.title}</span>
                              <span className={styles.masterMeta}>
                                <span>{item.locality}</span>
                                <span>
                                  {item.hidden && <span className={styles.masterHiddenTag}>Oculto · </span>}
                                  {item.reports.total > 0 ? `${formatCount(item.reports.total)} rep.` : 'Señal automática'}
                                </span>
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    {nextCursor && <Button variant="secondary" onClick={() => void loadMore()} disabled={isLoadingMore}>{isLoadingMore ? 'Cargando más avisos…' : 'Cargar más avisos'}</Button>}
                  </div>

                  <div className={styles.inspectorColumn} aria-label="Detalle del aviso seleccionado">
                    <Card key={selectedItem.eventId} className={styles.reportCard} aria-labelledby={`event-title-${selectedItem.eventId}`}>
                      <CardHeader className="gap-3 pb-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`rounded-md border px-2.5 py-1 text-xs font-medium ${selectedItem.priority === 'urgent' ? 'border-destructive/50 bg-destructive/5 text-destructive' : selectedItem.priority === 'elevated' ? 'border-warning/50 bg-warning/10 text-warning' : 'border-border bg-secondary text-secondary-foreground'}`}>{priorityLabels[selectedItem.priority]}</span>
                          <span className="text-xs text-muted-foreground">{categoryLabels[selectedItem.category] ?? 'Otro'} · {selectedItem.locality}</span>
                          {selectedItem.hidden && <span className="rounded-md border border-warning/60 bg-warning/10 px-2.5 py-1 text-xs text-warning">Aviso oculto</span>}
                          {selectedItem.publicExpired && <span className="rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground">Vencido en vistas públicas</span>}
                        </div>
                        <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                          <div className="min-w-0">
                            <CardTitle id={`event-title-${selectedItem.eventId}`}>{selectedItem.title}</CardTitle>
                            <CardDescription className="mt-1">Publicado {formatDate(selectedItem.createdAt)} · vence {formatDate(selectedItem.publicExpiresAt)}</CardDescription>
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent className="grid gap-4 pt-0">
                        {selectedItem.description && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">{selectedItem.description}</p>}
                        <SeverityLabel severity={selectedItem.severity} source={selectedItem.severitySource} />
                        <div className={styles.signalGroups}>
                          {selectedItem.localSignals.length > 0 && <div aria-label="Señal local">
                            <p className="mb-1.5 text-xs font-medium text-muted-foreground">Señal local</p>
                            <p className={styles.signalReasons}>{selectedItem.localSignals.map((signal) => localSignalLabels[signal]).join(' · ')}</p>
                          </div>}
                          {selectedItem.geminiSignals.length > 0 && <div aria-label="Señal de Gemini">
                            <p className="mb-1.5 text-xs font-medium text-muted-foreground">Señal de Gemini</p>
                            <p className={styles.signalReasons}>{selectedItem.geminiSignals.map((signal) => geminiSignalLabels[signal]).join(' · ')}</p>
                          </div>}
                          {selectedItem.reports.total > 0 && <div aria-label="Reportes de la comunidad">
                            <p className="mb-1.5 text-xs font-medium text-muted-foreground">Reportes de la comunidad</p>
                            <p className={styles.signalReasons}>{(Object.entries(selectedItem.reports.reasons) as [ReportReason, number][])
                              .filter(([, count]) => count > 0)
                              .map(([reason, count]) => `${reportReasonLabels[reason]} · ${formatCount(count)}`).join(' / ')}</p>
                          </div>}
                        </div>
                        {selectedItem.publicExpired && <p className="text-xs leading-relaxed text-muted-foreground">Este aviso ya venció; cambiar su estado no lo volverá a publicar.</p>}
                        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
                          <SeverityCorrection eventId={selectedItem.eventId} title={selectedItem.title} severity={selectedItem.severity} onChange={(result) => {
                            setItems((current) => current.map((entry) => entry.eventId === selectedItem.eventId ? { ...entry, ...result } : entry));
                            setStatusMessage('Gravedad actualizada. El mapa y los avisos reflejarán el ajuste de moderación.');
                          }} onExpired={() => { setItems([]); setNextCursor(null); setRole(null); setStatus('unauthenticated'); setStatusMessage('Tu sesión venció. Iniciá sesión para continuar.'); }} />
                          {selectedItem.hidden
                            ? <Button variant="secondary" onClick={() => openAction(selectedItem, 'restore')} aria-label="Restaurar aviso"><Icon name="check" />Restaurar aviso</Button>
                            : <Button variant="secondary" onClick={() => openAction(selectedItem, 'hide')} aria-label="Ocultar aviso"><Icon name="hide" />Ocultar aviso</Button>}
                        </div>
                      </CardContent>
                    </Card>
                  </div>
                </div>
              ) : null}
            </section>
          </>
        )}
      </main>

      <dialog
        ref={dialogRef}
        className={styles.decisionDialog}
        aria-labelledby="decision-title"
        onClose={() => { setPendingAction(null); setReasonCode(''); }}
        onCancel={(event) => { if (isSubmitting) event.preventDefault(); }}
      >
        {pendingAction && (
          <form className="grid gap-5 p-5 sm:p-6" onSubmit={(event) => void confirmAction(event)}>
            <div className="grid gap-2">
              <p className="text-sm font-medium text-muted-foreground">Decisión de moderación</p>
              <h2 id="decision-title" className="text-xl font-semibold tracking-tight">{pendingAction.action === 'hide' ? 'Ocultar aviso' : 'Restaurar aviso'}</h2>
              <p className="text-sm leading-relaxed text-muted-foreground"><span className="font-medium text-foreground">{pendingAction.title}</span>{pendingAction.publicExpired ? ' ya venció en las vistas públicas; esta decisión no cambia su fecha de baja.' : pendingAction.action === 'hide' ? ' dejará de mostrarse en las vistas públicas.' : ' volverá a mostrarse mientras siga dentro del plazo público.'}</p>
            </div>
            <label className="grid gap-2 text-sm font-medium" htmlFor="moderation-reason">
              Motivo
              <select
                id="moderation-reason"
                required
                value={reasonCode}
                onChange={(event) => setReasonCode(event.target.value as ModerationReasonCode | '')}
                className="min-h-11 rounded-[var(--radius-control)] border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="" disabled>Elegí un motivo</option>
                {reasonOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            {errorMessage && <p className="flex items-start gap-2 text-sm text-destructive" role="alert"><Icon name="alert" />{errorMessage}</p>}
            <div className="flex flex-col-reverse justify-end gap-2 sm:flex-row">
              <Button variant="secondary" onClick={() => setPendingAction(null)} disabled={isSubmitting}><Icon name="close" />Cancelar</Button>
              <Button type="submit" variant={pendingAction.action === 'hide' ? 'destructive' : 'default'} disabled={isSubmitting || !reasonCode}>
                <Icon name={pendingAction.action === 'hide' ? 'hide' : 'check'} />{isSubmitting ? 'Guardando…' : pendingAction.action === 'hide' ? 'Confirmar ocultamiento' : 'Confirmar restauración'}
              </Button>
            </div>
          </form>
        )}
      </dialog>
      <div className={styles.footerContainer}>
        <PublicFooter origin={publicOrigin} />
      </div>
    </div>
  );
}
