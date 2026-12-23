import { normalizeSeverity, severityLevels, severityLabels, severityColors, severityRank } from '../events/severity.ts';
import { categoryIcons, selectContextMarkers, zoneContext, zoneSeverityLabel, type ContextMarker } from './map-context.ts';
import { ZonePopup } from './ZonePopup.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { ExpressionSpecification, GeoJSONSource, Map as MapInstance, Marker as MarkerInstance, MercatorCoordinate } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { EVENT_CATEGORY_OPTIONS, EVENT_CATEGORY_SHORT_LABELS, EventsApiError, getHeatmap, getLocalities } from '../events/events-api.ts';
import type { EventFilters, HeatmapCell, LocalityOption } from '../events/events-api.ts';
import styles from './ReferenceMap.module.css';
import { heatmapRadius } from './heatmap-scale.ts';
import { heatmapPoints } from './heatmap-points.ts';
import { sameViewport, viewportForCamera, viewportFromBounds, type MapViewport } from './map-viewport.ts';
import { isSharedReadFailure, waitForReadRecovery } from '../events/read-recovery.ts';
import type { ReadAvailabilityChange } from '../events/read-recovery.ts';
import { Button } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import type { IconName } from '../../components/ui/icon.tsx';
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select.tsx';

type Location = { longitude: number; latitude: number };
const emptyHeatmap = heatmapPoints([]);
const heatmapSourceId = 'kpaso-heatmap';
const mapCategories: { value: string; label: string; accessibleLabel: string; icon: IconName }[] = [
  { value: '', label: 'Todas', accessibleLabel: 'todas las categorías', icon: 'filter' },
  ...EVENT_CATEGORY_OPTIONS.map(({ value, label }) => ({
    value,
    label: EVENT_CATEGORY_SHORT_LABELS[value],
    accessibleLabel: label,
    icon: categoryIcons[value],
  })),
];

function heatmapMessage(error: unknown) {
  if (error instanceof EventsApiError) {
    if (error.code === 'VIEWPORT_TOO_LARGE' || error.code === 'VIEWPORT_TOO_DENSE') {
      return { message: 'No pudimos actualizar esta zona.', retryAfter: null };
    }
    if (error.status === 429) {
      const retryAfter = error.retryAfter ?? 60;
      return { message: `Volvemos a consultar en ${retryAfter} s.`, retryAfter };
    }
    if (error.retryAfter) {
      const retryAfter = error.retryAfter;
      return { message: `Volvemos a consultar en ${retryAfter} s.`, retryAfter };
    }
    if (error.status < 500 && error.status !== 408) {
      return { message: 'No se pudieron aplicar estos filtros al mapa.', retryAfter: null };
    }
  }
  return { message: 'Avisos del mapa no disponibles.', retryAfter: null };
}

function radiusExpression(resolutionMeters: number, padding = 0): ExpressionSpecification {
  const base = heatmapRadius(0, resolutionMeters);
  return ['interpolate', ['exponential', 2], ['zoom'], 0, base + padding, 22, base * 2 ** 22 + padding] as ExpressionSpecification;
}

function projectZoneCenters(map: MapInstance, cells: HeatmapCell[]) {
  return heatmapPoints(cells).features.map((feature) => {
    const point = map.project(feature.geometry.coordinates as [number, number]);
    return { x: point.x, y: point.y };
  });
}

function visibleViewport(map: MapInstance) {
  const bounds = map.getBounds();
  return viewportFromBounds([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()], map.getZoom?.() ?? 12.5);
}

