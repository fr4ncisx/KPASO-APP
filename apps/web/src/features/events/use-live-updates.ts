import { useEffect, useState } from 'react';

type PublicEventName = 'event.created' | 'event.vote_summary_changed' | 'event.moderation_changed';
const rejectedStreamRetryDelayMs = 15_000;

export function useLiveUpdates() {
  const [listRevision, setListRevision] = useState(0);
  const [heatmapRevision, setHeatmapRevision] = useState(0);

  useEffect(() => {
    let offline = false;
    let pollTimer: number | undefined;
    let reconnectTimer: number | undefined;
    let source: EventSource | undefined;
    let refreshTimer: number | undefined;
    let listDirty = false;
    let heatmapDirty = false;

    const refreshList = () => setListRevision((revision) => revision + 1);
    const refreshHeatmap = () => setHeatmapRevision((revision) => revision + 1);
    const refreshBoth = () => {
      if (document.visibilityState !== 'visible') { listDirty = true; heatmapDirty = true; return; }
      listDirty = false;
      heatmapDirty = false;
      refreshList();
      refreshHeatmap();
    };
    const flush = () => {
      refreshTimer = undefined;
      if (document.visibilityState !== 'visible') return;
      if (listDirty) refreshList();
      if (heatmapDirty) refreshHeatmap();
      listDirty = false;
      heatmapDirty = false;
    };
    const schedule = (heatmap: boolean) => {
      listDirty = true;
      heatmapDirty ||= heatmap;
      if (document.visibilityState === 'visible' && refreshTimer === undefined) refreshTimer = window.setTimeout(flush, 2000);
    };
    const eventListeners: Record<PublicEventName, EventListener> = {
      'event.created': () => schedule(true),
      'event.vote_summary_changed': () => schedule(false),
      'event.moderation_changed': () => schedule(true),
    };
    const startFallback = () => {
      if (offline) return;
      offline = true;
      pollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') refreshBoth();
      }, 30_000);
    };
    const removeSource = (stream: EventSource) => {
      stream.onopen = null;
      stream.onerror = null;
      for (const [eventName, listener] of Object.entries(eventListeners)) {
        stream.removeEventListener(eventName, listener);
      }
      stream.close();
    };
    const reconnect = () => {
      offline = false;
      if (pollTimer !== undefined) window.clearInterval(pollTimer);
      pollTimer = undefined;
      refreshBoth();
    };
    const connect = () => {
      if (typeof EventSource !== 'function') {
        startFallback();
        return;
      }
      try {
        const stream = new EventSource('/api/v1/stream');
        source = stream;
        stream.onopen = () => {
          if (source === stream) reconnect();
        };
        stream.onerror = () => {
          if (source !== stream) return;
          startFallback();
          if (stream.readyState !== EventSource.CLOSED || reconnectTimer !== undefined) return;
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = undefined;
            if (source !== stream) return;
            removeSource(stream);
            source = undefined;
            connect();
          }, rejectedStreamRetryDelayMs + Math.floor(Math.random() * 5000));
        };
        for (const [eventName, listener] of Object.entries(eventListeners)) {
          stream.addEventListener(eventName, listener);
        }
      } catch {
        startFallback();
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && (offline || listDirty || heatmapDirty)) {
        if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
        refreshTimer = undefined;
        refreshBoth();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    connect();

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (source) removeSource(source);
      if (pollTimer !== undefined) window.clearInterval(pollTimer);
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
    };
  }, []);

  return { listRevision, heatmapRevision };
}
