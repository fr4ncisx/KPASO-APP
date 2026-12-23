import { useEffect, useState } from 'react';
import { Icon } from '../../components/ui/icon.tsx';
import styles from '../../App.module.css';

const messages = [
  'Revisando las normas y estimando la gravedad…',
  'La evaluación sigue en curso. Conservamos tu aviso.',
  'Todavía estamos esperando la respuesta. No hace falta volver a enviarlo.',
];

export function PublicationProgress() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const first = window.setTimeout(() => setStep(1), 3000);
    const second = window.setTimeout(() => setStep(2), 6000);
    return () => { window.clearTimeout(first); window.clearTimeout(second); };
  }, []);
  return <div className={styles.publicationProgress}>
    <span className={styles.reviewStars} aria-hidden="true"><Icon name="sparkles" /></span>
    <progress className={styles.srOnly} aria-label="Evaluación del aviso" />
    <p role="status" aria-atomic="true">{messages[step]}</p>
  </div>;
}
