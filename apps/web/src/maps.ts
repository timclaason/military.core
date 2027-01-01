/**
 * Loads the map editors, which bring MapLibre, only when a map or course of action is opened. MapLibre runs its
 * worker from this app's own files, as the content security policy requires.
 */
let ready: Promise<void> | undefined;
const setUp = () =>
  (ready ??= Promise.all([import('maplibre-gl'), import('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url')]).then(
    ([maplibre, worker]) => maplibre.setWorkerUrl(worker.default),
  ));

export const loadMapEditor = () => setUp().then(() => import('@military/react/map'));
export const loadCoaEditor = () => setUp().then(() => import('@military/react/course-of-action'));
