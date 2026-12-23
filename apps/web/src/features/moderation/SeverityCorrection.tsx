import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import { severityLevels, severityLabels, type Severity, type SeveritySource } from '../events/severity.ts';
import { ModerationApiError, postSeverityCorrection } from './moderation-api.ts';
import styles from './ModerationPage.module.css';

export function SeverityCorrection({ eventId, title, severity, onChange, onExpired }: {
  eventId: string; title: string; severity?: Severity | undefined;
  onChange: (result: { severity: Severity; severitySource: SeveritySource }) => void;
  onExpired: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<Severity>(severity ?? 'unknown');
  const [reason, setReason] = useState<'' | 'classification_error' | 'new_context'>('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const inFlight = useRef(false);
  const titleId = `severity-title-${eventId}`;
  useLayoutEffect(() => {
    if (open && dialog.current && !dialog.current.open) { dialog.current.showModal(); select.current?.focus(); }
  }, [open]);
  function close() { dialog.current?.close(); setOpen(false); trigger.current?.focus(); }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason || inFlight.current) return;
    inFlight.current = true; setPending(true); setError('');
    try {
      const result = await postSeverityCorrection(eventId, level, reason);
      onChange(result); close();
    } catch (failure) {
      if (failure instanceof ModerationApiError && failure.status === 401) { close(); onExpired(); }
      else setError('No pudimos confirmar la corrección. Conservamos el nivel y el motivo; podés intentarlo otra vez.');
    } finally { inFlight.current = false; setPending(false); }
  }
  return <>
    <Button ref={trigger} variant="secondary" onClick={() => { setLevel(severity ?? 'unknown'); setReason(''); setError(''); setOpen(true); }}><Icon name="alertCircle" />Corregir gravedad</Button>
    {open && <dialog ref={dialog} className={styles.decisionDialog} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!inFlight.current) close(); }}>
      <form className={styles.severityForm} onSubmit={(event) => { void submit(event); }}>
        <h2 id={titleId}>Corregir gravedad</h2><p>{title}</p>
        <label htmlFor={`severity-level-${eventId}`}>Gravedad estimada</label>
        <select ref={select} id={`severity-level-${eventId}`} value={level} disabled={pending} onChange={(event) => setLevel(event.target.value as Severity)}>{severityLevels.map((value) => <option key={value} value={value}>{severityLabels[value]}</option>)}</select>
        <label htmlFor={`severity-reason-${eventId}`}>Motivo de la corrección</label>
        <select id={`severity-reason-${eventId}`} value={reason} disabled={pending} required onChange={(event) => setReason(event.target.value as typeof reason)}>
          <option value="">Elegí un motivo</option><option value="classification_error">Clasificación incorrecta</option><option value="new_context">Contexto nuevo</option>
        </select>
        <p className={styles.severityExplanation}>El cambio quedará registrado como ajuste de moderación. No verifica el hecho ni cambia su vigencia.</p>
        {error && <p role="alert" className={styles.severityError}>{error}</p>}
        <div className={styles.severityActions}><Button type="submit" disabled={!reason || pending}>{pending ? 'Guardando…' : 'Confirmar corrección'}</Button><Button type="button" variant="secondary" disabled={pending} onClick={close}>Cancelar</Button></div>
      </form>
    </dialog>}
  </>;
}
