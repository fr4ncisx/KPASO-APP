import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, SyntheticEvent } from 'react';
import { EVENT_REPORT_REASON_OPTIONS, EventsApiError, postEventReport } from './events-api.ts';
import type { EventReportReason } from './events-api.ts';
import styles from './EventReport.module.css';
import { Icon } from '../../components/ui/icon.tsx';

const confirmedMessage = 'Recibimos tu reporte para revisión. Es privado y no oculta el aviso automáticamente.';

function reportErrorMessage(error: unknown) {
  if (typeof error === 'string') return error;
  if (!(error instanceof EventsApiError)) return 'No pudimos confirmar el reporte. Podés repetirlo de forma segura.';
  if (error.status === 400) return 'No pudimos aceptar ese motivo. Elegí una opción y volvé a intentar.';
  if (error.status === 404) return 'Este aviso ya no está disponible. Actualizá la lista para ver los avisos vigentes.';
  if (error.status === 429) return 'Hay muchas solicitudes de reportes. Podés reintentar después de la pausa.';
  if (error.status === 503) return 'El servicio no está disponible por ahora. Podés volver a intentarlo.';
  return 'No pudimos enviar el reporte. Podés intentarlo otra vez.';
}

export function EventReport({ eventId, eventTitle, onRefresh }: {
  eventId: string;
  eventTitle: string;
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<EventReportReason | ''>('');
  const [pending, setPending] = useState(false);
  const [reported, setReported] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [clock, setClock] = useState(0);
  const [announcement, setAnnouncement] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const firstReasonRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const gone = error instanceof EventsApiError && error.status === 404;
  const retrySeconds = retryAt === null ? 0 : Math.max(0, Math.ceil((retryAt - (clock || Date.now())) / 1000));
  const submitBlocked = !reason || pending || reported || gone || retrySeconds > 0;
  const titleId = `event-report-title-${eventId}`;
  const privacyId = `event-report-privacy-${eventId}`;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) {
      dialog.showModal();
      firstReasonRef.current?.focus();
    }
  }, [open]);

  useLayoutEffect(() => {
    if (open && reported) closeButtonRef.current?.focus();
  }, [open, reported]);

  useEffect(() => {
    if (retryAt === null) return;
    let timer = 0;
    const update = () => {
      const now = Date.now();
      setClock(now);
      if (now >= retryAt) {
        setRetryAt(null);
        setAnnouncement('Ya podés volver a intentar el reporte.');
      } else {
        timer = window.setTimeout(update, Math.min(1000, retryAt - now));
      }
    };
    update();
    return () => window.clearTimeout(timer);
  }, [retryAt]);

  function closeDialog() {
    if (dialogRef.current?.open) dialogRef.current.close();
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (pending) return;
    closeDialog();
  }

  async function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || submitBlocked) return;
    if (!reason) {
      setError('Elegí un motivo para continuar.');
      firstReasonRef.current?.focus();
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError(null);
    setAnnouncement('');
    try {
      await postEventReport(eventId, reason);
      setReported(true);
      setAnnouncement(confirmedMessage);
    } catch (failure) {
      setError(failure);
      if (failure instanceof EventsApiError && (failure.status === 429 || (failure.status === 503 && failure.retryAfter !== null))) {
        setRetryAt(Date.now() + (failure.retryAfter ?? 60) * 1000);
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  function refreshEvents() {
    closeDialog();
    onRefresh();
  }

  const errorMessage = error === null ? '' : reportErrorMessage(error);
  const needsRetry = error !== null && !gone;

  return (
    <>
      <button
        ref={triggerRef}
        className={styles.trigger}
        type="button"
        aria-label={reported ? 'Reporte recibido' : 'Reportar aviso'}
        aria-disabled={reported}
        onClick={() => { if (!reported) setOpen(true); }}
      >
        <span className={styles.triggerIcon} data-slot="report-icon"><Icon name={reported ? 'check' : 'flag'} /></span>
        <span className={styles.triggerLabel} aria-hidden="true">{reported ? 'Reporte recibido' : 'Reportar aviso'}</span>
      </button>
      <p className={styles.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
      {open && (
        <dialog
          ref={dialogRef}
          className={styles.dialog}
          aria-labelledby={titleId}
          aria-describedby={reported ? undefined : privacyId}
          onCancel={handleCancel}
        >
          <form className={styles.form} onSubmit={(event) => { void submitReport(event); }} noValidate>
            <header className={styles.header}>
              <h2 id={titleId}>Reportar aviso</h2>
              <p>Revisión privada</p>
            </header>
            <p className={styles.eventTitle}><span>Sobre este aviso</span><strong>{eventTitle}</strong></p>
            {reported ? (
              <>
                <p className={styles.success} aria-hidden="true">{confirmedMessage}</p>
                <div className={styles.actions}>
                  <button ref={closeButtonRef} className={styles.secondary} type="button" onClick={closeDialog}>Cerrar</button>
                </div>
              </>
            ) : (
              <>
                <fieldset className={styles.reasons} disabled={pending}>
                  <legend>Elegí el motivo</legend>
                  {EVENT_REPORT_REASON_OPTIONS.map(({ value, label }, index) => (
                    <label key={value} className={styles.reason}>
                      <input
                        ref={index === 0 ? firstReasonRef : undefined}
                        type="radio"
                        name="reason"
                        value={value}
                        checked={reason === value}
                        onChange={() => setReason(value)}
                        autoFocus={index === 0}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </fieldset>
                <p id={privacyId} className={styles.privacy}>Tu reporte es privado y no oculta el aviso automáticamente.</p>
                {error !== null && (
                  <div className={styles.error}>
                    <p role="alert"><Icon name="alert" />{errorMessage}</p>
                    {gone && <button className={styles.secondary} type="button" onClick={refreshEvents}>Actualizar avisos</button>}
                    {needsRetry && retrySeconds > 0 && <p className={styles.retry} aria-live="off">Podés volver a intentarlo en {retrySeconds} s.</p>}
                  </div>
                )}
                <div className={styles.actions}>
                  <button className={styles.secondary} type="button" disabled={pending} onClick={closeDialog}><Icon name="close" />Cancelar</button>
                  <button className={styles.primary} type="submit" aria-disabled={submitBlocked} data-pending={pending}>
                    <Icon name="send" />{pending ? 'Enviando reporte…' : 'Enviar reporte'}
                  </button>
                </div>
              </>
            )}
          </form>
        </dialog>
      )}
    </>
  );
}
