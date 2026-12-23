import { describe, expect, it } from 'vitest';
import { loadNeighborhoodDataset, validateNeighborhoodDataset } from './import.ts';

function makeInput() {
  const properties = {
    osmType: 'way',
    osmId: '374616267',
    version: 2,
    modifiedAt: '2024-06-13T15:15:47Z',
    name: 'BARRIO YACIRETA',
    place: 'neighbourhood',
    localitySourceCode: '820147',
  };
  const feature = {
    type: 'Feature',
    properties,
    geometry: {
      type: 'Polygon',
      coordinates: [[[-60.1, -31.6], [-60.09, -31.6], [-60.09, -31.59], [-60.1, -31.59], [-60.1, -31.6]]],
    },
  };

  return {
    manifest: {
      datasetId: 'osm-neighborhoods',
      version: '2026-10-20',
      capturedAt: '2026-10-20',
      source: {
        title: 'OpenStreetMap contributors',
        apiUrl: 'https://api.openstreetmap.org/api/0.6/way/',
        license: 'Open Database License 1.0 (ODbL)',
        licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
        attribution: '© OpenStreetMap contributors',
      },
      features: [{ ...properties }],
    },
    collection: { type: 'FeatureCollection', features: [feature] },
  };
}

describe('validateNeighborhoodDataset', () => {
  it('loads the versioned OSM snapshot with source versions and localities', async () => {
    const dataset = await loadNeighborhoodDataset();

    expect(dataset.manifest.version).toBe('2026-10-20');
    expect(dataset.features.map(({ properties }) => [properties.osmId, properties.localitySourceCode])).toEqual([
      ['374616267', '820147'],
      ['457769863', '820147'],
      ['756397002', '820147'],
      ['763259775', '820154'],
    ]);
  });

  it('accepts a named, versioned neighborhood area with ODbL provenance', () => {
    const input = makeInput();

    expect(validateNeighborhoodDataset(input.manifest, input.collection).features).toHaveLength(1);
  });

  it('requires the direct ODbL license URL in the data snapshot', () => {
    const input = makeInput();
    input.manifest.source.licenseUrl = 'https://www.openstreetmap.org/copyright';

    expect(() => validateNeighborhoodDataset(input.manifest, input.collection)).toThrow(/directly to the ODbL/i);
  });

  it('rejects point-only objects and tags that do not describe a neighborhood area', () => {
    const input = makeInput();
    const pointCollection = {
      type: 'FeatureCollection',
      features: [{ ...input.collection.features[0]!, geometry: { type: 'Point', coordinates: [-60.1, -31.6] } }],
    };

    expect(() => validateNeighborhoodDataset(input.manifest, pointCollection)).toThrow(/polygon/i);

    const untagged = makeInput();
    untagged.collection.features[0]!.properties.place = 'city';
    expect(() => validateNeighborhoodDataset(untagged.manifest, untagged.collection)).toThrow(/place/i);
  });

  it('rejects unclosed rings, out-of-scope localities, and inconsistent provenance', () => {
    const unclosed = makeInput();
    unclosed.collection.features[0]!.geometry.coordinates[0]![4] = [-60.11, -31.6];
    expect(() => validateNeighborhoodDataset(unclosed.manifest, unclosed.collection)).toThrow(/unclosed polygon ring/i);

    const outside = makeInput();
    outside.collection.features[0]!.properties.localitySourceCode = '999999';
    expect(() => validateNeighborhoodDataset(outside.manifest, outside.collection)).toThrow(/locality/i);

    const mismatch = makeInput();
    mismatch.collection.features[0]!.properties.name = 'Changed name';
    expect(() => validateNeighborhoodDataset(mismatch.manifest, mismatch.collection)).toThrow(/manifest/i);
  });
});
