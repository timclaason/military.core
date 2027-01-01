import type { PlanObject } from '@military/api';
import { routes } from '@military/api/routes';
import {
  type MapFeature, MAP_COLORS, MAX_FEATURES, addLayer, deleteLayer, importGeoJson, mapParts, newId, readMap,
} from '@military/content';
import {
  type Geometry, type Position, formatMgrs, geometryOf, isMappable, labelPosition, measure, mgrsToPosition, positionToMgrs,
} from '@military/domain';
import type { Feature } from 'geojson';
import { type GeoJSONSource, Map as MapView, Marker, NavigationControl, ScaleControl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { type KeyboardEvent, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { Channel } from '@military/client';
import type { PendingComment } from './comments.ts';
import { useClient, useCollaborators, useLoad } from './context.tsx';
import { SHAPES, buildStyle } from './mapStyle.ts';
import { fieldsOf, usePlan } from './plan.ts';
import { Mark, symbolFor } from './ui.tsx';


const LOCAL = Symbol('local edit');
const MAX_FILE = 4 * 1024 * 1024;
const MAX_LABELS = 300;
const PLAN_COLOR = '#24292f';
const AFFILIATION_COLORS: Record<string, string> = { Friendly: '#1f6feb', Hostile: '#c8102e', Neutral: '#1a7f37', Unknown: '#8a5a00' };

type Shape = 'point' | 'line' | 'area';
interface Tool {
  shape: Shape;
  /** The plan item being drawn, or undefined for an annotation. */
  objectId?: string;
}
interface Item {
  key: string;
  geometry: Geometry;
  label: string;
  color: string;
  dashed: boolean;
  object?: PlanObject;
}

const objectKey = (id: string) => `object:${id}`;
const featureKey = (id: string) => `feature:${id}`;
/** Seven decimal places is about a centimeter. */
const tidy = ({ lng, lat }: { lng: number; lat: number }): Position => [Number(lng.toFixed(7)), Number(lat.toFixed(7))];

const vertices = (g: Geometry): Position[] =>
  g.type === 'Point' ? [g.coordinates] : g.type === 'LineString' ? g.coordinates : g.coordinates[0]!.slice(0, -1);
function withVertex(g: Geometry, index: number, position: Position): Geometry {
  if (g.type === 'Point') return { type: 'Point', coordinates: position };
  const moved = vertices(g).map((p, i) => (i === index ? position : p));
  if (g.type === 'LineString') return { type: 'LineString', coordinates: moved };
  return { type: 'Polygon', coordinates: [[...moved, moved[0]!], ...g.coordinates.slice(1)] };
}
function finished(shape: Shape, points: Position[]): Geometry | undefined {
  // Double-clicking to finish adds the last point twice.
  const unique = points.filter((p, i) => i === 0 || p[0] !== points[i - 1]![0] || p[1] !== points[i - 1]![1]);
  if (shape === 'point') return unique[0] && { type: 'Point', coordinates: unique[0] };
  if (shape === 'line') return unique.length >= 2 ? { type: 'LineString', coordinates: unique } : undefined;
  return unique.length >= 3 ? { type: 'Polygon', coordinates: [[...unique, unique[0]!]] } : undefined;
}
function bounds(geometries: Geometry[]): [Position, Position] | undefined {
  const all = geometries.flatMap(vertices);
  if (all.length === 0) return undefined;
  const range = (axis: 0 | 1) => all.reduce(([lo, hi], p) => [Math.min(lo, p[axis]), Math.max(hi, p[axis])], [180, -180]);
  const [west, east] = range(0) as [number, number];
  const [south, north] = range(1) as [number, number];
  return [[west, south], [east, north]];
}

async function parseFile(file: File): Promise<ReturnType<typeof importGeoJson>> {
  if (file.size > MAX_FILE) return { shapes: [], problems: ['The file is larger than 4 MB'] };
  const text = await file.text();
  if (/\.kml$/i.test(file.name)) {
    const xml = new DOMParser().parseFromString(text, 'text/xml');
    if (xml.querySelector('parsererror')) return { shapes: [], problems: ['The file is not valid KML'] };
    const { kml } = await import('@tmcw/togeojson');
    return importGeoJson(kml(xml));
  }
  try {
    return importGeoJson(JSON.parse(text));
  } catch {
    return { shapes: [], problems: ['The file is not valid GeoJSON'] };
  }
}

/** Builds a zero-size anchor, so the symbol sits exactly on its position whatever its shape. */
function pinElement(item: Item, selected: boolean, commented: boolean, onClick: () => void): HTMLElement {
  const root = document.createElement('div');
  root.className = 'map-pin';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = ['map-item', selected && 'selected', commented && 'has-comment'].filter(Boolean).join(' ');
  button.setAttribute('aria-label', item.label || 'Unnamed shape');
  button.setAttribute('aria-pressed', String(selected));
  const label = document.createElement('span');
  label.className = 'map-label';
  label.textContent = item.label;
  if (item.object && item.geometry.type === 'Point') {
    const symbol = symbolFor(item.object.data.sidc, 26);
    if (symbol) {
      const image = document.createElement('img');
      image.src = symbol.url;
      image.alt = '';
      image.draggable = false;
      button.style.left = `${-symbol.anchor.x}px`;
      button.style.top = `${-symbol.anchor.y}px`;
      button.append(image);
    } else {
      const dot = document.createElement('span');
      dot.className = 'map-dot';
      dot.style.background = item.color;
      button.style.left = '-7px';
      button.style.top = '-7px';
      button.append(dot);
    }
    if (item.label) button.append(label);
  } else {
    button.classList.add('label-only');
    button.append(label);
    if (item.geometry.type === 'Point') button.style.top = '8px';
  }
  button.addEventListener('click', (event) => {
    // Otherwise the map would treat this as a click on empty ground.
    event.stopPropagation();
    onClick();
  });
  root.append(button);
  return root;
}

export default function MapEditor({ channel, userName, commented, onComment, focusCell }: {
  channel: Channel;
  userName: string;
  /** IDs of annotations that have open comments. */
  commented: Set<string>;
  onComment: (pending: PendingComment) => void;
  focusCell: { key: string } | undefined;
}) {
  const { call } = useClient();
  const { doc, canEdit } = channel;
  const plan = usePlan();
  const settings = useLoad(() => call(routes.mapSettings), []);
  const others = useCollaborators(channel);

  const [version, bump] = useReducer((n: number) => n + 1, 0);
  const [undo, setUndo] = useState<Y.UndoManager>();
  useEffect(() => {
    const { layers, features } = mapParts(doc);
    const manager = new Y.UndoManager([layers, features] as Y.AbstractType<any>[], { trackedOrigins: new Set([LOCAL]) });
    setUndo(manager);
    doc.on('update', bump);
    bump();
    return () => {
      doc.off('update', bump);
      manager.destroy();
    };
  }, [doc]);
  // `version` stands for the shared map's content, which React cannot observe.
  const content = useMemo(() => readMap(doc), [doc, version]);

  const container = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLOutputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [map, setMap] = useState<MapView>();
  const [tool, setTool] = useState<Tool>();
  const [draft, setDraft] = useState<Position[]>([]);
  const [selected, setSelected] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [layerId, setLayerId] = useState<string>();
  /** Visibility choices of people who cannot change the shared map. */
  const [mine, setMine] = useState<Record<string, boolean>>({});
  const [grid, setGrid] = useState('');
  const [message, setMessage] = useState<{ text: string; details?: string[]; error?: boolean }>();
  const [moved, onMoved] = useReducer((n: number) => n + 1, 0);

  const types = plan.types.filter((t) => isMappable(t.fields));
  const typeShown = (key: string) => mine[key] ?? !content.hiddenTypes.has(key);
  const layerShown = (l: { id: string; hidden?: boolean }) => mine[l.id] ?? !l.hidden;
  const activeLayer = content.layers.find((l) => l.id === layerId) ?? content.layers[0];

  const items = useMemo<Item[]>(() => {
    const shown = new Set(content.layers.filter(layerShown).map((l) => l.id));
    const fromPlan = plan.objects.flatMap((object): Item[] => {
      const type = types.find((t) => t.key === object.type);
      const geometry = type && typeShown(type.key) ? geometryOf(type.fields, object.data) : undefined;
      if (!geometry) return [];
      const color = AFFILIATION_COLORS[String(object.data.affiliation)] ?? PLAN_COLOR;
      return [{ key: objectKey(object.id), geometry, label: object.title, color, dashed: false, object }];
    });
    const drawn = [...content.features].flatMap(([id, f]): Item[] =>
      shown.has(f.layer) ? [{ key: featureKey(id), geometry: f.geometry, label: f.label, color: f.color, dashed: f.dashed === true }] : [],
    );
    return [...drawn, ...fromPlan];
  }, [content, plan, mine]);

  const selectedObject = selected?.startsWith('object:') ? plan.objects.find((o) => objectKey(o.id) === selected) : undefined;
  const selectedFeatureId = selected?.startsWith('feature:') ? selected.slice(8) : undefined;
  const selectedFeature = selectedFeatureId ? content.features.get(selectedFeatureId) : undefined;
  const selectedItem = items.find((i) => i.key === selected);

  /** Each edit is one undo step, except typing, where quick changes join into one. */
  const edit = (work: () => void, typing = false) => {
    if (!canEdit) return;
    if (!typing) undo?.stopCapturing();
    doc.transact(work, LOCAL);
    // Typing straight afterwards starts a new undo step.
    if (!typing) undo?.stopCapturing();
  };
  const setFeature = (id: string, change: Partial<MapFeature>) =>
    edit(() => {
      const current = readMap(doc).features.get(id);
      if (current) mapParts(doc).features.set(id, { ...current, ...change });
    }, 'label' in change);

  /** Saves to the plan item itself, so the change appears everywhere and in the item's history. */
  async function saveObject(object: PlanObject, change: Record<string, unknown>, note: string) {
    try {
      await call(routes.updateObject, { params: { id: object.id }, body: { expectedRevision: object.revision, data: { ...object.data, ...change }, note } });
      setMessage({ text: `${object.title}: ${note.toLowerCase()}.` });
    } catch (e) {
      setMessage({ text: `${object.title} was not changed. ${(e as Error).message}`, error: true });
    }
  }
  const fieldOf = (object: PlanObject, kind: 'mgrs' | 'geometry') =>
    fieldsOf(plan, object.type).find((f) => f.kind === kind && !f.retired)?.key;
  function placeObject(object: PlanObject, geometry: Geometry, note: string) {
    const grid = geometry.type === 'Point' && fieldOf(object, 'mgrs');
    if (grid) {
      const location = positionToMgrs((geometry as { coordinates: Position }).coordinates);
      if (!location) return setMessage({ text: 'MGRS does not cover the polar regions on this map.', error: true });
      return void saveObject(object, { [grid]: location }, note);
    }
    const shape = fieldOf(object, 'geometry');
    if (shape) void saveObject(object, { [shape]: geometry }, note);
  }

  const begin = (next: Tool) => {
    setTool(next);
    setDraft([]);
    setEditing(false);
    setMessage(undefined);
  };
  const cancel = () => {
    setTool(undefined);
    setDraft([]);
  };
  const finish = (points: Position[]) => {
    if (!tool) return;
    const geometry = finished(tool.shape, points);
    if (!geometry) return setMessage({ text: tool.shape === 'line' ? 'A line needs two points.' : 'An area needs three points.', error: true });
    cancel();
    if (tool.objectId) {
      const object = plan.objects.find((o) => o.id === tool.objectId);
      if (object) placeObject(object, geometry, tool.shape === 'point' ? 'Placed on the map' : 'Drawn on the map');
      return;
    }
    if (content.features.size >= MAX_FEATURES) return setMessage({ text: `A map can hold ${MAX_FEATURES} shapes.`, error: true });
    const id = newId();
    edit(() => {
      const layer = activeLayer?.id ?? addLayer(doc, 'Annotations');
      mapParts(doc).features.set(id, { layer, geometry, label: '', color: MAP_COLORS[0] });
    });
    setSelected(featureKey(id));
  };
  const addPoint = (position: Position) => {
    if (!tool) return;
    const next = [...draft, position];
    if (tool.shape === 'point') finish(next);
    else setDraft(next);
  };

  /** Map events are registered once, so they reach the current render through here. */
  const latest = useRef({ tool, draft, addPoint, finish, setSelected, setEditing });
  latest.current = { tool, draft, addPoint, finish, setSelected, setEditing };

  useEffect(() => {
    if (!settings.data || !container.current) return;
    let created: MapView | undefined;
    let stopped = false;
    const { view } = readMap(doc);
    void buildStyle(settings.data.tiles).then((style) => {
      if (stopped || !container.current) return;
      const m = new MapView({
        container: container.current, style, center: view.center, zoom: view.zoom, maxZoom: 20,
        dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: { compact: true },
      });
      created = m;
      m.touchZoomRotate.disableRotation();
      m.keyboard.disableRotation();
      m.addControl(new NavigationControl({ showCompass: false }), 'top-right');
      m.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');
      m.on('click', (e) => {
        const now = latest.current;
        if (now.tool) return now.addPoint(tidy(e.lngLat.wrap()));
        const { x, y } = e.point;
        const hits = m.queryRenderedFeatures([[x - 5, y - 5], [x + 5, y + 5]], {
          layers: ['shape-point', 'shape-line', 'shape-dash', 'shape-fill'],
        });
        now.setSelected(hits[0]?.properties.key as string | undefined);
        now.setEditing(false);
      });
      m.on('dblclick', (e) => {
        const now = latest.current;
        if (!now.tool || now.tool.shape === 'point') return;
        e.preventDefault();
        now.finish(now.draft);
      });
      let shared = 0;
      m.on('mousemove', (e) => {
        const position = tidy(e.lngLat.wrap());
        if (readout.current) readout.current.textContent = formatMgrs(positionToMgrs(position) ?? 'Outside MGRS coverage');
        if (Date.now() - shared < 80) return;
        shared = Date.now();
        channel.awareness.setLocalStateField('point', position);
      });
      m.on('mouseout', () => channel.awareness.setLocalStateField('point', null));
      m.on('moveend', onMoved);
      m.on('load', () => !stopped && setMap(m));
    }, (e: Error) => setMessage({ text: `The map could not be loaded. ${e.message}`, error: true }));
    return () => {
      stopped = true;
      setMap(undefined);
      created?.remove();
    };
  }, [doc, channel, settings.data]);

  useEffect(() => {
    if (!map) return;
    map.getCanvas().style.cursor = tool ? 'crosshair' : '';
  }, [map, tool]);

  useEffect(() => {
    const features = items
      // Plan points are drawn as symbols instead.
      .filter((i) => !(i.object && i.geometry.type === 'Point'))
      .map((i): Feature => ({
        type: 'Feature', geometry: i.geometry,
        properties: { key: i.key, color: i.color, dashed: i.dashed, selected: i.key === selected },
      }));
    map?.getSource<GeoJSONSource>(SHAPES)?.setData({ type: 'FeatureCollection', features });
  }, [map, items, selected]);

  useEffect(() => {
    const features: Feature[] = draft.map((coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates } }));
    if (draft.length > 1) features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: draft } });
    map?.getSource<GeoJSONSource>('draft')?.setData({ type: 'FeatureCollection', features });
  }, [map, draft]);

  const pins = useRef(new Map<string, { marker: Marker; look: string }>());
  useEffect(() => {
    if (!map) return;
    const current = pins.current;
    return () => {
      for (const { marker } of current.values()) marker.remove();
      current.clear();
    };
  }, [map]);
  useEffect(() => {
    if (!map) return;
    const view = map.getBounds();
    const wanted = new Map<string, Item>();
    for (const item of items) {
      if (!item.object && !item.label) continue;
      if (wanted.size >= MAX_LABELS) break;
      if (view.contains(labelPosition(item.geometry))) wanted.set(item.key, item);
    }
    for (const [key, pin] of pins.current) {
      if (wanted.has(key)) continue;
      pin.marker.remove();
      pins.current.delete(key);
    }
    for (const [key, item] of wanted) {
      const hasComment = !item.object && commented.has(key.slice(8));
      const look = JSON.stringify([item.label, item.color, item.geometry.type, item.object?.data.sidc, key === selected, hasComment]);
      const position = labelPosition(item.geometry);
      const existing = pins.current.get(key);
      if (existing?.look === look) {
        existing.marker.setLngLat(position);
        continue;
      }
      existing?.marker.remove();
      const element = pinElement(item, key === selected, hasComment, () => {
        const now = latest.current;
        // While drawing, clicking an item snaps to it.
        if (now.tool) return now.addPoint(position);
        now.setSelected(key);
        now.setEditing(false);
      });
      pins.current.set(key, { marker: new Marker({ element, anchor: 'top-left' }).setLngLat(position).addTo(map), look });
    }
  }, [map, items, selected, commented, moved]);

  const move = useRef((_: Geometry) => {});
  move.current = (geometry) => {
    if (selectedObject) placeObject(selectedObject, geometry, 'Moved on the map');
    else if (selectedFeatureId) setFeature(selectedFeatureId, { geometry });
  };

  // Handles for moving the points of the selected shape.
  const geometryText = selectedItem && JSON.stringify(selectedItem.geometry);
  useEffect(() => {
    if (!map || !editing || !geometryText) return;
    const geometry = JSON.parse(geometryText) as Geometry;
    const handles = vertices(geometry).slice(0, 500).map((position, index) => {
      const element = document.createElement('div');
      element.className = 'map-handle';
      const handle = new Marker({ element, draggable: true }).setLngLat(position).addTo(map);
      handle.on('dragend', () => move.current(withVertex(geometry, index, tidy(handle.getLngLat().wrap()))));
      return handle;
    });
    return () => {
      for (const h of handles) h.remove();
    };
  }, [map, editing, geometryText]);
  useEffect(() => {
    if (!map) return;
    const markers = others.flatMap((o) => {
      if (!o.point) return [];
      const element = document.createElement('div');
      element.className = 'map-person';
      element.style.background = o.color;
      element.textContent = o.name;
      return [new Marker({ element, anchor: 'top-left' }).setLngLat(o.point).addTo(map)];
    });
    return () => {
      for (const m of markers) m.remove();
    };
  }, [map, others]);

  const show = (geometries: Geometry[]) => {
    const box = bounds(geometries);
    if (box) map?.fitBounds(box, { padding: 70, maxZoom: Math.max(12, map.getZoom()), animate: !matchMedia('(prefers-reduced-motion: reduce)').matches });
  };
  const choose = (key: string) => {
    setSelected(key || undefined);
    setEditing(false);
    const found = items.find((i) => i.key === key);
    if (found) show([found.geometry]);
  };
  useEffect(() => {
    if (focusCell && map) choose(featureKey(focusCell.key));
    // Runs only when a comment is chosen, not when the map changes.
  }, [focusCell, map]);

  const toggleType = (key: string, shown: boolean) => {
    if (canEdit) edit(() => (shown ? mapParts(doc).hiddenTypes.delete(key) : mapParts(doc).hiddenTypes.set(key, true)));
    else setMine({ ...mine, [key]: shown });
  };
  const toggleLayer = (id: string, shown: boolean) => {
    const { layers } = mapParts(doc);
    const layer = layers.get(id);
    if (canEdit && layer) edit(() => layers.set(id, { ...layer, hidden: !shown }));
    else setMine({ ...mine, [id]: shown });
  };
  async function importFile(file: File) {
    const { shapes, problems } = await parseFile(file);
    const kept = shapes.slice(0, MAX_FEATURES - content.features.size);
    if (kept.length > 0) {
      edit(() => {
        const layer = addLayer(doc, file.name, { file: file.name, at: new Date().toISOString(), by: userName });
        const { features } = mapParts(doc);
        for (const s of kept) features.set(newId(), { layer, geometry: s.geometry, label: s.label, color: MAP_COLORS[4] });
      });
      show(kept.map((s) => s.geometry));
    }
    const skipped = [
      ...problems,
      ...(kept.length < shapes.length ? [`${shapes.length - kept.length} more did not fit beside the shapes already on the map`] : []),
    ];
    setMessage({
      text: `Imported ${kept.length} ${kept.length === 1 ? 'shape' : 'shapes'} from ${file.name}.${skipped.length ? ` ${skipped.length} ${skipped.length === 1 ? 'problem' : 'problems'}:` : ''}`,
      details: skipped.slice(0, 20),
      error: kept.length === 0,
    });
  }

  const typed = mgrsToPosition(grid);
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    if (e.key === 'Escape') {
      if (tool) cancel();
      else setSelected(undefined);
      setEditing(false);
    } else if (e.key === 'Enter' && tool && !(e.target as HTMLElement).closest('button')) finish(draft);
    else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') (e.shiftKey ? undo?.redo() : undo?.undo());
    else return;
    e.preventDefault();
  };
  const drawing = tool?.objectId ? plan.objects.find((o) => o.id === tool.objectId)?.title : undefined;

  return (
    <div className="map-editor" onKeyDown={onKey}>
      <div className="toolbar" role="toolbar" aria-label="Map tools">
        {tool ? (
          <>
            <span role="status">
              {drawing ? `${drawing}: ` : ''}
              {tool.shape === 'point' ? 'Click the map to place it.' : `Click to add points (${draft.length} so far).`}
            </span>
            {tool.shape !== 'point' && <button type="button" className="primary" onClick={() => finish(draft)}>Finish</button>}
            {draft.length > 0 && <button type="button" onClick={() => setDraft(draft.slice(0, -1))}>Remove last point</button>}
            <button type="button" onClick={cancel}>Cancel</button>
          </>
        ) : (
          <>
            {canEdit && (
              <>
                <button type="button" onClick={() => begin({ shape: 'point' })}>Point</button>
                <button type="button" onClick={() => begin({ shape: 'line' })}>Line</button>
                <button type="button" onClick={() => begin({ shape: 'area' })}>Area</button>
                <button type="button" onClick={() => undo?.undo()}>Undo</button>
                <button type="button" onClick={() => undo?.redo()}>Redo</button>
                <button type="button" onClick={() => fileInput.current?.click()}>Import</button>
                <input
                  ref={fileInput} type="file" hidden aria-label="Import file" accept=".geojson,.json,.kml"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void importFile(file);
                  }}
                />
                <button
                  type="button"
                  disabled={!map}
                  onClick={() => {
                    const c = map!.getCenter().wrap();
                    edit(() => {
                      const { view } = mapParts(doc);
                      view.set('lon', c.lng);
                      view.set('lat', c.lat);
                      view.set('zoom', map!.getZoom());
                    });
                    setMessage({ text: 'The map will open at this view.' });
                  }}
                >
                  Save view
                </button>
              </>
            )}
            <button type="button" disabled={items.length === 0} onClick={() => show(items.map((i) => i.geometry))}>Show all</button>
          </>
        )}
        <form
          className="grid-entry"
          onSubmit={(e) => {
            e.preventDefault();
            if (!typed) return setMessage({ text: 'Enter a grid reference such as 18S UJ 23480 06470.', error: true });
            if (tool) {
              addPoint(typed);
              setGrid('');
            } else map?.jumpTo({ center: typed, zoom: Math.max(11, map.getZoom()) });
          }}
        >
          <input aria-label="Grid reference (MGRS)" placeholder="Grid reference" value={grid} onChange={(e) => setGrid(e.target.value)} />
          <button>{tool ? 'Add point' : 'Go to'}</button>
        </form>
      </div>
      {(message || settings.error) && (
        <div className={message?.error || settings.error ? 'map-message error' : 'map-message'} role="status">
          {message?.text ?? settings.error}
          {message?.details && <ul>{message.details.map((d, i) => <li key={i}>{d}</li>)}</ul>}
        </div>
      )}
      <div className="map-body">
        <div className="map-frame">
          <div ref={container} className="map-canvas" />
          <output ref={readout} className="map-readout" aria-label="Pointer position">Move over the map for a grid reference</output>
        </div>
        <aside aria-label="Map contents">
          {(selectedObject || selectedFeature) && (
            <section className="map-selected">
              <h3>{selectedObject?.title ?? (selectedFeature!.label || 'Unnamed shape')}</h3>
              <p className="muted">{selectedItem ? measure(selectedItem.geometry) : 'Not on the map'}</p>
              {selectedObject && (
                <>
                  <p><Mark marking={selectedObject.marking} /></p>
                  <p className="actions">
                    <button type="button" onClick={() => plan.select(selectedObject.id)}>Open item</button>
                    {canEdit && fieldOf(selectedObject, 'mgrs') && (
                      <button type="button" onClick={() => begin({ shape: 'point', objectId: selectedObject.id })}>Set location</button>
                    )}
                    {canEdit && fieldOf(selectedObject, 'geometry') && (
                      <>
                        <button type="button" onClick={() => begin({ shape: 'line', objectId: selectedObject.id })}>Draw line</button>
                        <button type="button" onClick={() => begin({ shape: 'area', objectId: selectedObject.id })}>Draw area</button>
                      </>
                    )}
                  </p>
                </>
              )}
              {selectedFeature && canEdit && (
                <>
                  <div className="field">
                    <label htmlFor="shape-label">Label</label>
                    <input id="shape-label" value={selectedFeature.label} maxLength={300} onChange={(e) => setFeature(selectedFeatureId!, { label: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="shape-layer">Layer</label>
                    <select id="shape-layer" value={selectedFeature.layer} onChange={(e) => setFeature(selectedFeatureId!, { layer: e.target.value })}>
                      {content.layers.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                  </div>
                  <fieldset className="swatches">
                    <legend>Color</legend>
                    {MAP_COLORS.map((c, i) => (
                      <button
                        key={c} type="button" style={{ background: c }}
                        aria-label={['Blue', 'Red', 'Green', 'Brown', 'Purple', 'Black'][i]}
                        aria-pressed={selectedFeature.color === c}
                        onClick={() => setFeature(selectedFeatureId!, { color: c })}
                      />
                    ))}
                  </fieldset>
                  {selectedFeature.geometry.type !== 'Point' && (
                    <label className="inline">
                      <input type="checkbox" checked={selectedFeature.dashed === true} onChange={(e) => setFeature(selectedFeatureId!, { dashed: e.target.checked })} />
                      Dashed
                    </label>
                  )}
                </>
              )}
              {canEdit && (
                <p className="actions">
                  {selectedItem && <button type="button" aria-pressed={editing} onClick={() => setEditing(!editing)}>{editing ? 'Done moving' : 'Move points'}</button>}
                  {selectedFeature && (
                    <>
                      <button type="button" onClick={() => onComment({ anchor: selectedFeatureId!, quote: selectedFeature.label || 'Unnamed shape', cancel: () => {} })}>Comment</button>
                      <button type="button" onClick={() => { edit(() => mapParts(doc).features.delete(selectedFeatureId!)); setSelected(undefined); }}>Delete shape</button>
                    </>
                  )}
                </p>
              )}
            </section>
          )}
          <section>
            <h3>Plan items</h3>
            <select aria-label="Find a plan item" value={selectedObject ? selected : ''} onChange={(e) => choose(e.target.value)}>
              <option value="">Find or place an item…</option>
              {types.map((t) => {
                const objects = plan.objects.filter((o) => o.type === t.key);
                return objects.length > 0 && (
                  <optgroup key={t.key} label={t.label}>
                    {objects.map((o) => <option key={o.id} value={objectKey(o.id)}>{o.title}{geometryOf(t.fields, o.data) ? '' : ' (not on the map)'}</option>)}
                  </optgroup>
                );
              })}
            </select>
            {types.map((t) => (
              <label key={t.key} className="map-toggle">
                <input type="checkbox" checked={typeShown(t.key)} onChange={(e) => toggleType(t.key, e.target.checked)} /> {t.label}
              </label>
            ))}
          </section>
          <section>
            <h3>Layers</h3>
            {canEdit && content.layers.length > 1 && <p className="muted">New shapes go on the chosen layer.</p>}
            {content.layers.map((l) => (
              <div key={l.id} className="map-layer">
                <input type="checkbox" aria-label={`Show ${l.name}`} checked={layerShown(l)} onChange={(e) => toggleLayer(l.id, e.target.checked)} />
                {canEdit ? (
                  <>
                    <input type="radio" name="active-layer" aria-label={`Draw on ${l.name}`} checked={activeLayer?.id === l.id} onChange={() => setLayerId(l.id)} />
                    <input
                      aria-label="Layer name" value={l.name} maxLength={300}
                      onChange={(e) => edit(() => mapParts(doc).layers.set(l.id, { ...mapParts(doc).layers.get(l.id)!, name: e.target.value }), true)}
                    />
                    <button
                      type="button" aria-label={`Delete layer ${l.name}`}
                      onClick={() => {
                        const count = [...content.features.values()].filter((f) => f.layer === l.id).length;
                        if (count === 0 || confirm(`Delete "${l.name}" and its ${count} ${count === 1 ? 'shape' : 'shapes'}?`)) edit(() => deleteLayer(doc, l.id));
                      }}
                    >
                      Delete
                    </button>
                  </>
                ) : <span>{l.name}</span>}
                {l.source && <p className="muted">Imported from {l.source.file} by {l.source.by}, {l.source.at.slice(0, 10)}</p>}
              </div>
            ))}
            {canEdit && <button type="button" onClick={() => edit(() => setLayerId(addLayer(doc, `Layer ${content.layers.length + 1}`)))}>Add layer</button>}
          </section>
        </aside>
      </div>
    </div>
  );
}
