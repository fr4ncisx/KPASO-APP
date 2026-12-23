import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventListItem } from '../events/events-api.ts';
import { LatestDeck } from './LatestDeck.tsx';

afterEach(cleanup);

function makeItem(index: number, overrides: Partial<EventListItem> = {}): EventListItem {
  return {
    id: `evt-${index}`,
    title: `Aviso comunitario ${index}`,
    description: '',
    category: 'public_services',
    severity: 'high',
    severitySource: 'ai',
    impactScope: 'block',
    createdAt: new Date(Date.now() - index * 10 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
    locality: { id: 'santa-fe', name: 'Santa Fe', accuracy: 'approximate' },
    neighborhood: { name: `Barrio ${index}` },
    cell: { type: 'Polygon', coordinates: [[[-60.7, -31.63], [-60.697, -31.63], [-60.697, -31.627], [-60.7, -31.627], [-60.7, -31.63]]] },
    voteSummary: { up: 3, down: 0 },
    myVote: null,
    ...overrides,
  };
}

describe('LatestDeck', () => {
  it('renders up to 4 stacked notices with the first active and lets click and keyboard change the active card', () => {
    const items = [makeItem(1), makeItem(2), makeItem(3), makeItem(4), makeItem(5)];
    render(<LatestDeck items={items} status="ready" onOpenMap={vi.fn()} onPublish={vi.fn()} />);

    const cards = screen.getAllByRole('button', { name: /Aviso comunitario/ });
    expect(cards).toHaveLength(4);
    expect(cards[0]!.getAttribute('aria-current')).toBe('true');
    expect(cards[1]!.getAttribute('aria-current')).toBeNull();

    fireEvent.click(cards[2]!);
    expect(cards[2]!.getAttribute('aria-current')).toBe('true');
    expect(cards[0]!.getAttribute('aria-current')).toBeNull();

    fireEvent.keyDown(cards[2]!, { key: 'ArrowDown' });
    expect(cards[3]!.getAttribute('aria-current')).toBe('true');

    fireEvent.keyDown(cards[3]!, { key: 'ArrowUp' });
    expect(cards[2]!.getAttribute('aria-current')).toBe('true');
  });

  it('renders an empty state with a publish CTA when there are no notices', () => {
    const onPublish = vi.fn();
    render(<LatestDeck items={[]} status="empty" onOpenMap={vi.fn()} onPublish={onPublish} />);

    expect(screen.getByText(/Todavía no hay avisos publicados/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Publicar el primer aviso' }));
    expect(onPublish).toHaveBeenCalledOnce();
  });

  it('hides cleanly when loading fails without breaking the page', () => {
    const { container } = render(<LatestDeck items={[]} status="error" onOpenMap={vi.fn()} onPublish={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});
