import type { TileSource } from '@military/api';
import type { FeatureCollection } from 'geojson';
import type { StyleSpecification } from 'maplibre-gl';
import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';

export const SHAPES = 'shapes';
/** Planned and completed moves in a course of action. */
export const ROUTES = 'routes';
const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] };

/** Builds the map from bundled data. Nothing is requested from outside unless a tile server is configured. */
export async function buildStyle(tiles: TileSource | null): Promise<StyleSpecification> {
  const world = (await import('world-atlas/countries-50m.json')).default as unknown as Topology<{ countries: GeometryCollection }>;
  const { countries } = world.objects;
  const outline = ['any', ['==', ['geometry-type'], 'LineString'], ['==', ['geometry-type'], 'Polygon']] as const;
  const width = ['case', ['get', 'selected'], 5, 2.5] as const;
  return {
    version: 8,
    sources: {
      land: { type: 'geojson', data: feature(world, countries), attribution: 'Natural Earth' },
      borders: { type: 'geojson', data: mesh(world, countries, (a, b) => a !== b) },
      ...(tiles && {
        tiles: { type: 'raster', tiles: [tiles.url], tileSize: 256, maxzoom: tiles.maxZoom, attribution: tiles.attribution },
      }),
      [SHAPES]: { type: 'geojson', data: EMPTY },
      draft: { type: 'geojson', data: EMPTY },
      [ROUTES]: { type: 'geojson', data: EMPTY },
    },
    layers: [
      { id: 'sea', type: 'background', paint: { 'background-color': '#c9d8de' } },
      { id: 'land', type: 'fill', source: 'land', paint: { 'fill-color': '#f1efe6', 'fill-outline-color': '#9aa79c' } },
      { id: 'borders', type: 'line', source: 'borders', paint: { 'line-color': '#9a968a', 'line-width': 0.8 } },
      ...(tiles ? [{ id: 'tiles', type: 'raster' as const, source: 'tiles' }] : []),
      { id: 'shape-fill', type: 'fill', source: SHAPES, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.14 } },
      { id: 'shape-line', type: 'line', source: SHAPES, filter: ['all', ['!', ['get', 'dashed']], [...outline]], paint: { 'line-color': ['get', 'color'], 'line-width': [...width] } },
      { id: 'shape-dash', type: 'line', source: SHAPES, filter: ['all', ['get', 'dashed'], [...outline]], paint: { 'line-color': ['get', 'color'], 'line-width': [...width], 'line-dasharray': [3, 2] } },
      { id: 'shape-point', type: 'circle', source: SHAPES, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': ['get', 'color'], 'circle-radius': ['case', ['get', 'selected'], 8, 5], 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } },
      { id: 'route-ahead', type: 'line', source: ROUTES, filter: ['!', ['get', 'done']], paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['get', 'selected'], 3.5, 2], 'line-opacity': 0.75, 'line-dasharray': [1.5, 1.5] } },
      { id: 'route-done', type: 'line', source: ROUTES, filter: ['get', 'done'], paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['get', 'selected'], 4, 2.5], 'line-opacity': 0.35 } },
      { id: 'draft-line', type: 'line', source: 'draft', paint: { 'line-color': '#111', 'line-width': 2, 'line-dasharray': [2, 1] } },
      { id: 'draft-point', type: 'circle', source: 'draft', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': '#111', 'circle-radius': 4 } },
    ],
  } as StyleSpecification;
}
