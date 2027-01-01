import type { PlanObject } from '@military/api';
import { routes } from '@military/api/routes';
/**
 * Plays a course of action on the map over time, and edits its timeline: moves, appearances and contingency branches.
 * The timeline never changes where an item is in the plan; it only says what the item does when this course is followed.
 */
import {
  type Coa, type CoaPath, type CoaStep, type DecisionGroup, type Leg, BASE, MAX_STEPS, activeLines, coaParts,
  coaProblems, decisionGroups, deleteBranch, dtgAt, effectiveSteps, formatHour, legsOf, newId, parseHour, readCoa, stateAt, timeRange,
} from '@military/content';
import { type Geometry, type Position, distance, formatMgrs, geometryOf, isMappable, mgrsToPosition, positionToMgrs } from '@military/domain';
import type { Feature } from 'geojson';
import { type GeoJSONSource, Map as MapView, Marker, NavigationControl, ScaleControl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { type RefObject, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { Channel } from '@military/client';
import type { PendingComment } from './comments.ts';
import { takeStart } from './focus.ts';
import { useChannel, useClient, useLoad, useVocabulary } from './context.tsx';
import { ROUTES, SHAPES, buildStyle } from './mapStyle.ts';
import { type Plan, fieldsOf, usePlan } from './plan.ts';
import { Mark, symbolFor } from './ui.tsx';


const LOCAL = Symbol('local edit');
const AFFILIATION_COLORS: Record<string, string> = { Friendly: '#1f6feb', Hostile: '#c8102e', Neutral: '#1a7f37', Unknown: '#8a5a00' };
const PLAN_COLOR = '#24292f';
/** A decision that playback stops at, rather than one already made. */
const ASK = '?';
/** Timeline minutes played per second. */
const SPEEDS = [
  [5, '5 minutes a second'],
  [15, '15 minutes a second'],
  [30, '30 minutes a second'],
  [60, '1 hour a second'],
  [180, '3 hours a second'],
] as const;
/** Used to suggest how long a new move takes. Planners change it to suit the unit and terrain. */
const SUGGESTED_KMH = 10;
const tidy = ({ lng, lat }: { lng: number; lat: number }): Position => [Number(lng.toFixed(7)), Number(lat.toFixed(7))];
const colorOf = (o: PlanObject) => AFFILIATION_COLORS[String(o.data.affiliation)] ?? PLAN_COLOR;
const lineName = (coa: Coa, line: string) => (line === BASE ? 'Base plan' : coa.branches.get(line)?.name ?? 'Branch');

/** What is on the map at one moment. */
interface Scene {
  shapes: { object: PlanObject; geometry: Geometry }[];
  pins: { object: PlanObject; position: Position; moving: boolean }[];
  routes: { leg: Leg; done: boolean; color: string }[];
}

/** Everything about a timeline that does not depend on the moment shown. */
function useTimeline(doc: Y.Doc, plan: Plan, path: CoaPath) {
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    doc.on('update', bump);
    bump();
    return () => doc.off('update', bump);
  }, [doc]);
  // `version` stands for the shared content, which React cannot observe.
  const coa = useMemo(() => readCoa(doc), [doc, version]);
  const placed = useMemo(() => {
    const result = new Map<string, { object: PlanObject; geometry?: Geometry }>();
    const used = new Set([...coa.steps.values()].map((s) => s.object));
    for (const object of plan.objects) {
      const fields = fieldsOf(plan, object.type);
      if (!isMappable(fields) && !used.has(object.id)) continue;
      result.set(object.id, { object, geometry: geometryOf(fields, object.data) });
    }
    return result;
  }, [coa, plan]);
  const origin = (id: string): Position | undefined => {
    const g = placed.get(id)?.geometry;
    return g?.type === 'Point' ? g.coordinates : undefined;
  };
  const steps = useMemo(() => effectiveSteps(coa, path), [coa, path]);
  const legs = useMemo(() => legsOf(steps, origin), [steps, placed]);
  const groups = useMemo(() => decisionGroups(coa), [coa]);
  const range = useMemo(() => timeRange(coa), [coa]);
  return { coa, placed, origin, steps, legs, groups, range };
}

function sceneAt(timeline: ReturnType<typeof useTimeline>, t: number): Scene {
  const { placed, steps, legs, origin } = timeline;
  const scene: Scene = { shapes: [], pins: [], routes: [] };
  for (const [id, { object, geometry }] of placed) {
    const state = stateAt(steps, legs, id, origin(id), t);
    if (!state.visible) continue;
    if (geometry && geometry.type !== 'Point') scene.shapes.push({ object, geometry });
    else if (state.position) scene.pins.push({ object, position: state.position, moving: state.moving !== undefined });
  }
  for (const [id, list] of legs) {
    const object = placed.get(id)?.object;
    if (object) for (const leg of list) scene.routes.push({ leg, done: t >= leg.stop, color: colorOf(object) });
  }
  return scene;
}

