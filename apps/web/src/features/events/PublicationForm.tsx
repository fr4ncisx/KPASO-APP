import { severityLevels } from './severity.ts';
import { fetchJson } from '../../lib/fetch-json.ts';
import { usePublicationField, type PublicationEvent } from './publication-session.tsx';
import { PublicationProgress } from './PublicationProgress.tsx';
import { SeverityLabel } from './SeverityLabel.tsx';
import { EVENT_CATEGORY_OPTIONS, IMPACT_SCOPE_OPTIONS, type ImpactScope } from './events-api.ts';
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select.tsx';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import styles from '../../App.module.css';
import { ReferenceMap } from '../map/ReferenceMap.tsx';
import { waitForReadRecovery } from './read-recovery.ts';
import { Icon } from '../../components/ui/icon.tsx';
import { Button } from '../../components/ui/button.tsx';
import type { ReadAvailabilityChange } from './read-recovery.ts';

type Location = { longitude: number; latitude: number };
type FieldName = 'title' | 'category' | 'impactScope';
type FieldErrors = Partial<Record<FieldName, string>>;
type PublicationResult = { event: PublicationEvent };
type ApiError = { error?: { code?: string; fields?: Array<{ field: string; code: string }> } };
type TurnstileOptions = {
  sitekey: string;
  theme: 'light';
  callback: (token: string) => void;
  'error-callback': () => boolean;
  'expired-callback': () => void;
};
type TurnstileApi = {
  render: (container: HTMLElement, options: TurnstileOptions) => string;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window { turnstile?: TurnstileApi }
}

const categories = EVENT_CATEGORY_OPTIONS.map(({ value, label }) => [value, label] as const);

const fieldMessages = {
  TOO_SHORT: 'El texto es demasiado corto.',
  TOO_LONG: 'El texto supera el límite permitido.',
  INVALID_CHARACTER: 'Quitá los caracteres de control del texto.',
  INVALID_UNICODE: 'Revisá los caracteres del texto.',
} as const;

function normalizeTitle(value: string) {
  return value.normalize('NFC').trim();
}

function countCharacters(value: string) {
  return Array.from(value).length;
}

function validate(titleValue: string, impactScope: string, category: string): FieldErrors {
  const title = normalizeTitle(titleValue);
  const errors: FieldErrors = {};
  if (!title.isWellFormed()) errors.title = fieldMessages.INVALID_UNICODE;
  else if (countCharacters(title) < 5) errors.title = 'Escribí al menos 5 caracteres.';
  else if (countCharacters(title) > 120) errors.title = 'Usá hasta 120 caracteres.';
  else if (/\p{Cc}/u.test(title)) errors.title = fieldMessages.INVALID_CHARACTER;
  if (!categories.some(([value]) => value === category)) errors.category = 'Elegí el tipo de aviso.';
  if (!IMPACT_SCOPE_OPTIONS.some(({ value }) => value === impactScope)) errors.impactScope = 'Elegí el alcance del aviso.';
  return errors;
}

function isPublicationResult(value: unknown): value is PublicationResult {
  if (!value || typeof value !== 'object' || !('event' in value)) return false;
  const event = value.event;
  return Boolean(event && typeof event === 'object'
    && (!('severity' in event) || severityLevels.includes(event.severity as typeof severityLevels[number]))
    && (!('severitySource' in event) || event.severitySource === null || event.severitySource === 'ai' || event.severitySource === 'moderator')
    && 'id' in event && typeof event.id === 'string'
    && 'createdAt' in event && typeof event.createdAt === 'string'
    && 'category' in event && typeof event.category === 'string'
    && 'locality' in event && event.locality && typeof event.locality === 'object'
    && 'name' in event.locality && typeof event.locality.name === 'string'
    && 'accuracy' in event.locality && event.locality.accuracy === 'approximate'
    && 'neighborhood' in event
    && (event.neighborhood === null || (typeof event.neighborhood === 'object'
      && 'name' in event.neighborhood && typeof event.neighborhood.name === 'string')));
}

function isApiError(value: unknown): value is ApiError {
  return Boolean(value && typeof value === 'object' && 'error' in value
    && value.error && typeof value.error === 'object');
}

