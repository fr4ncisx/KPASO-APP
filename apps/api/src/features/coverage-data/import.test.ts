import { describe, expect, it } from 'vitest';
import { loadCoverageDataset, validateCoverageDataset } from './import.ts';

const jurisdictions = [
  ['820140', 'Laguna Paiva'],
  ['820142', 'Recreo'],
  ['820143', 'San José del Rincón'],
  ['820147', 'Santa Fe'],
  ['820154', 'Santo Tomé'],
  ['820158', 'Sauce Viejo'],
  ['820161', 'Esperanza'],
  ['820171', 'San Jerónimo Norte'],
  ['823001', 'Monte Vera'],
] as const;

type TestFeature = {
  type: 'Feature';
  properties: { sourceCode: string; name: string };
  geometry: { type: 'MultiPolygon'; coordinates: number[][][][] };
};

function makeInput(names: string[] = jurisdictions.map(([, name]) => name)) {
  const features = jurisdictions.map(([sourceCode], index) => ({
    type: 'Feature',
    properties: { sourceCode: String(sourceCode), name: names[index] ?? '' },
    geometry: {
      type: 'MultiPolygon',
      coordinates: [[[
        [-60, -31], [-59.99, -31], [-59.99, -30.99], [-60, -30.99], [-60, -31],
      ]]],
    },
  }));

  return {
    manifest: {
      datasetId: 'ign-municipio',
      version: '2026-10-19',
      capturedAt: '2026-10-19',
      source: {
        title: 'Instituto Geográfico Nacional — Municipio',
        layer: 'ign:municipio',
        url: 'https://wms.ign.gob.ar/geoserver/ows',
        metadataUrl: 'https://www.ign.gob.ar/capas-sig/metadata/municipio.pdf',
        license: 'Libre uso de la información, cumpliendo con la cita adecuada del Instituto Geográfico Nacional',
        attribution: 'Fuente: Instituto Geográfico Nacional (IGN), capa Municipio.',
        geometryLastModifiedAt: '2019-11-21',
      },
      features: jurisdictions.map(([sourceCode], index) => ({ sourceCode, name: names[index] })),
    },
    collection: { type: 'FeatureCollection', features: features as TestFeature[] },
  };
}

describe('validateCoverageDataset', () => {
  it('loads the versioned IGN snapshot with the complete approved code and name inventory', async () => {
    const dataset = await loadCoverageDataset();

    expect(dataset.manifest.features).toEqual(jurisdictions.map(([sourceCode, name]) => ({ sourceCode, name })));
    expect(dataset.features).toHaveLength(9);
  });

  it('accepts the complete nine-jurisdiction source inventory', () => {
    const input = makeInput();

    expect(validateCoverageDataset(input.manifest, input.collection).features).toHaveLength(9);
  });

  it('rejects duplicate source codes', () => {
    const input = makeInput();
    input.collection.features[1]!.properties.sourceCode = '820140';

    expect(() => validateCoverageDataset(input.manifest, input.collection)).toThrow(/duplicate source code/i);
  });

  it('allows equal names when source codes identify different jurisdictions', () => {
    const names = jurisdictions.map(([, name]) => name);
    names[1] = names[0]!;
    const input = makeInput(names);

    expect(validateCoverageDataset(input.manifest, input.collection).features[1]?.properties.name)
      .toBe(validateCoverageDataset(input.manifest, input.collection).features[0]?.properties.name);
  });

  it('rejects a code that is outside the approved territorial scope', () => {
    const input = makeInput();
    input.collection.features[0]!.properties.sourceCode = '999999';

    expect(() => validateCoverageDataset(input.manifest, input.collection)).toThrow(/territorial scope/i);
  });

  it('rejects unclosed polygon rings and coordinates outside WGS 84 ranges', () => {
    const unclosed = makeInput();
    unclosed.collection.features[0]!.geometry.coordinates[0]![0]![4] = [-60.01, -31];
    expect(() => validateCoverageDataset(unclosed.manifest, unclosed.collection)).toThrow(/closed ring/i);

    const outOfRange = makeInput();
    outOfRange.collection.features[0]!.geometry.coordinates[0]![0]![0] = [181, -31];
    expect(() => validateCoverageDataset(outOfRange.manifest, outOfRange.collection)).toThrow(/coordinate range/i);
  });
});
