import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { fetchJson } from '../../lib/fetch-json.ts';
import { ModerationStatusPanel } from './ModerationStatusPanel.tsx';
import styles from './EmailVerification.module.css';

export function EmailVerification({ onVerified }: { onVerified: () => void }) {
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { if (!pending && error) input.current?.focus(); }, [pending, error]);

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const { response, body } = await fetchJson('/api/v1/admin/auth/verify', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ code }),
      }, 8000);
      if (response.ok) { onVerified(); return; }
      const errorBody = body as { error?: { code?: string } } | null;
      setError(errorBody?.error?.code === 'INVALID_EMAIL_CODE'
        ? 'El código no es válido o venció. Revisalo o volvé a iniciar sesión para recibir otro.'
        : response.status === 429 ? 'Alcanzaste el límite de intentos. Esperá un momento antes de volver a probar.'
          : 'No pudimos verificar el código. Volvé a iniciar sesión con Google.');
    } catch { setError('No pudimos confirmar el acceso. Volvé a iniciar sesión con Google.'); }
    finally { setPending(false); }
  }

  return <ModerationStatusPanel tone="access" icon="lock" title="Revisá tu correo"
    description="Enviamos un código al correo de tu cuenta de Google. Ingresalo para abrir la revisión privada.">
    <form className={styles.form} aria-label="Verificar el correo" action="/api/v1/admin/auth/verify" method="post" onSubmit={(event) => { void verify(event); }}>
      <label htmlFor="email-code">Código de verificación</label>
      <p id="email-code-help">Son seis dígitos. Vence en cinco minutos y se usa una sola vez.</p>
      <input ref={input} id="email-code" name="code" type="text" inputMode="numeric" autoComplete="one-time-code"
        autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="done" required pattern="[0-9]{6}" maxLength={6}
        aria-describedby={error ? 'email-code-help email-code-error' : 'email-code-help'} aria-invalid={Boolean(error)}
        value={code} disabled={pending} onChange={(event) => { setCode(event.target.value); setError(''); }} />
      {error && <p id="email-code-error" role="alert">{error}</p>}
      <Button className={styles.submit} type="submit" disabled={pending}>{pending ? 'Verificando código…' : 'Verificar código'}</Button>
      <a href="/api/v1/admin/auth/login">Volver a iniciar sesión con Google</a>
    </form>
  </ModerationStatusPanel>;
}