export function PublicationForm({
  onBack,
  turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY,
  onReadAvailabilityChange,
}: {
  onBack: () => void;
  turnstileSiteKey?: string;
  onReadAvailabilityChange?: ReadAvailabilityChange;
}) {
  const [title, setTitle] = usePublicationField('title');
  const [category, setCategory] = usePublicationField('category');
  const [impactScope, setImpactScope] = usePublicationField('impactScope');
  const categoryRef = useRef<HTMLSelectElement>(null);
  const impactScopeRef = useRef<HTMLSelectElement>(null);
  const [location, setLocation] = usePublicationField('location');
  const [locating, setLocating] = useState(false);
  const [locationMessage, setLocationMessage] = useState('');
  const [locationError, setLocationError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = usePublicationField('error');
  const [isSubmitting, setIsSubmitting] = usePublicationField('isSubmitting');
  const [publicationOutcomeUnknown, setPublicationOutcomeUnknown] = usePublicationField('publicationOutcomeUnknown');
  const [result, setResult] = usePublicationField('result');
  const [challengeRequired, setChallengeRequired] = useState(false);
  const [challengeToken, setChallengeToken] = useState('');
  const [challengeVersion, setChallengeVersion] = useState(0);
  const [challengeStatus, setChallengeStatus] = useState<'loading' | 'ready' | 'verified' | 'error'>('loading');
  const [challengeExpired, setChallengeExpired] = useState(false);
  const [challengeMessage, setChallengeMessage] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const locationFieldsetRef = useRef<HTMLFieldSetElement>(null);
  const widgetRef = useRef<HTMLDivElement>(null);
  const submissionLocked = isSubmitting || publicationOutcomeUnknown;
  const challengeRecoveryAttempt = useRef(0);

  useEffect(() => {
    if (!challengeRequired || result || !turnstileSiteKey?.trim() || (challengeStatus !== 'error' && !challengeExpired)) return;
    const controller = new AbortController();
    const delay = [5, 10, 20, 30][Math.min(challengeRecoveryAttempt.current++, 3)]!;
    void waitForReadRecovery(delay * 1000, controller.signal).then(() => {
      setChallengeExpired(false);
      setChallengeStatus('loading');
      setChallengeMessage('Recuperando la verificación…');
      setChallengeVersion((version) => version + 1);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [challengeRequired, challengeStatus, challengeExpired, result, turnstileSiteKey]);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: Boolean(result) });
    if (result) window.scrollTo({ top: 0, behavior: 'instant' });
  }, [result]);

  useEffect(() => {
    if (!challengeRequired || result) return;
    const siteKey = turnstileSiteKey?.trim();
    if (!siteKey) {
      setChallengeStatus('error');
      setChallengeMessage('No pudimos abrir la verificación. Intentá más tarde.');
      return;
    }

    let stopped = false;
    let widgetId: string | undefined;
    let script = document.querySelector<HTMLScriptElement>('script[data-kpaso-turnstile]');
    const renderWidget = () => {
      if (stopped || !window.turnstile || !widgetRef.current) return;
      try {
        widgetId = window.turnstile.render(widgetRef.current, {
          sitekey: siteKey,
          theme: 'light',
          callback: (token) => {
            setChallengeToken(token);
            challengeRecoveryAttempt.current = 0;
            setChallengeStatus('verified');
            setChallengeExpired(false);
            setChallengeMessage('Verificación completada. Podés publicar el aviso.');
          },
          'error-callback': () => {
            setChallengeToken('');
            setChallengeStatus('error');
            setChallengeMessage('No pudimos completar la verificación. Se recuperará automáticamente.');
            return true;
          },
          'expired-callback': () => {
            setChallengeToken('');
            setChallengeStatus('ready');
            setChallengeExpired(true);
            setChallengeMessage('La verificación venció. Completala otra vez.');
          },
        });
        setChallengeStatus((status) => status === 'loading' ? 'ready' : status);
      } catch {
        setChallengeStatus('error');
        setChallengeMessage('No pudimos abrir la verificación. Intentá más tarde.');
      }
    };
    const onLoad = () => renderWidget();
    const onError = () => {
      if (stopped) return;
      script?.remove();
      setChallengeStatus('error');
      setChallengeMessage('No pudimos cargar la verificación. Se recuperará automáticamente.');
    };

    if (window.turnstile) {
      renderWidget();
    } else {
      if (!script) {
        script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.dataset.kpasoTurnstile = 'true';
        document.head.append(script);
      }
      script.addEventListener('load', onLoad);
      script.addEventListener('error', onError);
    }

    return () => {
      stopped = true;
      script?.removeEventListener('load', onLoad);
      script?.removeEventListener('error', onError);
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
    };
  }, [challengeRequired, challengeVersion, result, turnstileSiteKey]);

  function selectCurrentLocation() {
    setError('');
    setLocationError('');
    setLocationMessage('');
    if (!navigator.geolocation) {
      setLocationMessage('Este navegador no permite usar la ubicación.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition((position) => {
      setLocation({ longitude: position.coords.longitude, latitude: position.coords.latitude });
      setLocating(false);
    }, () => {
      setLocationMessage('No pudimos usar tu ubicación. Marcá dónde ocurrió en el mapa.');
      setLocating(false);
    }, { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 });
  }

  function selectMapLocation(value: Location) {
    setLocation(value);
    setError('');
    setLocationError('');
    setLocationMessage('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submissionLocked) return;
    setError('');
    setLocationError('');
    setLocationMessage('');
    const errors = validate(title, impactScope, category);
    setFieldErrors(errors);
    if (Object.keys(errors).length) {
      if (errors.title) titleRef.current?.focus();
      else if (errors.category) categoryRef.current?.focus();
      else impactScopeRef.current?.focus();
      return;
    }
    if (!location) {
      setLocationError('Elegí una ubicación antes de publicar.');
      locationFieldsetRef.current?.focus();
      return;
    }
    if (challengeRequired && !challengeToken) {
      setError('Completá la verificación para continuar.');
      return;
    }

    setIsSubmitting(true);
    const payload = {
      title: normalizeTitle(title),
      category,
      impactScope,
      location,
      ...(challengeToken ? { challengeToken } : {}),
    };
    try {
      const { response, body } = await fetchJson('/api/v1/events', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify(payload),
      }, 15000);
      if (response.status === 201) {
        if (isPublicationResult(body)) {
          setResult(body.event);
          setTitle('');
          setCategory('');
          setImpactScope('');
          setLocation(null);
          setChallengeToken('');
        } else {
          setPublicationOutcomeUnknown(true);
          setError('No pudimos confirmar si el aviso se publicó. No lo envíes otra vez todavía.');
        }
        return;
      }
      if (isApiError(body) && body.error?.code === 'MODERATION_UNAVAILABLE') {
        setError('No pudimos revisar el aviso. No se publicó y conservamos el formulario.');
        return;
      }
      if (response.status >= 500 || response.ok) {
        setPublicationOutcomeUnknown(true);
        setError('No pudimos confirmar si el aviso se publicó. No lo envíes otra vez todavía.');
        return;
      }
      if (!isApiError(body)) {
        setError('No se pudo completar la publicación. Conservamos el formulario.');
        return;
      }

      const code = body.error?.code;
      if (code === 'MODERATION_REJECTED') {
        setError('El aviso no se aprobó. Revisá el título y las normas de uso; conservamos el formulario.');
        return;
      }
      if (code === 'CHALLENGE_REQUIRED') {
        setChallengeRequired(true);
        setChallengeToken('');
        setChallengeMessage('Completá esta verificación para proteger los avisos de la comunidad.');
        return;
      }
      if (code === 'CHALLENGE_INVALID') {
        setChallengeToken('');
        setChallengeStatus('ready');
        setChallengeExpired(true);
        setChallengeVersion((version) => version + 1);
        setChallengeMessage('La verificación venció o no fue válida. Completala otra vez.');
        return;
      }
      if (code === 'OUTSIDE_COVERAGE') {
        setLocationError('Ese punto queda fuera del área aproximada de KPASÓ. Elegí otra ubicación.');
        locationFieldsetRef.current?.focus();
        return;
      }
      if (code === 'AMBIGUOUS_COVERAGE') {
        setLocationError('No pudimos reconocer una sola localidad para ese punto. Elegí otra ubicación.');
        locationFieldsetRef.current?.focus();
        return;
      }
      if (code === 'RATE_LIMITED') {
        const seconds = Number(response.headers.get('retry-after'));
        setError(Number.isFinite(seconds) && seconds > 0
          ? `Alcanzaste el límite de publicaciones. Probá de nuevo en ${Math.ceil(seconds)} segundos.`
          : 'Alcanzaste el límite de publicaciones. Esperá un momento antes de intentar otra vez.');
        return;
      }
      if (Array.isArray(body.error?.fields)) {
        const nextErrors: FieldErrors = {};
        for (const field of body.error.fields) {
          const message = fieldMessages[field.code as keyof typeof fieldMessages];
          if (field.field === 'title' && message) {
            nextErrors[field.field] = message;
          }
        }
        if (Object.keys(nextErrors).length) {
          setFieldErrors(nextErrors);
          setError('Revisá los campos indicados.');
          titleRef.current?.focus();
          return;
        }
      }
      setError('No se pudo publicar el aviso. Conservamos el formulario; intentá de nuevo más tarde.');
    } catch {
      setPublicationOutcomeUnknown(true);
      setError('No pudimos confirmar si el aviso se publicó. No lo envíes otra vez todavía.');
    } finally {
      setIsSubmitting(false);
    }
  }

  if (result) {
    return (
      <section className={styles.publication} aria-labelledby="publication-success-title">
        <div className={styles.publicationSuccess} role="status">
          <span className={styles.successMark} aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m5 12 4 4L19 6" /></svg></span>
          <h1 id="publication-success-title" ref={headingRef} tabIndex={-1}>Aviso publicado</h1>
          <SeverityLabel severity={result.severity} source={result.severitySource} />
          <p>Zona aproximada: <strong>{result.neighborhood
            ? `${result.neighborhood.name} · ${result.locality.name}`
            : result.locality.name}</strong></p>
          <p>La ubicación exacta no aparece en el aviso público.</p>
        </div>
        <button type="button" className={styles.secondary} onClick={() => { setResult(null); onBack(); }}>Volver al mapa</button>
        <button type="button" className={styles.discardDraft} onClick={() => setResult(null)}>Publicar otro aviso</button>
      </section>
    );
  }

  const titleCount = countCharacters(normalizeTitle(title));

  return (
    <section className={styles.publication} aria-labelledby="publication-title">
      <header className={styles.publicationHeader}>
        <h1 id="publication-title" ref={headingRef} tabIndex={-1} className={styles.focusHeading}>Publicar un aviso</h1>
        <p>Contá qué pasó y marcá dónde ocurrió.</p>
      </header>
      <form className={styles.publicationForm} onSubmit={handleSubmit} noValidate>
        {error && <p className={styles.formAlert} role="alert"><Icon name="alert" />{error}</p>}
        <div className={styles.formGrid}>
          <div className={styles.formField}>
            <div className={styles.fieldLabel}><label htmlFor="event-title">Título</label><span id="title-count" className={styles.fieldCount}>{titleCount} / 120</span></div>
            <input
              id="event-title"
              ref={titleRef}
              name="title"
              required
              minLength={5}
              placeholder="Ej.: Corte de luz"
              autoComplete="off"
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                setFieldErrors((current) => {
                  const next = { ...current };
                  delete next.title;
                  return next;
                });
              }}
              aria-invalid={Boolean(fieldErrors.title)}
              aria-describedby={fieldErrors.title ? 'title-error title-count' : 'title-count'}
              disabled={submissionLocked}
            />
            {fieldErrors.title && <span id="title-error" className={styles.fieldError}>{fieldErrors.title}</span>}
          </div>
          <div className={styles.formField}>
            <label htmlFor="event-category">Tipo de aviso</label>
            <NativeSelect ref={categoryRef} id="event-category" name="category" required aria-invalid={Boolean(fieldErrors.category)} aria-describedby={fieldErrors.category ? 'category-error' : undefined} value={category} disabled={submissionLocked} onChange={(event) => { setCategory(event.target.value as typeof category); setFieldErrors((current) => { const next = { ...current }; delete next.category; return next; }); }}>
              <NativeSelectOption value="">Elegí el tipo de aviso</NativeSelectOption>
              {categories.map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
            </NativeSelect>
            {fieldErrors.category && <span id="category-error" className={styles.fieldError}>{fieldErrors.category}</span>}
          </div>
          <div className={styles.formField}>
            <label htmlFor="event-impact-scope">Alcance del aviso</label>
            <NativeSelect ref={impactScopeRef} id="event-impact-scope" value={impactScope} disabled={submissionLocked} required
              aria-invalid={Boolean(fieldErrors.impactScope)} aria-describedby={fieldErrors.impactScope ? 'scope-error' : undefined}
              onChange={(event) => { setImpactScope(event.target.value as ImpactScope); setFieldErrors((current) => { const next = { ...current }; delete next.impactScope; return next; }); }}>
              <NativeSelectOption value="">¿Hasta dónde afecta?</NativeSelectOption>
              {IMPACT_SCOPE_OPTIONS.map(({ value, label }) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
            </NativeSelect>
            {fieldErrors.impactScope && <span id="scope-error" className={styles.fieldError}>{fieldErrors.impactScope}</span>}
          </div>
        </div>
        <fieldset
          ref={locationFieldsetRef}
          className={styles.locationFieldset}
          tabIndex={-1}
          aria-invalid={Boolean(locationError)}
          aria-describedby={locationError ? 'location-error' : undefined}
        >
          <legend>Ubicación</legend>
          <p>Marcá dónde ocurrió. Publicamos una zona aproximada.</p>
          <div className={styles.formFieldWide}>
            <ReferenceMap selectedLocation={location} onLocationSelect={selectMapLocation} onRequestLocation={selectCurrentLocation} locating={locating} disabled={submissionLocked} {...(onReadAvailabilityChange ? { onReadAvailabilityChange } : {})} />
          </div>
          <div className={styles.locationFeedback}>
            {locationError ? <span id="location-error" className={styles.fieldError} role="alert">{locationError}</span>
              : locationMessage ? <span className={styles.locationMessage} role="status">{locationMessage}</span>
                : locating ? <span className={styles.locationMessage} role="status">Buscando ubicación…</span>
                  : location && <span className={styles.locationSelected} role="status"><Icon name="check" />Ubicación elegida.</span>}
          </div>
        </fieldset>
        {challengeRequired && (
          <section className={styles.challenge} aria-labelledby="challenge-title">
            <h3 id="challenge-title">Verificación adicional</h3>
            <p>Completala para continuar con la publicación.</p>
            <div ref={widgetRef} className={styles.challengeWidget} />
            <p className={challengeStatus === 'error' ? styles.fieldError : challengeExpired ? styles.challengeExpired : challengeStatus === 'verified' ? styles.challengeVerified : styles.challengeStatus} aria-live="polite">
              {challengeMessage || (challengeStatus === 'loading' ? 'Cargando verificación…' : '')}
            </p>
          </section>
        )}
        {(title || category || impactScope || location) && !submissionLocked && <button className={styles.discardDraft} type="button" onClick={() => { setTitle(''); setCategory(''); setImpactScope(''); setLocation(null); setFieldErrors({}); setError(''); setLocationError(''); titleRef.current?.focus(); }}>Descartar borrador</button>}
        <div className={styles.formActions}>
          <div className={styles.submissionStatus}>{isSubmitting ? <PublicationProgress /> : <p className={styles.submissionNote}>Antes de publicarse, la IA revisa el título y estima la gravedad. No verifica el hecho.</p>}</div>
          <Button type="submit" className={styles.publish} disabled={locating || submissionLocked}>
            <Icon name={isSubmitting ? 'sparkles' : 'send'} className={isSubmitting ? styles.reviewSpinner ?? '' : ''} />{isSubmitting ? 'Revisando el aviso…' : publicationOutcomeUnknown ? 'Publicación sin confirmar' : 'Publicar aviso'}
          </Button>
        </div>
      </form>
    </section>
  );
}