export function ReferenceMap({
  className = '',
  selectedLocation = null,
  onLocationSelect,
  onRequestLocation,
  locating = false,
  disabled = false,
  heatmapRevision = 0,
  onReadAvailabilityChange,
  filters: controlledFilters,
  onFiltersChange,
  onExploreZone,
}: {
  className?: string;
  selectedLocation?: Location | null;
  onLocationSelect?: (location: Location) => void;
  onRequestLocation?: () => void;
  locating?: boolean;
  disabled?: boolean;
  heatmapRevision?: number;
  onReadAvailabilityChange?: ReadAvailabilityChange;
  filters?: EventFilters;
  onFiltersChange?: (filters: EventFilters) => void;
  onExploreZone?: (zone: string) => void;
} = {}) {
  const container = useRef<HTMLDivElement>(null);
  const moving = useRef(false);
  const [contextMarkers, setContextMarkers] = useState<ContextMarker[]>([]);
  const mapRef = useRef<MapInstance | null>(null);
  const focusedLocality = useRef('');
  const navigation = useRef<{ id: number; viewport: MapViewport } | null>(null);
  const navigationId = useRef(0);
  const coordinateRef = useRef<typeof MercatorCoordinate | null>(null);
  const readController = useRef<AbortController | null>(null);
  const applyPrepared = useRef<(() => void) | null>(null);
  const markerRef = useRef<MarkerInstance | null>(null);
  const createMarkerRef = useRef<(() => MarkerInstance) | null>(null);
  const onLocationSelectRef = useRef(onLocationSelect);
  const selectedLocationRef = useRef(selectedLocation);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [internalFilters, setInternalFilters] = useState<EventFilters>({ category: '', localityId: '', hours: '24' });
  const filters = controlledFilters ?? internalFilters;
  const [localities, setLocalities] = useState<LocalityOption[]>([]);
  const [localitiesStatus, setLocalitiesStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [transientLocalitiesError, setTransientLocalitiesError] = useState(false);
  const localitiesLoaded = useRef(false);
  const [heatmapStatus, setHeatmapStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');
  const [heatmapError, setHeatmapError] = useState<{ message: string; retryAfter: number | null } | null>(null);
  const [transientHeatmapError, setTransientHeatmapError] = useState(false);
  const [legendExpanded, setLegendExpanded] = useState(() => window.matchMedia?.('(min-width: 1200px)').matches ?? true);
  useEffect(() => {
    const media = window.matchMedia?.('(min-width: 1200px)');
    if (!media) return;
    const update = () => setLegendExpanded(media.matches);
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  const mapRecoveryAttempt = useRef(0);
  const [publicResolution, setPublicResolution] = useState(250);
  const [heatmapZoneCount, setHeatmapZoneCount] = useState(0);
  const [heatmapEventCount, setHeatmapEventCount] = useState(0);
  const [viewportRevision, setViewportRevision] = useState(0);
  const isPicker = Boolean(onLocationSelect);
  const [popup, setPopup] = useState<{ cell: HeatmapCell } | null>(null);
  const heatmapCells = useRef<HeatmapCell[]>([]);
  const selectZone = useRef<(point: { x: number; y: number }) => void>(() => {});

  function closePopup(restoreFocus = true) {
    setPopup(null);
    if (restoreFocus) mapRef.current?.getCanvas().focus();
  }

  function hideContextMarkers() {
    if (container.current?.parentElement?.contains(document.activeElement) && document.activeElement?.hasAttribute('data-context-marker')) mapRef.current?.getCanvas().focus();
    setContextMarkers([]);
  }

  useLayoutEffect(() => {
    selectZone.current = (point) => {
      const map = mapRef.current;
      if (!map) return;
      const features = map.queryRenderedFeatures([point.x, point.y], { layers: ['kpaso-zones-hit'] });
      const identifiers = new Set(features.map((feature) => feature.properties.zone));
      const candidates = heatmapCells.current.filter((cell) => cell.zone && identifiers.has(cell.zone)).map((cell) => {
        const coordinates = heatmapPoints([cell]).features[0]!.geometry.coordinates as [number, number];
        const position = map.project(coordinates);
        return { cell, distance: Math.hypot(position.x - point.x, position.y - point.y) };
      }).sort((left, right) => severityRank(right.cell.severity) - severityRank(left.cell.severity) || left.distance - right.distance || left.cell.zone!.localeCompare(right.cell.zone!));
      const selected = candidates[0]?.cell;
      map.getCanvas().style.cursor = selected ? 'pointer' : '';
      if (!selected) { closePopup(); return; }
      setPopup({ cell: selected });
    };
  });

  useEffect(() => {
    closePopup(false);
    hideContextMarkers();
  }, [filters.category, filters.localityId, filters.hours]);


  useEffect(() => {
    if (status !== 'error') return;
    const controller = new AbortController();
    const delay = [5, 10, 20, 30][Math.min(mapRecoveryAttempt.current++, 3)]!;
    void waitForReadRecovery(delay * 1000, controller.signal).then(() => {
      setStatus('loading');
      setAttempt((value) => value + 1);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [status]);

  useLayoutEffect(() => {
    onLocationSelectRef.current = disabled ? undefined : onLocationSelect;
  }, [disabled, onLocationSelect]);

  useEffect(() => {
    selectedLocationRef.current = selectedLocation;
    const map = mapRef.current;
    if (!map) return;
    if (!selectedLocation) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    if (!markerRef.current && createMarkerRef.current) {
      markerRef.current = createMarkerRef.current()
        .setLngLat([selectedLocation.longitude, selectedLocation.latitude])
        .addTo(map);
    } else {
      markerRef.current?.setLngLat([selectedLocation.longitude, selectedLocation.latitude]);
    }
    const bounds = map.getBounds();
    if (isPicker && (selectedLocation.longitude < bounds.getWest() || selectedLocation.longitude > bounds.getEast()
      || selectedLocation.latitude < bounds.getSouth() || selectedLocation.latitude > bounds.getNorth())) {
      map.easeTo({ center: [selectedLocation.longitude, selectedLocation.latitude], duration: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 500 });
    }
  }, [selectedLocation, status, isPicker]);

  useEffect(() => {
    if (isPicker || localitiesLoaded.current) return;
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
  }, [heatmapRevision, isPicker, onReadAvailabilityChange]);

  useEffect(() => {
    let stopped = false;
    let map: MapInstance | undefined;
    let resizeObserver: ResizeObserver | undefined;
    let removeKeyboard = () => {};
    const fail = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timeout);
      markerRef.current?.remove();
      markerRef.current = null;
      createMarkerRef.current = null;
      mapRef.current = null;
      resizeObserver?.disconnect();
      map?.remove();
      map = undefined;
      setStatus('error');
      onReadAvailabilityChange?.('basemap', true);
    };
    const timeout = setTimeout(fail, 15_000);

    void import('maplibre-gl').then(({ Map, Marker, NavigationControl, MercatorCoordinate, setWorkerUrl }) => {
      if (stopped || !container.current) return;
      setWorkerUrl(workerUrl);
      map = new Map({
        container: container.current,
        center: [-60.7, -31.633],
        zoom: 12.5,
        attributionControl: { compact: false },
        cooperativeGestures: true,
        locale: {
          'NavigationControl.ZoomIn': 'Acercar',
          'NavigationControl.ZoomOut': 'Alejar',
          'NavigationControl.ResetBearing': 'Orientar al norte',
          'AttributionControl.ToggleAttribution': 'Mostrar atribución',
          'CooperativeGesturesHandler.WindowsHelpText': 'Usá Ctrl + rueda para acercar o alejar el mapa',
          'CooperativeGesturesHandler.MacHelpText': 'Usá ⌘ + rueda para acercar o alejar el mapa',
          'CooperativeGesturesHandler.MobileHelpText': 'Usá dos dedos para mover el mapa',
        },
      });
      mapRef.current = map;
      coordinateRef.current = MercatorCoordinate;
      focusedLocality.current = '';
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => {
          if (navigation.current) { navigation.current = null; readController.current?.abort(); }
          map?.resize();
        });
        resizeObserver.observe(container.current);
      }
      map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
      map.getCanvas().setAttribute('aria-label', isPicker
        ? 'Mapa para elegir el punto del aviso. Tocá para marcar o usá las flechas y Enter para elegir el centro.'
        : 'Mapa de avisos aproximados en Santa Fe, Santo Tomé y localidades cercanas. Usá las flechas para desplazarte y las teclas + y − para cambiar el zoom y Enter para consultar la zona del centro.');
      createMarkerRef.current = () => new Marker({ color: '#78bad1' });
      if (isPicker) {
        map.on('click', (event) => {
          onLocationSelectRef.current?.({ longitude: event.lngLat.lng, latitude: event.lngLat.lat });
        });
        if (selectedLocationRef.current) {
          markerRef.current = createMarkerRef.current().setLngLat([
            selectedLocationRef.current.longitude,
            selectedLocationRef.current.latitude,
          ]).addTo(map);
        }
        const canvas = map.getCanvas();
        const keyboard = (event: KeyboardEvent) => {
          if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); selectMapCenter(); }
        };
        canvas.addEventListener('keydown', keyboard);
        removeKeyboard = () => canvas.removeEventListener('keydown', keyboard);
      } else {
        map.on('movestart', (event) => {
          moving.current = true;
          hideContextMarkers();
          if (!(event as { localityNavigation?: number } | undefined)?.localityNavigation) { navigation.current = null; readController.current?.abort(); }
        });
        map.on('moveend', (event) => {
          const id = (event as { localityNavigation?: number } | undefined)?.localityNavigation;
          if (id && navigation.current && id !== navigation.current.id) return;
          moving.current = false;
          if (map && navigation.current && id === navigation.current.id
            && sameViewport(navigation.current.viewport, visibleViewport(map))) {
            applyPrepared.current?.();
            return;
          }
          navigation.current = null;
          setViewportRevision((current) => current + 1);
        });
        map.on('mousemove', (event) => {
          map!.getCanvas().style.cursor = map!.queryRenderedFeatures(event.point, { layers: ['kpaso-zones-hit'] }).length ? 'pointer' : '';
        });
        map.on('mouseout', () => { map!.getCanvas().style.cursor = ''; });
        map.on('click', (event) => selectZone.current(event.point));
        const canvas = map.getCanvas();
        const keyboard = (event: KeyboardEvent) => {
          if (event.key === 'Enter') { event.preventDefault(); selectZone.current(map!.project(map!.getCenter())); }
          if (event.key === 'Escape') closePopup();
        };
        canvas.addEventListener('keydown', keyboard);
        removeKeyboard = () => canvas.removeEventListener('keydown', keyboard);
      }
      map.on('style.load', () => {
        if (stopped) return;
        try {
          if (!isPicker) {
            const beforeId = map!.getStyle().layers.find((layer) => layer.type === 'symbol')?.id;
            map!.addSource(heatmapSourceId, { type: 'geojson', data: emptyHeatmap });
            map!.addLayer({
              id: 'kpaso-heatmap',
              type: 'circle',
              source: heatmapSourceId,
              layout: { 'circle-sort-key': ['get', 'severityRank'] },
              paint: {
                'circle-color': ['get', 'color'],
                'circle-stroke-color': ['get', 'color'],
                'circle-stroke-width': 2,
                'circle-radius': radiusExpression(250),
                'circle-radius-transition': { duration: 0, delay: 0 },
                'circle-opacity': 0.24,
              },
            }, beforeId);
            map!.addLayer({ id: 'kpaso-zones-hit', type: 'circle', source: heatmapSourceId, paint: { 'circle-radius': radiusExpression(250, 8), 'circle-radius-transition': { duration: 0, delay: 0 }, 'circle-opacity': 0 } }, beforeId);
          }
        } catch {
          fail();
          return;
        }
        clearTimeout(timeout);
        setStatus('ready');
        mapRecoveryAttempt.current = 0;
        onReadAvailabilityChange?.('basemap', false);
      });
      map.setStyle('https://tiles.openfreemap.org/styles/liberty');
    }).catch(fail);

    return () => {
      stopped = true;
      clearTimeout(timeout);
      resizeObserver?.disconnect();
      removeKeyboard();
      markerRef.current?.remove();
      markerRef.current = null;
      createMarkerRef.current = null;
      mapRef.current = null;
      map?.remove();
      onReadAvailabilityChange?.('basemap', false);
    };
  }, [attempt, onReadAvailabilityChange]);

  useEffect(() => {
    const map = mapRef.current;
    if (isPicker || status !== 'ready' || localitiesStatus !== 'ready' || !map || focusedLocality.current === filters.localityId) return;
    const candidates = filters.localityId ? localities.filter(({ id }) => id === filters.localityId) : localities;
    const areas = candidates.map(({ bounds, viewBounds }) => filters.localityId ? viewBounds ?? bounds : bounds).filter((bounds) => bounds?.length === 4 && bounds.every(Number.isFinite)
      && bounds[0] < bounds[2] && bounds[1] < bounds[3]);
    if (!areas.length) return;
    const west = Math.min(...areas.map((bounds) => bounds[0]));
    const south = Math.min(...areas.map((bounds) => bounds[1]));
    const east = Math.max(...areas.map((bounds) => bounds[2]));
    const north = Math.max(...areas.map((bounds) => bounds[3]));
    const width = container.current?.clientWidth || 320;
    const height = container.current?.clientHeight || 400;
    const padding = Math.round(Math.min(48, Math.max(24, Math.min(width, height) * 0.08)));
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    focusedLocality.current = filters.localityId;
    const options = {
      duration: reduced ? 0 : 900, essential: false, maxZoom: 15, bearing: 0, pitch: 0,
      padding: { top: padding + 44, right: padding + 24, bottom: Math.min(160, height * 0.3), left: padding },
    };
    const bounds: [[number, number], [number, number]] = [[west, south], [east, north]];
    const camera = map.cameraForBounds?.(bounds, options);
    const id = ++navigationId.current;
    navigation.current = camera?.center && camera.zoom !== undefined && coordinateRef.current
      ? { id, viewport: viewportForCamera({ center: camera.center, zoom: camera.zoom }, width, height, coordinateRef.current) } : null;
    map.fitBounds(bounds, options, { localityNavigation: id });
  }, [filters.localityId, isPicker, localities, localitiesStatus, status]);

  useEffect(() => {
    if (isPicker || status !== 'ready') return;
    const map = mapRef.current;
    if (!map) return;
    const controller = new AbortController();
    readController.current = controller;
    let contextFrame = 0;
    let prepared: { cells: HeatmapCell[]; resolutionMeters: number; data: ReturnType<typeof heatmapPoints> } | undefined;
    let applied = false;
    setHeatmapStatus('loading');
    setHeatmapError(null);
    const failed = (error: unknown) => {
      if (controller.signal.aborted) return;
      setHeatmapError(heatmapMessage(error));
      setHeatmapStatus('error');
      setTransientHeatmapError(false);
      onReadAvailabilityChange?.('heatmap', false);
    };
    const apply = async () => {
      if (!prepared || applied || controller.signal.aborted || moving.current || map.isMoving?.()) return;
      applied = true;
      const { cells, resolutionMeters, data } = prepared;
      const currentSource = map.getSource(heatmapSourceId) as GeoJSONSource | undefined;
      hideContextMarkers();
      await currentSource?.setData(data);
      if (controller.signal.aborted) return;
      const points = projectZoneCenters(map, cells);
      map.setPaintProperty('kpaso-heatmap', 'circle-radius', radiusExpression(resolutionMeters));
      map.setPaintProperty('kpaso-zones-hit', 'circle-radius', radiusExpression(resolutionMeters, 8));
      heatmapCells.current = cells;
      contextFrame = requestAnimationFrame(() => {
        if (controller.signal.aborted || moving.current || !container.current) return;
        const bounds = container.current.getBoundingClientRect();
        const blocked = Array.from(container.current.parentElement!.querySelectorAll<HTMLElement>('[data-map-overlay], .maplibregl-ctrl'))
          .map((element) => element.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0)
          .map((rect) => ({ x: rect.left - bounds.left, y: rect.top - bounds.top, width: rect.width, height: rect.height }));
        setContextMarkers(selectContextMarkers(points.map((point, index) => ({ cell: cells[index]!, ...point })), { width: bounds.width || 320, height: bounds.height || 400, blocked }));
      });
      setPublicResolution(resolutionMeters);
      setPopup((current) => {
        if (!current) return null;
        const updated = cells.find((cell) => cell.zone === current.cell.zone);
        return updated ? { ...current, cell: updated } : null;
      });
      setHeatmapError(null);
      setTransientHeatmapError(false);
      onReadAvailabilityChange?.('heatmap', false);
      setHeatmapZoneCount(cells.length);
      setHeatmapEventCount(cells.reduce((total, { count }) => total + count, 0));
      setHeatmapStatus(cells.length ? 'ready' : 'empty');
    };
    const flush = () => { void apply().catch(failed); };
    applyPrepared.current = flush;
    queueMicrotask(() => {
      if (controller.signal.aborted || ((moving.current || map.isMoving?.()) && !navigation.current)) return;
      const viewport = navigation.current?.viewport ?? visibleViewport(map);
      const unavailable = (error: unknown) => {
        setHeatmapError(heatmapMessage(error));
        setHeatmapStatus('error');
        const sharedFailure = isSharedReadFailure(error);
        setTransientHeatmapError(sharedFailure);
        onReadAvailabilityChange?.('heatmap', sharedFailure);
      };
      void getHeatmap(filters, viewport.bbox, controller.signal, unavailable, viewport.zoom).then(({ cells, resolutionMeters = 250 }) => {
        if (controller.signal.aborted) return;
        prepared = { cells, resolutionMeters, data: heatmapPoints(cells) };
        return apply();
      }).catch(failed);
    });
    return () => {
      cancelAnimationFrame(contextFrame);
      controller.abort();
      if (readController.current === controller) readController.current = null;
      if (applyPrepared.current === flush) applyPrepared.current = null;
      onReadAvailabilityChange?.('heatmap', false);
    };
  }, [filters.category, filters.localityId, filters.hours, heatmapRevision, isPicker, onReadAvailabilityChange, status, viewportRevision]);

  function selectMapCenter() {
    const center = mapRef.current?.getCenter();
    if (center) onLocationSelectRef.current?.({ longitude: center.lng, latitude: center.lat });
  }

  function updateFilter(key: keyof EventFilters, value: string) {
    const nextFilters = { ...filters, [key]: value };
    if (onFiltersChange) onFiltersChange(nextFilters);
    else setInternalFilters(nextFilters);
  }

  const anchor = popup && mapRef.current ? mapRef.current.project(heatmapPoints([popup.cell]).features[0]!.geometry.coordinates as [number, number]) : null;
  const frameWidth = container.current?.clientWidth || 320;
  const frameHeight = container.current?.clientHeight || 400;
  const attributionInset = Math.max(24, (container.current?.querySelector<HTMLElement>('.maplibregl-ctrl-attrib')?.offsetHeight ?? 0) + 8);
  const popupWidth = Math.min(320, frameWidth - 16);
  const popupLeft = (anchor?.x ?? 0) + popupWidth + 24 <= frameWidth ? (anchor?.x ?? 0) + 16 : (anchor?.x ?? 0) - popupWidth - 16;
  const popupTop = Math.max(8, Math.min(frameHeight - 480 - attributionInset, (anchor?.y ?? 0) + 16));
  const popupPosition = { left: Math.max(8, Math.min(frameWidth - popupWidth - 8, popupLeft)), top: popupTop, maxHeight: Math.max(160, frameHeight - popupTop - attributionInset) };

  return (
    <div className={`${styles.wrapper} ${className}`}>
      {!isPicker && <div className={styles.filters} role="group" aria-label="Filtros del mapa">
        <a className={styles.feedJump} href="#event-list-heading">Ver avisos</a>
        <div className={styles.primaryFilters}>
          <div className={styles.localityFilter}>
            <label htmlFor="map-locality-filter">Localidad</label>
            <NativeSelect id="map-locality-filter" value={filters.localityId} disabled={localitiesStatus !== 'ready'} onChange={(event) => updateFilter('localityId', event.target.value)} className="border-[var(--border-control)] bg-[var(--color-surface-inset)] text-[var(--color-ink)] focus-visible:border-primary focus-visible:ring-primary/30">
              <NativeSelectOption value="">{localitiesStatus === 'loading' ? 'Cargando…' : localitiesStatus === 'error' ? 'No disponibles' : 'Todas'}</NativeSelectOption>
              {localities.map((locality) => <NativeSelectOption key={locality.id} value={locality.id}>{locality.name}</NativeSelectOption>)}
            </NativeSelect>
          </div>
          <fieldset className={styles.periodFilter}>
            <legend className={styles.periodLabel}>Período</legend>
            <div className={styles.periodOptions}>
              <label className={`${styles.periodOption} ${filters.hours === '24' ? styles.periodOptionSelected : ''}`}>
                <input type="radio" name="map-period" value="24" aria-label="Últimas 24 h" checked={filters.hours === '24'} onChange={() => updateFilter('hours', '24')} />
                {filters.hours === '24' && <motion.span className={styles.periodIndicator} layoutId="kpaso-period-selection" transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }} aria-hidden="true" />}
                <span className={styles.periodText}>24 h</span>
              </label>
              <label className={`${styles.periodOption} ${filters.hours === '72' ? styles.periodOptionSelected : ''}`}>
                <input type="radio" name="map-period" value="72" aria-label="Últimas 72 h" checked={filters.hours === '72'} onChange={() => updateFilter('hours', '72')} />
                {filters.hours === '72' && <motion.span className={styles.periodIndicator} layoutId="kpaso-period-selection" transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }} aria-hidden="true" />}
                <span className={styles.periodText}>72 h</span>
              </label>
            </div>
          </fieldset>
        </div>
        <div className={styles.mobileCategory}>
          <label htmlFor="map-mobile-category">Tipo de aviso</label>
          <NativeSelect id="map-mobile-category" value={filters.category} onChange={(event) => updateFilter('category', event.target.value)}>
            {mapCategories.map(({ value, label }) => <NativeSelectOption key={value || 'all'} value={value}>{label}</NativeSelectOption>)}
          </NativeSelect>
        </div>
        <div className={styles.categoryFilter}>
          <span id="map-topic-label" className={styles.categoryLabel}>Tipo de aviso</span>
          <div className={styles.categoryOptions} role="radiogroup" aria-labelledby="map-topic-label">
            {mapCategories.map(({ value, label, accessibleLabel, icon }) => <motion.label
              key={value || 'all'}
              className={`${styles.categoryButton} ${filters.category === value ? styles.categoryButtonSelected : ''}`}
              whileTap={{ scale: 0.97 }}
            >
              <input type="radio" name="map-category" value={value} aria-label={value ? `Filtrar por ${accessibleLabel}` : 'Mostrar todas las categorías'} checked={filters.category === value} onChange={() => updateFilter('category', value)} />
              <Icon name={icon} className={styles.categoryIcon ?? ''} />
              <span className={styles.categoryText}>{label}</span>
              {filters.category === value && <motion.span className={styles.categoryIndicator} data-slot="category-selection" layoutId="kpaso-topic-selection" transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }} aria-hidden="true" />}
            </motion.label>)}
          </div>
        </div>
        {localitiesStatus === 'error' && !(onReadAvailabilityChange && transientLocalitiesError) && <p className={styles.localityUnavailable} role="status"><Icon name="alert" />Localidades no disponibles.</p>}
      </div>}
      <div className={`${styles.frame} ${isPicker ? styles.picker : ''}`}>
        {!isPicker && <motion.div data-map-overlay className={styles.caption} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}><Icon name="map" />{`Ubicación aproximada · ${new Intl.NumberFormat('es-AR').format(publicResolution < 1000 ? publicResolution : publicResolution / 1000)}\u00a0${publicResolution < 1000 ? 'm' : 'km'}`}</motion.div>}
        <div ref={container} className={styles.canvas} aria-disabled={disabled || undefined} inert={disabled} hidden={status === 'error'} />
        {!isPicker && contextMarkers.map(({ cell, x, y }) => <Button key={cell.zone} data-context-marker variant="outline" size="icon" className={styles.contextMarker}
          style={{ left: x, top: y, color: severityColors[normalizeSeverity(cell.severity)] }} data-severity={normalizeSeverity(cell.severity)} aria-label={`${zoneSeverityLabel(cell)}. ${zoneContext(cell).label} · ${new Intl.NumberFormat('es-AR').format(cell.count)} ${cell.count === 1 ? 'aviso' : 'avisos'} en esta zona · ${severityLabels[normalizeSeverity(cell.severity)]}`}
          onClick={() => setPopup({ cell })}><Icon name={zoneContext(cell).icon} /><span className={styles.contextLabel} aria-hidden="true">{zoneSeverityLabel(cell)}</span></Button>)}
        {isPicker && onRequestLocation && <Button variant="outline" size="icon" className={styles.geolocate} onClick={onRequestLocation} disabled={disabled || locating}
          aria-label={locating ? 'Buscando ubicación' : 'Usar mi ubicación actual'} title="Usar mi ubicación actual" aria-busy={locating}>
          <Icon name={locating ? 'loading' : 'locate'} />
        </Button>}
        {popup && !isPicker && <ZonePopup key={popup.cell.zone} cell={popup.cell} filters={filters} revision={heatmapRevision} position={popupPosition}
          onClose={closePopup} onExplore={(zone) => onExploreZone?.(zone)} />}
        {!isPicker && status === 'ready' && <div data-map-overlay className={styles.heatmapInfo}>
          {heatmapZoneCount > 0 && <div role="group" aria-label="Escala del área visible">
            <details open={legendExpanded} onToggle={(event) => setLegendExpanded(event.currentTarget.open)}><summary className={styles.riskSummary}>Gravedad estimada<Icon name="help" /></summary>
            <ul className={styles.riskScale}>{severityLevels.map((level) => <li key={level}><span style={{ background: severityColors[level] }} aria-hidden="true" />{level === 'high' ? 'Alta' : level === 'critical' ? 'Crítica' : severityLabels[level]}</li>)}</ul></details>
          </div>}
          <p className={styles.heatmapStatus} aria-live="polite" role="status">
            {heatmapStatus === 'loading' && 'Actualizando avisos…'}
            {heatmapStatus === 'empty' && 'Sin avisos para estos filtros.'}
            {heatmapStatus === 'ready' && `${new Intl.NumberFormat('es-AR').format(heatmapEventCount)} ${heatmapEventCount === 1 ? 'aviso' : 'avisos'} en ${new Intl.NumberFormat('es-AR').format(heatmapZoneCount)} ${heatmapZoneCount === 1 ? 'zona visible' : 'zonas visibles'}`}
            {heatmapStatus === 'error' && heatmapZoneCount > 0 && !(onReadAvailabilityChange && transientHeatmapError) && 'Mostrando la última actualización.'}
          </p>
          {heatmapStatus === 'error' && heatmapError && !(onReadAvailabilityChange && transientHeatmapError) && <div className={styles.heatmapError}>
            <p role="alert"><Icon name="alert" />{heatmapError.message}</p>
          </div>}
        </div>}
        {status === 'loading' && <p className={styles.loading} role="status">Cargando el mapa…</p>}
        {status === 'error' && <div className={styles.error} role="alert"><Icon name="alert" /><h2>No pudimos cargar el mapa</h2><p>{isPicker ? 'Podés usar tu ubicación actual. El mapa se recuperará automáticamente.' : 'El mapa se recuperará automáticamente. Podés consultar los avisos mientras tanto.'}</p></div>}
      </div>
    </div>
  );
}
