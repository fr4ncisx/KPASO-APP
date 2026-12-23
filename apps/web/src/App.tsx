import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from './components/ui/button.tsx';
import { ReferenceMap } from './features/map/ReferenceMap.tsx';
import { HomePage } from './features/home/HomePage.tsx';
import { PublicationForm } from './features/events/PublicationForm.tsx';
import { EventList } from './features/events/EventList.tsx';
import type { EventFilters } from './features/events/events-api.ts';
import { useLiveUpdates } from './features/events/use-live-updates.ts';
import styles from './App.module.css';
import { PublicFooter } from './components/PublicFooter.tsx';
import { PublicNavbar } from './components/PublicNavbar.tsx';
import { Icon } from './components/ui/icon.tsx';
import type { ReadAvailabilityChange, ReadResource } from './features/events/read-recovery.ts';
import { ErrorPage } from './features/errors/ErrorPage.tsx';
import { motion } from 'motion/react';

type AppView = 'home' | 'map' | 'list' | 'publish';

function readAppView(): AppView {
  if (window.location.pathname === '/map') return 'map';
  if (window.location.pathname === '/events') return 'list';
  if (window.location.pathname === '/publish') return 'publish';
  return 'home';
}

export function App() {
  const [periodNotice, setPeriodNotice] = useState('');
  const [view, setView] = useState<AppView>(readAppView);
  const [zoneFilters, setZoneFilters] = useState<EventFilters | undefined>(undefined);
  const [mapFilters, setMapFilters] = useState<EventFilters>({ category: '', localityId: '', hours: '24' });
  const [unavailableReads, setUnavailableReads] = useState<Set<ReadResource>>(() => new Set());
  const liveUpdates = useLiveUpdates();
  const returnFocusToMap = useRef(false);
  const wasFailFast = useRef(false);
  const mainContent = useRef<HTMLElement>(null);
  const failFast = [...unavailableReads].some((resource) => resource !== 'localities');
  const navigateToView = (nextView: AppView, replace = false) => {
    if (nextView === 'map' && Number(mapFilters.hours) > 72) {
      setMapFilters((current) => ({ ...current, hours: '72' }));
      setPeriodNotice('El mapa muestra hasta las últimas 72 h. Ajustamos el período para esta vista.');
    } else setPeriodNotice('');
    const nextPath = nextView === 'home' ? '/' : nextView === 'map' ? '/map' : nextView === 'list' ? '/events' : '/publish';
    if (nextPath !== window.location.pathname) {
      if (replace) window.history.replaceState(null, '', nextPath);
      else window.history.pushState(null, '', nextPath);
    }
    setView(nextView);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  useEffect(() => {
    const restoreView = () => {
      const nextView = readAppView();
      if (nextView === 'map' && Number(mapFilters.hours) > 72) {
        setMapFilters((current) => ({ ...current, hours: '72' }));
        setPeriodNotice('El mapa muestra hasta las últimas 72 h. Ajustamos el período para esta vista.');
      }
      setView(nextView);
    };
    window.addEventListener('popstate', restoreView);
    return () => window.removeEventListener('popstate', restoreView);
  }, [mapFilters.hours]);

  const reportReadAvailability = useCallback<ReadAvailabilityChange>((resource, unavailable) => {
    setUnavailableReads((current) => {
      if (current.has(resource) === unavailable) return current;
      const next = new Set(current);
      if (unavailable) next.add(resource);
      else next.delete(resource);
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    if (view === 'map' && returnFocusToMap.current) {
      returnFocusToMap.current = false;
      mainContent.current?.focus();
    }
  }, [view]);

  useLayoutEffect(() => {
    if (failFast) wasFailFast.current = true;
    else if (wasFailFast.current) {
      wasFailFast.current = false;
      mainContent.current?.focus();
    }
  }, [failFast]);

  return (
    <>
      <div id="top" className={`${styles.page} ${view === 'map' ? styles.mapPage : ''} ${failFast ? styles.pageUnavailable : ''}`} inert={failFast} aria-hidden={failFast || undefined}>
      <a className={styles.skip} href="#content">Saltar al contenido</a>
      <PublicNavbar
        current={view === 'list' ? 'events' : view}
        onNavigate={(path) => {
          if (path === '/events') setZoneFilters(undefined);
          navigateToView(path === '/' ? 'home' : path === '/map' ? 'map' : path === '/events' ? 'list' : 'publish');
        }}
      />
      <main ref={mainContent} id="content" tabIndex={-1} className={styles.main}>
        {view === 'map' && <div className={styles.workspaceHeading}>
          <h1 className={styles.pageTitle}>¿Qué pasa cerca?</h1>
          <p className={styles.pageDescription}>Explorá los avisos de tu comunidad en Santa Fe, Santo Tomé y alrededores. Indicá si siguen o ya pasaron.</p>
        </div>}
        <p className={styles.periodNotice} role="status">{periodNotice}</p>
        <motion.section key={view} className={styles.view} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} aria-label="Vista seleccionada">
          {view === 'home' && <HomePage
            refreshRevision={liveUpdates.listRevision}
            onOpenMap={() => navigateToView('map')}
            onPublish={() => navigateToView('publish')}
          />}
          {view === 'map' && <div className={styles.mapLayout}>
            <ReferenceMap
              className={styles.mapMain ?? ''}
              filters={mapFilters}
              onFiltersChange={setMapFilters}
              onExploreZone={(zone) => { setZoneFilters({ ...mapFilters, zone }); navigateToView('list'); }}
              heatmapRevision={liveUpdates.heatmapRevision}
              onReadAvailabilityChange={reportReadAvailability}
            />
            <aside className={styles.sidebar} aria-label="Avisos recientes">
              <EventList
                compact
                filters={mapFilters}
                onFiltersChange={setMapFilters}
                onViewAll={() => { setZoneFilters(undefined); navigateToView('list'); }}
                refreshRevision={liveUpdates.listRevision}
                onReadAvailabilityChange={reportReadAvailability}
              />
            </aside>
          </div>}
          {view === 'list' && <>
            {zoneFilters?.zone && <div role="group" aria-label="Zona seleccionada"><Button variant="ghost" onClick={() => navigateToView('map')}><Icon name="map" />Volver al mapa</Button><Button variant="ghost" onClick={() => setZoneFilters({ category: zoneFilters.category, localityId: zoneFilters.localityId, hours: zoneFilters.hours })}>Ver avisos de todas las zonas</Button></div>}
            <EventList filters={zoneFilters ?? mapFilters} onFiltersChange={(next) => { setMapFilters({ category: next.category, localityId: next.localityId, hours: next.hours }); if (zoneFilters) setZoneFilters(next); }} refreshRevision={liveUpdates.listRevision} onReadAvailabilityChange={reportReadAvailability} />
          </>}
          {view === 'publish' && <PublicationForm
            onBack={() => { returnFocusToMap.current = true; navigateToView('map', true); }}
            turnstileSiteKey={import.meta.env.VITE_TURNSTILE_SITE_KEY}
            onReadAvailabilityChange={reportReadAvailability}
          />}
        </motion.section>
      </main>
      <PublicFooter />
      </div>
      {failFast && <ErrorPage status={503} recovering />}
    </>
  );
}