/** A map that shows a scene, with symbols that move smoothly between frames. */
function useSceneMap(container: RefObject<HTMLDivElement | null>, view: { center: Position; zoom: number } | undefined, onClick: (p: Position) => void) {
  const { call } = useClient();
  const settings = useLoad(() => call(routes.mapSettings), []);
  const [map, setMap] = useState<MapView>();
  const [error, setError] = useState('');
  const click = useRef(onClick);
  click.current = onClick;
  useEffect(() => {
    if (!settings.data || !container.current) return;
    let created: MapView | undefined;
    let stopped = false;
    void buildStyle(settings.data.tiles).then((style) => {
      if (stopped || !container.current) return;
      const m = new MapView({
        container: container.current, style, center: view?.center ?? [0, 20], zoom: view?.zoom ?? 1.5, maxZoom: 20,
        dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: { compact: true },
      });
      created = m;
      m.touchZoomRotate.disableRotation();
      m.keyboard.disableRotation();
      m.addControl(new NavigationControl({ showCompass: false }), 'top-right');
      m.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');
      m.on('click', (e) => click.current(tidy(e.lngLat.wrap())));
      m.on('load', () => !stopped && setMap(m));
    }, (e: Error) => setError(`The map could not be loaded. ${e.message}`));
    return () => {
      stopped = true;
      setMap(undefined);
      created?.remove();
    };
    // The opening view is used once; later changes to it do not move the map.
  }, [settings.data]);
  return { map, error: error || settings.error };
}

function useScene(map: MapView | undefined, scene: Scene, selected: string | undefined, onSelect: (id: string) => void) {
  const pins = useRef(new Map<string, { marker: Marker; look: string }>());
  const select = useRef(onSelect);
  select.current = onSelect;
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
    const shapes: Feature[] = scene.shapes.map(({ object, geometry }) => ({
      type: 'Feature', geometry, properties: { key: object.id, color: colorOf(object), dashed: false, selected: object.id === selected },
    }));
    map.getSource<GeoJSONSource>(SHAPES)?.setData({ type: 'FeatureCollection', features: shapes });
    const routes: Feature[] = scene.routes.map(({ leg, done, color }) => ({
      type: 'Feature', geometry: { type: 'LineString', coordinates: leg.path.length > 1 ? leg.path : [leg.path[0]!, leg.path[0]!] },
      properties: { done, color, selected: leg.object === selected },
    }));
    map.getSource<GeoJSONSource>(ROUTES)?.setData({ type: 'FeatureCollection', features: routes });

    const wanted = new Set<string>();
    for (const { object, position, moving } of scene.pins) {
      wanted.add(object.id);
      const look = JSON.stringify([object.title, object.data.sidc, colorOf(object), object.id === selected, moving]);
      const existing = pins.current.get(object.id);
      if (existing?.look === look) {
        existing.marker.setLngLat(position);
        continue;
      }
      existing?.marker.remove();
      const element = pinElement(object, object.id === selected, moving, () => select.current(object.id));
      pins.current.set(object.id, { marker: new Marker({ element, anchor: 'top-left' }).setLngLat(position).addTo(map), look });
    }
    for (const [id, pin] of pins.current) {
      if (wanted.has(id)) continue;
      pin.marker.remove();
      pins.current.delete(id);
    }
  }, [map, scene, selected]);
}

function pinElement(object: PlanObject, selected: boolean, moving: boolean, onClick: () => void): HTMLElement {
  const root = document.createElement('div');
  root.className = 'map-pin';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = ['map-item', selected && 'selected', moving && 'moving'].filter(Boolean).join(' ');
  button.setAttribute('aria-label', object.title);
  button.setAttribute('aria-pressed', String(selected));
  const symbol = symbolFor(object.data.sidc, 26);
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
    dot.style.background = colorOf(object);
    button.style.left = '-7px';
    button.style.top = '-7px';
    button.append(dot);
  }
  const label = document.createElement('span');
  label.className = 'map-label';
  label.textContent = object.title;
  button.append(label);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onClick();
  });
  root.append(button);
  return root;
}

