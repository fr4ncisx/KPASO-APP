import { PublicationSessionProvider } from './features/events/publication-session.tsx';
import { lazy, StrictMode, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { App } from './App.tsx';
import { ErrorPage, type ErrorStatus } from './features/errors/ErrorPage.tsx';
import { ErrorBoundary } from './features/errors/ErrorBoundary.tsx';
import { InformationPage, type InformationTopic } from './features/information/InformationPage.tsx';
import { getModerationOrigin, isModerationHost } from './features/moderation/moderation-origin.ts';
import { Icon } from './components/ui/icon.tsx';
import './index.css';

const ModerationPage = lazy(async () => {
  const module = await import('./features/moderation/ModerationPage.tsx');
  return { default: module.ModerationPage };
});
const moderationOrigin = getModerationOrigin(window.location.origin, import.meta.env.VITE_MODERATION_ORIGIN);
const moderationHost = isModerationHost(window.location.origin, moderationOrigin);
const moderatorPage = <Suspense fallback={<main className="grid min-h-svh place-items-center bg-background p-6 text-sm text-muted-foreground"><p className="flex items-center gap-3 border-t-2 border-primary bg-card px-5 py-4"><Icon name="map" />Preparando la revisión privada…</p></main>}><ModerationPage /></Suspense>;

function initialPathname() {
  const url = new URL(window.location.href);
  if (url.pathname !== '/') return url.pathname;
  const legacyView = url.searchParams.get('view');
  const nextPath = legacyView === 'list' ? '/events' : legacyView === 'publish' ? '/publish' : legacyView === 'map' ? '/map' : null;
  if (!nextPath) return url.pathname;
  url.pathname = nextPath;
  url.searchParams.delete('view');
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  return url.pathname;
}

function ApplicationRouter() {
  const [pathname, setPathname] = useState(initialPathname);

  useEffect(() => {
    function navigate(event: MouseEvent) {
      if (moderationHost || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
      const url = new URL(link.href);
      if (url.origin !== window.location.origin || url.hash || url.search || !/^\/(privacy|terms|help|map|events|publish)?$/.test(url.pathname)) return;
      if (url.pathname === window.location.pathname) return;
      event.preventDefault();
      window.history.pushState(null, '', url.pathname);
      setPathname(url.pathname);
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
    function restorePage() {
      setPathname(window.location.pathname);
    }
    document.addEventListener('click', navigate);
    window.addEventListener('popstate', restorePage);
    return () => {
      document.removeEventListener('click', navigate);
      window.removeEventListener('popstate', restorePage);
    };
  }, []);

  const errorMatch = /^\/errors\/(400|401|404|500|503)\/?$/.exec(pathname);
  const informationMatch = /^\/(privacy|terms|help)\/?$/.exec(pathname);
  const publicAppPath = pathname === '/' || pathname === '/map' || pathname === '/events' || pathname === '/publish';
  const page = moderationHost
    ? pathname === '/' ? moderatorPage : <ErrorPage status={404} />
    : informationMatch ? <InformationPage topic={informationMatch[1] as InformationTopic} />
      : errorMatch ? <ErrorPage status={Number(errorMatch[1]) as ErrorStatus} />
        : publicAppPath ? <App /> : <ErrorPage status={404} />;
  const pageKey = publicAppPath && !moderationHost ? 'public-app' : pathname;

  return <AnimatePresence initial={false} mode="wait">
    <motion.div key={pageKey} data-slot="page-transition" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }} onAnimationComplete={() => {
      if (window.location.pathname !== pathname) return;
      document.querySelector<HTMLElement>('main h1[tabindex], main[tabindex]')?.focus({ preventScroll: true });
    }}>
      <ErrorBoundary>{page}</ErrorBoundary>
    </motion.div>
  </AnimatePresence>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user" transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}>
      <PublicationSessionProvider><ApplicationRouter /></PublicationSessionProvider>
    </MotionConfig>
  </StrictMode>,
);
