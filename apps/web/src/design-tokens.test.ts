import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const stylesheet = readFileSync(new URL('./index.css', import.meta.url), 'utf8');
const tokens = Object.fromEntries(
  [...stylesheet.matchAll(/^\s*(--[\w-]+):\s*(#[\da-fA-F]{6})\s*;/gm)].map(([, name, value]) => [name, value]),
);

function relativeLuminance(hex: string): number {
  const channels = hex.match(/[\da-f]{2}/gi)!.map((channel) => Number.parseInt(channel, 16) / 255);
  const linear = channels.map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
}

function contrastRatio(foreground: string, background: string): number {
  const values = [relativeLuminance(foreground), relativeLuminance(background)].sort((first, second) => second - first);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}

it('uses the Confluencia application palette', () => {
  expect(tokens).toMatchObject({
    '--color-canvas': '#F5F7FC',
    '--color-surface': '#FFFFFF',
    '--color-surface-inset': '#EDF1FA',
    '--color-ink': '#15313D',
    '--color-muted': '#435266',
    '--color-river': '#176E87',
    '--color-primary': '#315BFF',
    '--color-primary-foreground': '#FFFFFF',
    '--color-primary-hover': '#2449D8',
    '--color-primary-soft': '#EAF0FF',
    '--color-warning': '#95520C',
    '--color-danger': '#B42335',
    '--color-success': '#176B45',
    '--border-subtle': '#C8D2E3',
    '--border-control': '#748197',
  });
});

it('keeps text, interactive boundaries, and focus above their minimum contrast', () => {
  for (const surface of [tokens['--color-canvas']!, tokens['--color-surface']!, tokens['--color-surface-inset']!]) {
    expect(contrastRatio(tokens['--color-ink']!, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tokens['--color-muted']!, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tokens['--color-river']!, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tokens['--border-control']!, surface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(tokens['--color-primary']!, surface)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(tokens['--color-warning']!, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tokens['--color-risk-high']!, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tokens['--color-danger']!, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tokens['--color-success']!, surface)).toBeGreaterThanOrEqual(4.5);
  }
  expect(contrastRatio(tokens['--color-muted']!, tokens['--color-canvas']!)).toBeGreaterThanOrEqual(7);
  expect(contrastRatio(tokens['--color-muted']!, tokens['--color-surface']!)).toBeGreaterThanOrEqual(7);
  expect(contrastRatio(tokens['--color-primary-foreground']!, tokens['--color-primary']!)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens['--color-primary-foreground']!, tokens['--color-primary-hover']!)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(tokens['--color-primary']!, tokens['--color-primary-soft']!)).toBeGreaterThanOrEqual(4.5);
});