/** A time typed as H+2:30. Changes are kept when the field loses focus or Enter is pressed. */
function TimeInput({ id, value, label, disabled, onChange }: { id?: string; value: number; label: string; disabled?: boolean; onChange: (v: number) => void }) {
  const [text, setText] = useState(formatHour(value));
  const [bad, setBad] = useState(false);
  useEffect(() => setText(formatHour(value)), [value]);
  const commit = () => {
    const parsed = parseHour(text);
    setBad(parsed === undefined);
    if (parsed !== undefined && parsed !== value) onChange(parsed);
    else if (parsed !== undefined) setText(formatHour(value));
  };
  return (
    <input
      id={id} className="coa-time" aria-label={label} aria-invalid={bad} title="Such as H+2:30 or H-0:15" value={text} disabled={disabled}
      onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
      }}
    />
  );
}

/** The branch chosen at each decision, shown as one choice per decision on the lines being followed. */
function PathChoices({ coa, groups, path, plan, onChange, compact }: {
  coa: Coa;
  groups: DecisionGroup[];
  path: CoaPath;
  plan: Plan;
  onChange: (path: CoaPath) => void;
  compact?: boolean;
}) {
  const lines = new Set(activeLines(coa, path));
  const open = groups.filter((g) => lines.has(g.parent));
  if (open.length === 0) return compact ? null : <p className="muted">No branches yet. Add one to plan for a contingency.</p>;
  return (
    <>
      {open.map((g) => {
        const title = groupTitle(coa, g, plan);
        return (
          <div key={g.key} className="field">
            <label htmlFor={`path-${compact ? 'c' : ''}${g.key}`}>{title} at {formatHour(g.at)}</label>
            <select
              id={`path-${compact ? 'c' : ''}${g.key}`} value={path[g.key] ?? ASK}
              onChange={(e) => {
                const next = { ...path };
                if (e.target.value === ASK) delete next[g.key];
                else next[g.key] = e.target.value;
                onChange(next);
              }}
            >
              {!compact && <option value={ASK}>Ask when played</option>}
              <option value="">Carry on with {lineName(coa, g.parent)}</option>
              {g.options.map((id) => <option key={id} value={id}>{coa.branches.get(id)!.name}</option>)}
            </select>
          </div>
        );
      })}
    </>
  );
}

/** A decision point's title, or the branches on offer when no decision point is named. */
function groupTitle(coa: Coa, g: DecisionGroup, plan: Plan): string {
  if (g.decision) return plan.find(g.decision)?.title ?? 'A decision you cannot see';
  return g.options.map((id) => coa.branches.get(id)!.name).join(' or ');
}

function decisionAhead(timeline: ReturnType<typeof useTimeline>, path: CoaPath, from: number, to: number): DecisionGroup | undefined {
  const lines = new Set(activeLines(timeline.coa, path));
  return timeline.groups.find((g) => lines.has(g.parent) && !(g.key in path) && g.at > from && g.at <= to);
}

interface Presenter {
  client: number;
  name: string;
  color: string;
  t: number;
  path: CoaPath;
}
/** Where other people are in the timeline, so that one person can lead a rehearsal for the rest. */
function usePresenters(channel: Channel): Presenter[] {
  const [people, setPeople] = useState<Presenter[]>([]);
  useEffect(() => {
    const read = () =>
      setPeople(
        [...channel.awareness.getStates()].flatMap(([client, state]) => {
          const { user, coa } = state as { user?: { name: string; color: string }; coa?: { t?: unknown; path?: unknown } };
          if (client === channel.doc.clientID || !user?.name || typeof coa?.t !== 'number' || !Number.isFinite(coa.t)) return [];
          const path: CoaPath = {};
          if (coa.path && typeof coa.path === 'object') {
            for (const [k, v] of Object.entries(coa.path)) if (typeof v === 'string') path[k] = v;
          }
          return [{ client, name: user.name, color: user.color, t: coa.t, path }];
        }),
      );
    read();
    channel.awareness.on('change', read);
    return () => channel.awareness.off('change', read);
  }, [channel]);
  return people;
}

