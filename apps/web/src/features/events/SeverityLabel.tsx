import { Icon } from '../../components/ui/icon.tsx';
import { normalizeSeverity, severityLabels, severitySourceLabel, type Severity, type SeveritySource } from './severity.ts';
import styles from './SeverityLabel.module.css';

export function SeverityLabel({ severity, source }: { severity?: Severity | undefined; source?: SeveritySource | undefined }) {
  const level = normalizeSeverity(severity);
  return <span className={styles.label} data-severity={level}>
    <Icon name={level === 'critical' || level === 'high' ? 'alert' : level === 'caution' ? 'alertCircle' : level === 'unknown' ? 'help' : 'info'} />
    <span>{severityLabels[level]}</span>{source && <span className={styles.source}>· {severitySourceLabel(source)}</span>}
  </span>;
}
