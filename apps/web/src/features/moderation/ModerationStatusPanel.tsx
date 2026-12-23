import type { ReactNode, Ref } from 'react';
import { Icon, type IconName } from '../../components/ui/icon.tsx';
import { Skeleton } from '../../components/ui/skeleton.tsx';
import styles from './ModerationStatusPanel.module.css';

type ModerationStatusPanelProps = {
  tone: 'access' | 'error' | 'recovery';
  icon: IconName;
  title: string;
  description?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
};

const toneLabels: Record<ModerationStatusPanelProps['tone'], string> = {
  access: 'Acceso privado',
  error: 'Alerta',
  recovery: 'Advertencia · Reintentando',
};

export function ModerationStatusPanel({
  tone,
  icon,
  title,
  description,
  headingRef,
  children,
}: ModerationStatusPanelProps) {
  return <section className={styles.panel} data-slot="moderation-status-panel" data-tone={tone} aria-labelledby="moderation-status-title" role={tone === 'error' ? 'alert' : 'status'}>
    <div className={styles.signalArt} aria-hidden="true">
      <div className={styles.signalRings} />
      <div className={styles.symbol}><Icon name={icon} /></div>
    </div>
    <div className={styles.content}>
      <p className={styles.eyebrow}>{toneLabels[tone]}</p>
      <h1 id="moderation-status-title" ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h1>
      {description && <p className={styles.description}>{description}</p>}
      {children && <div className={styles.actions}>{children}</div>}
    </div>
  </section>;
}

export function ModerationUnavailableState() {
  return <div className={styles.unavailableState} data-slot="moderation-unavailable-state">
    <section className={styles.unavailableIntro} role="status" aria-labelledby="moderation-status-title">
      <div className={styles.unavailableHeading}>
        <span className={styles.unavailableIcon} aria-hidden="true"><Icon name="lock" /></span>
        <h1 id="moderation-status-title">Todavía no podés entrar al panel</h1>
      </div>
      <p className={styles.unavailableDescription}>El acceso para moderar avisos no está habilitado. No es un problema de tu cuenta; no hace falta que vuelvas a intentarlo ahora.</p>
    </section>
    <aside className={styles.unavailableGuide} aria-labelledby="moderation-guide-title">
      <h2 id="moderation-guide-title">Qué falta para habilitarlo</h2>
      <p>Lo completa una persona administradora.</p>
      <ul className={styles.unavailableSteps}>
        <li><span className={styles.unavailableStepNode} aria-hidden="true" /><span>Configurar el inicio de sesión</span></li>
        <li><span className={styles.unavailableStepNode} aria-hidden="true" /><span>Autorizar las cuentas del equipo</span></li>
      </ul>
    </aside>
  </div>;
}

export function ModerationStatusSkeleton() {
  return <section className={styles.panel} data-slot="moderation-access-skeleton" aria-busy="true" aria-label="Verificación de acceso" role="group">
    <div className={styles.signalArt} aria-hidden="true">
      <Skeleton className={styles.iconSkeleton} />
    </div>
    <div className={styles.content} aria-hidden="true">
      <Skeleton className={styles.titleSkeleton} />
      <Skeleton className={styles.descriptionSkeleton} />
    </div>
  </section>;
}
