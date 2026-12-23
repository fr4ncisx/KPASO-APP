import { createContext, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { EventCategory, ImpactScope } from './events-api.ts';
import type { Severity, SeveritySource } from './severity.ts';

export type PublicationEvent = {
  id: string; createdAt: string; category: string; impactScope?: ImpactScope;
  severity?: Severity; severitySource?: SeveritySource;
  locality: { name: string; accuracy: 'approximate' }; neighborhood: { name: string } | null;
};
const initialSession = {
  title: '', category: '' as EventCategory | '', impactScope: '' as ImpactScope | '',
  location: null as { longitude: number; latitude: number } | null,
  isSubmitting: false, publicationOutcomeUnknown: false, result: null as PublicationEvent | null, error: '',
};
type PublicationSession = typeof initialSession;
const PublicationContext = createContext<{ state: PublicationSession; setState: Dispatch<SetStateAction<PublicationSession>> } | null>(null);

export function PublicationSessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(initialSession);
  return <PublicationContext.Provider value={{ state, setState }}>{children}</PublicationContext.Provider>;
}

export function usePublicationField<K extends keyof PublicationSession>(key: K): [PublicationSession[K], Dispatch<SetStateAction<PublicationSession[K]>>] {
  const session = useContext(PublicationContext);
  const [local, setLocal] = useState(initialSession[key]);
  const setValue: Dispatch<SetStateAction<PublicationSession[K]>> = (action) => {
    if (!session) { setLocal(action); return; }
    session.setState((current) => ({ ...current, [key]: typeof action === 'function' ? action(current[key]) : action }));
  };
  return session ? [session.state[key], setValue] : [local, setLocal];
}