/** A second course of action played at the same moment, for comparison. */
function Comparison({ id, t, view }: { id: string; t: number; view: { center: Position; zoom: number } | undefined }) {
  const channel = useChannel(id);
  if (!channel || (!channel.ready && channel.status !== 'closed')) return <p className="coa-compare-note">Opening…</p>;
  if (channel.status === 'closed') return <p className="error" role="alert">You do not have access to that course of action.</p>;
  return <ComparisonMap doc={channel.doc} id={id} t={t} view={view} />;
}
function ComparisonMap({ doc, id, t, view }: { doc: Y.Doc; id: string; t: number; view: { center: Position; zoom: number } | undefined }) {
  const plan = usePlan();
  const [path, setPath] = useState<CoaPath>({});
  const timeline = useTimeline(doc, plan, path);
  const container = useRef<HTMLDivElement>(null);
  const { map, error } = useSceneMap(container, view ?? timeline.coa.view, () => {});
  const scene = useMemo(() => sceneAt(timeline, t), [timeline.steps, timeline.legs, timeline.placed, t]);
  useScene(map, scene, undefined, () => {});
  const title = plan.objects.find((o) => o.id === id)?.title ?? 'Course of action';
  return (
    <div className="coa-compare">
      <div className="coa-compare-head">
        <strong>{title}</strong>
        <PathChoices coa={timeline.coa} groups={timeline.groups} path={path} plan={plan} onChange={setPath} compact />
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="map-frame">
        <div ref={container} className="map-canvas" aria-label={`Map of ${title}`} />
      </div>
    </div>
  );
}

export default function CoaEditor({ objectId, channel, commented, onComment, focusCell }: {
  objectId: string;
  channel: Channel;
  commented: Set<string>;
  onComment: (pending: PendingComment) => void;
  focusCell: { key: string } | undefined;
}) {
  const { doc, canEdit } = channel;
  const plan = usePlan();
  const { dateTime } = useVocabulary();
  const [path, setPath] = useState<CoaPath>({});
  const timeline = useTimeline(doc, plan, path);
  const { coa, placed, groups, range } = timeline;

  const [t, setT] = useState(() => takeStart(objectId) ?? 0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(30);
  const [stopAtDecisions, setStopAtDecisions] = useState(true);
  const [prompt, setPrompt] = useState<DecisionGroup>();
  const [selected, setSelected] = useState<string>();
  const [line, setLine] = useState(BASE);
  const [draft, setDraft] = useState<{ object: string; points: Position[] }>();
  const [grid, setGrid] = useState('');
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [compare, setCompare] = useState('');
  const [following, setFollowing] = useState<number>();
  const editingLine = line === BASE || coa.branches.has(line) ? line : BASE;

  const [undo, setUndo] = useState<Y.UndoManager>();
  useEffect(() => {
    const { steps, branches, settings } = coaParts(doc);
    const manager = new Y.UndoManager([steps, branches, settings] as Y.AbstractType<any>[], { trackedOrigins: new Set([LOCAL]) });
    setUndo(manager);
    return () => manager.destroy();
  }, [doc]);
  const edit = (work: () => void, typing = false) => {
    if (!canEdit) return;
    if (!typing) undo?.stopCapturing();
    doc.transact(work, LOCAL);
    // Typing straight afterwards starts a new undo step.
    if (!typing) undo?.stopCapturing();
  };
  const setStep = (id: string, change: Partial<CoaStep>, typing = false) =>
    edit(() => {
      const current = readCoa(doc).steps.get(id);
      if (current) coaParts(doc).steps.set(id, { ...current, ...change });
    }, typing);

  // Playback runs outside React's render cycle and reads the latest values through here.
  const live = useRef({ t, path, timeline, stopAtDecisions });
  live.current = { t, path, timeline, stopAtDecisions };
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const { t: from, path: p, timeline: tl, stopAtDecisions: stop } = live.current;
      const to = from + ((now - last) / 1000) * speed;
      last = now;
      const decision = stop ? decisionAhead(tl, p, from, to) : undefined;
      if (decision) {
        setT(decision.at);
        setPlaying(false);
        setPrompt(decision);
        return;
      }
      if (to >= tl.range[1]) {
        setT(tl.range[1]);
        setPlaying(false);
        return;
      }
      setT(to);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, speed]);

  // Shares this person's place in the timeline, and follows someone else's if asked to.
  const presenters = usePresenters(channel);
  const leader = presenters.find((p) => p.client === following);
  useEffect(() => {
    const share = setTimeout(() => channel.awareness.setLocalStateField('coa', { t: Math.round(t * 10) / 10, path }), 120);
    return () => clearTimeout(share);
  }, [channel, t, path]);
  useEffect(() => {
    if (following !== undefined && !leader) setFollowing(undefined);
    if (!leader) return;
    setPlaying(false);
    setPrompt(undefined);
    setT(leader.t);
    if (JSON.stringify(leader.path) !== JSON.stringify(path)) setPath(leader.path);
  }, [leader?.t, JSON.stringify(leader?.path), following]);

  // Keyboard and screen reader users are taken to the choice when playback stops for it.
  const promptRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (prompt) promptRef.current?.focus();
  }, [prompt]);

  const container = useRef<HTMLDivElement>(null);
  const latest = useRef({ draft });
  latest.current = { draft };
  const { map, error } = useSceneMap(container, coa.view ?? initialView(placed), (position) => {
    const { draft: d } = latest.current;
    if (d) setDraft({ ...d, points: [...d.points, position] });
    else setSelected(undefined);
  });
  const scene = useMemo(() => sceneAt(timeline, t), [timeline.steps, timeline.legs, timeline.placed, t]);
  useScene(map, scene, selected, (id) => {
    if (!latest.current.draft) setSelected(id);
  });
  useEffect(() => {
    if (!map) return;
    const points = draft?.points ?? [];
    const start = draft && stateAt(timeline.steps, timeline.legs, draft.object, timeline.origin(draft.object), t).position;
    const coords = start ? [start, ...points] : points;
    const features: Feature[] = coords.map((coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates } }));
    if (coords.length > 1) features.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } });
    map.getSource<GeoJSONSource>('draft')?.setData({ type: 'FeatureCollection', features });
    map.getCanvas().style.cursor = draft ? 'crosshair' : '';
  }, [map, draft]);

  // A comment chosen from the list shows its step.
  useEffect(() => {
    const step = focusCell && coa.steps.get(focusCell.key);
    if (!step) return;
    setLine(step.line);
    setSelected(step.object);
    setT(step.start);
  }, [focusCell]);

  const problems = useMemo(() => coaProblems(coa), [coa]);
  const selectedObject = selected ? placed.get(selected)?.object ?? plan.objects.find((o) => o.id === selected) : undefined;
  const selectedState = selected ? stateAt(timeline.steps, timeline.legs, selected, timeline.origin(selected), t) : undefined;
  const lineSteps = [...coa.steps].filter(([, s]) => s.line === editingLine).sort(([a, x], [b, y]) => x.start - y.start || (a < b ? -1 : 1));
  const hidden = lineSteps.filter(([, s]) => plan.find(s.object) === null).length;
  const others = plan.objects.filter((o) => o.type === 'course_of_action' && o.id !== objectId);
  const decisions = plan.objects.filter((o) => o.type === 'decision_point');

  const play = () => {
    setFollowing(undefined);
    setPrompt(undefined);
    if (t >= range[1]) setT(range[0]);
    setPlaying(true);
  };
  const jump = (to: number) => {
    setFollowing(undefined);
    setPlaying(false);
    setPrompt(undefined);
    setT(Math.max(range[0], Math.min(range[1], to)));
  };
  const choose = (group: DecisionGroup, branch: string) => {
    setPath({ ...path, [group.key]: branch });
    setPrompt(undefined);
    setPlaying(true);
  };

  const finishMove = () => {
    if (!draft || draft.points.length === 0) return setMessage({ text: 'Click the map at least once to say where the item goes.', error: true });
    if (coa.steps.size >= MAX_STEPS) return setMessage({ text: `A timeline can hold ${MAX_STEPS} steps.`, error: true });
    const start = Math.round(t);
    const from = stateAt(timeline.steps, timeline.legs, draft.object, timeline.origin(draft.object), t).position;
    const route = from ? [from, ...draft.points] : draft.points;
    const km = route.slice(1).reduce((sum, p, i) => sum + distance(route[i]!, p), 0) / 1000;
    const minutes = Math.max(15, Math.round(((km / SUGGESTED_KMH) * 60) / 5) * 5);
    const id = newId();
    edit(() => coaParts(doc).steps.set(id, { line: editingLine, object: draft.object, kind: 'move', start, end: start + minutes, route: draft.points }));
    setDraft(undefined);
    setMessage({ text: `Move added from ${formatHour(start)} to ${formatHour(start + minutes)}, about ${km.toFixed(1)} km at ${SUGGESTED_KMH} km/h. Change the times to suit.` });
  };
  const addShow = (object: string) => {
    const start = Math.round(t);
    edit(() => coaParts(doc).steps.set(newId(), { line: editingLine, object, kind: 'show', start, end: start + 60 }));
    setMessage({ text: 'The item now appears only during its show steps on this course of action.' });
  };
  const addBranch = () => {
    const id = newId();
    const at = Math.round(t);
    const name = `Branch ${coa.branches.size + 1}`;
    edit(() => coaParts(doc).branches.set(id, { name, parent: editingLine, at }));
    setLine(id);
    setPath({ ...path, [`${editingLine}|@${at}`]: id });
  };
  const setBranch = (id: string, change: Record<string, unknown>, typing = false) =>
    edit(() => {
      const current = coaParts(doc).branches.get(id);
      if (!current) return;
      const next = { ...current, ...change };
      for (const [k, v] of Object.entries(next)) if (v === undefined || v === '') delete (next as Record<string, unknown>)[k];
      coaParts(doc).branches.set(id, next as typeof current);
    }, typing);

  const depth = (id: string): number => (id === BASE ? 0 : 1 + depth(coa.branches.get(id)?.parent ?? BASE));
  const lineOrder = [BASE, ...groups.flatMap((g) => g.options)].sort((a, b) => {
    const chain = (id: string): string[] => (id === BASE ? [] : [...chain(coa.branches.get(id)!.parent), id]);
    const [x, y] = [chain(a), chain(b)];
    for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
      if (x[i] !== y[i]) return coa.branches.get(x[i]!)!.at - coa.branches.get(y[i]!)!.at || (x[i]! < y[i]! ? -1 : 1);
    }
    return x.length - y.length;
  });
  const branch = coa.branches.get(editingLine);
  const typed = mgrsToPosition(grid);
  const span = range[1] - range[0];

  return (
    <div className="coa">
      <div className="toolbar coa-player" role="toolbar" aria-label="Playback">
        {playing ? (
          <button type="button" className="primary" onClick={() => setPlaying(false)}>Pause</button>
        ) : (
          <button type="button" className="primary" onClick={play}>Play</button>
        )}
        <button type="button" onClick={() => jump(range[0])}>Start</button>
        <button type="button" aria-label="Back 15 minutes" onClick={() => jump(t - 15)}>−15 min</button>
        <button type="button" aria-label="Forward 15 minutes" onClick={() => jump(t + 15)}>+15 min</button>
        <select aria-label="Speed" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
          {SPEEDS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
        </select>
        <label className="inline">
          <input type="checkbox" checked={stopAtDecisions} onChange={(e) => setStopAtDecisions(e.target.checked)} /> Stop at decisions
        </label>
        <output className="coa-clock" aria-label="Time shown">
          {formatHour(t)}
          {dtgAt(coa, t, dateTime) && <span> · {dtgAt(coa, t, dateTime)}</span>}
        </output>
      </div>
      <div className="coa-scrub">
        <input
          type="range" aria-label="Time" min={range[0]} max={range[1]} step={1} value={Math.round(t)}
          aria-valuetext={`${formatHour(t)}${dtgAt(coa, t, dateTime) ? `, ${dtgAt(coa, t, dateTime)}` : ''}`}
          onChange={(e) => jump(Number(e.target.value))}
        />
        <div className="coa-marks" aria-hidden="true">
          {groups.map((g) => (
            <span key={g.key} className="coa-mark" style={{ left: `${((g.at - range[0]) / span) * 100}%` }} title={`Decision at ${formatHour(g.at)}`} />
          ))}
        </div>
        <div className="coa-ends" aria-hidden="true"><span>{formatHour(range[0])}</span><span>{formatHour(range[1])}</span></div>
      </div>
      {draft && (
        <div className="toolbar" role="toolbar" aria-label="Move tools">
          <span role="status">
            {placed.get(draft.object)?.object.title}: click the map to add waypoints ({draft.points.length} so far).
          </span>
          <button type="button" className="primary" onClick={finishMove}>Finish move</button>
          {draft.points.length > 0 && <button type="button" onClick={() => setDraft({ ...draft, points: draft.points.slice(0, -1) })}>Remove last point</button>}
          <button type="button" onClick={() => setDraft(undefined)}>Cancel</button>
          <form
            className="grid-entry"
            onSubmit={(e) => {
              e.preventDefault();
              if (!typed) return setMessage({ text: 'Enter a grid reference such as 11S NV 45000 12000.', error: true });
              setDraft({ ...draft, points: [...draft.points, typed] });
              setGrid('');
            }}
          >
            <input aria-label="Waypoint grid reference (MGRS)" placeholder="Grid reference" value={grid} onChange={(e) => setGrid(e.target.value)} />
            <button>Add waypoint</button>
          </form>
        </div>
      )}
      {(message || error) && (
        <div className={message?.error || error ? 'map-message error' : 'map-message'} role="status">{message?.text ?? error}</div>
      )}
      {prompt && (
        <section ref={promptRef} className="coa-prompt" aria-label="Decision" tabIndex={-1}>
          <h3>{groupTitle(coa, prompt, plan)} at {formatHour(prompt.at)}</h3>
          {(() => {
            const dp = prompt.decision ? plan.find(prompt.decision) : undefined;
            return typeof dp?.data.decision === 'string' ? <p>{dp.data.decision}</p> : null;
          })()}
          <ul>
            <li><button type="button" onClick={() => choose(prompt, '')}>Carry on with {lineName(coa, prompt.parent)}</button></li>
            {prompt.options.map((id) => {
              const b = coa.branches.get(id)!;
              return (
                <li key={id}>
                  <button type="button" onClick={() => choose(prompt, id)}>{b.name}</button>
                  {b.trigger && <span className="muted"> if {b.trigger}</span>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <div className="map-body">
        <div className={compare ? 'coa-maps two' : 'coa-maps'}>
          <div className="map-frame">
            <div ref={container} className="map-canvas" />
            {leader && <p className="coa-following">Following {leader.name}</p>}
          </div>
          {compare && <Comparison key={compare} id={compare} t={t} view={map ? { center: map.getCenter().toArray() as Position, zoom: map.getZoom() } : coa.view} />}
        </div>
        <aside aria-label="Course of action">
          {selectedObject && (
            <section className="map-selected">
              <h3>{selectedObject.title}</h3>
              <p><Mark marking={selectedObject.marking} /></p>
              <p className="muted">
                {selectedState?.position ? `At ${formatHour(t)}: ${formatMgrs(positionToMgrs(selectedState.position) ?? '')}` : 'No location at this time'}
                {selectedState?.moving ? ', moving' : ''}
                {selectedState && !selectedState.visible ? ', not shown' : ''}
              </p>
              <p className="actions">
                <button type="button" onClick={() => plan.select(selectedObject.id)}>Open item</button>
                {canEdit && (
                  <>
                    <button type="button" onClick={() => { setDraft({ object: selectedObject.id, points: [] }); setMessage(undefined); }}>Add move at {formatHour(t)}</button>
                    <button type="button" onClick={() => addShow(selectedObject.id)}>Show from {formatHour(t)}</button>
                  </>
                )}
              </p>
            </section>
          )}

          <section>
            <h3>Decisions</h3>
            <PathChoices coa={coa} groups={groups} path={path} plan={plan} onChange={(p) => { setFollowing(undefined); setPath(p); }} />
          </section>

          <section>
            <h3>Lines</h3>
            <p className="muted">{canEdit ? 'New steps go on the chosen line.' : 'Choose a line to see its steps.'}</p>
            {lineOrder.map((id) => (
              <label key={id || 'base'} className="map-toggle" style={{ paddingLeft: `${depth(id) * 0.9}rem` }}>
                <input type="radio" name="coa-line" checked={editingLine === id} onChange={() => setLine(id)} />
                {lineName(coa, id)}
                {id !== BASE && <span className="muted">{formatHour(coa.branches.get(id)!.at)}</span>}
              </label>
            ))}
            {canEdit && <button type="button" onClick={addBranch}>Add branch at {formatHour(t)}</button>}
          </section>

          {branch && (
            <section className="coa-branch">
              <h3>Branch</h3>
              <div className="field">
                <label htmlFor="branch-name">Name</label>
                <input id="branch-name" value={branch.name} maxLength={300} disabled={!canEdit} onChange={(e) => setBranch(editingLine, { name: e.target.value }, true)} />
              </div>
              <div className="field">
                <label htmlFor="branch-decision">Decided at</label>
                <select
                  id="branch-decision" value={branch.decision ?? ''} disabled={!canEdit}
                  onChange={(e) => {
                    const dp = decisions.find((d) => d.id === e.target.value);
                    const needed = typeof dp?.data.neededBy === 'string' && coa.hHour ? Math.round((Date.parse(dp.data.neededBy) - Date.parse(coa.hHour)) / 60_000) : undefined;
                    setBranch(editingLine, { decision: e.target.value || undefined, ...(needed !== undefined && { at: needed }) });
                  }}
                >
                  <option value="">No decision point</option>
                  {decisions.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="branch-at">Begins at</label>
                <TimeInput id="branch-at" value={branch.at} label="Branch begins at" disabled={!canEdit} onChange={(at) => setBranch(editingLine, { at })} />
              </div>
              <div className="field">
                <label htmlFor="branch-trigger">Taken if</label>
                <input
                  id="branch-trigger" value={branch.trigger ?? ''} maxLength={1000} disabled={!canEdit} placeholder="Such as: the ford is blocked"
                  onChange={(e) => setBranch(editingLine, { trigger: e.target.value }, true)}
                />
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => {
                    if (!confirm(`Delete "${branch.name}", its steps and any branches under it?`)) return;
                    edit(() => deleteBranch(doc, editingLine));
                    setLine(branch.parent);
                  }}
                >
                  Delete branch
                </button>
              )}
            </section>
          )}

          <section>
            <h3>Steps on {lineName(coa, editingLine)}</h3>
            {editingLine !== BASE && <p className="muted">For the items it moves or shows, this branch replaces the line above it from {formatHour(branch!.at)}.</p>}
            {lineSteps.length === 0 && <p className="muted">{canEdit ? 'Choose an item on the map, then add a move or show step.' : 'None yet.'}</p>}
            {hidden > 0 && <p className="muted">{hidden} {hidden === 1 ? 'step is' : 'steps are'} about items you cannot see.</p>}
            <ul className="coa-steps">
              {lineSteps.map(([id, s]) => {
                const object = plan.find(s.object);
                if (object === null) return null;
                return (
                  <li key={id} className={selected === s.object ? 'selected' : undefined}>
                    <button type="button" className="link" onClick={() => { setSelected(s.object); jump(s.start); }}>
                      {object?.title ?? 'Loading…'}
                    </button>
                    <span className="muted"> {s.kind === 'move' ? `moves (${s.route!.length} ${s.route!.length === 1 ? 'point' : 'points'})` : 'shown'}</span>
                    {commented.has(id) && <span className="coa-commented" title="Has comments">●</span>}
                    <div className="coa-step-times">
                      <TimeInput value={s.start} label="Starts" disabled={!canEdit} onChange={(start) => setStep(id, { start, end: Math.max(start, s.end + (start - s.start)) })} />
                      <span>to</span>
                      <TimeInput value={s.end} label="Ends" disabled={!canEdit} onChange={(end) => setStep(id, { end: Math.max(end, s.start) })} />
                    </div>
                    <input
                      aria-label="Note" placeholder="Note, such as: cross the line of departure" value={s.note ?? ''} maxLength={1000} disabled={!canEdit}
                      onChange={(e) => setStep(id, { note: e.target.value }, true)}
                    />
                    {problems.get(id) && <p className="error">{problems.get(id)}</p>}
                    <p className="actions">
                      <button type="button" onClick={() => onComment({ anchor: id, quote: `${object?.title ?? 'Step'} ${formatHour(s.start)}`, cancel: () => {} })}>Comment</button>
                      {canEdit && <button type="button" onClick={() => edit(() => coaParts(doc).steps.delete(id))}>Delete step</button>}
                    </p>
                  </li>
                );
              })}
            </ul>
            {canEdit && (
              <p className="actions">
                <button type="button" onClick={() => undo?.undo()}>Undo</button>
                <button type="button" onClick={() => undo?.redo()}>Redo</button>
              </p>
            )}
          </section>

          <section>
            <h3>Timeline</h3>
            <div className="field">
              <label htmlFor="h-hour">H-hour (UTC)</label>
              <input
                id="h-hour" type="datetime-local" disabled={!canEdit} value={coa.hHour?.slice(0, 16) ?? ''}
                onChange={(e) => edit(() => (e.target.value ? coaParts(doc).settings.set('hHour', `${e.target.value}:00Z`) : coaParts(doc).settings.delete('hHour')))}
              />
            </div>
            {canEdit && (
              <button
                type="button" disabled={!map}
                onClick={() => {
                  const c = map!.getCenter().wrap();
                  edit(() => {
                    const { settings } = coaParts(doc);
                    settings.set('lon', c.lng);
                    settings.set('lat', c.lat);
                    settings.set('zoom', map!.getZoom());
                  });
                  setMessage({ text: 'The course of action will open at this view.' });
                }}
              >
                Save view
              </button>
            )}
          </section>

          <section>
            <h3>Compare</h3>
            <select aria-label="Compare with" value={compare} onChange={(e) => setCompare(e.target.value)}>
              <option value="">Compare with another course of action…</option>
              {others.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
            </select>
          </section>

          {presenters.length > 0 && (
            <section>
              <h3>Rehearse together</h3>
              {presenters.map((p) => (
                <p key={p.client} className="coa-presenter">
                  <span className="person" style={{ background: p.color }}>{p.name}</span> at {formatHour(p.t)}{' '}
                  <button type="button" aria-pressed={following === p.client} onClick={() => setFollowing(following === p.client ? undefined : p.client)}>
                    {following === p.client ? 'Stop following' : 'Follow'}
                  </button>
                </p>
              ))}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

/** Opens on the plan's items when no view has been saved. */
function initialView(placed: Map<string, { geometry?: Geometry }>): { center: Position; zoom: number } | undefined {
  const points = [...placed.values()].flatMap(({ geometry: g }) =>
    !g ? [] : g.type === 'Point' ? [g.coordinates] : g.type === 'LineString' ? g.coordinates : g.coordinates[0]!,
  );
  if (points.length === 0) return undefined;
  const mean = (axis: 0 | 1) => points.reduce((sum, p) => sum + p[axis], 0) / points.length;
  return { center: [mean(0), mean(1)], zoom: 11 };
}

