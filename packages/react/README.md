# @military/react

React editors for military.core content: documents, spreadsheets and decision matrices, plus maps and courses of action on [MapLibre](https://maplibre.org).

```tsx
import { createClient, LiveClient } from '@military/client';
import { DocumentEditor, MilitaryProvider, PlanContext, useChannel } from '@military/react';
import '@military/react/styles.css';

const MapEditor = lazy(() => import('@military/react/map')); // loads MapLibre only when needed
```

Wrap the editors in a `MilitaryProvider` with a client, the server's vocabulary (`await loadVocabulary(client)` from `@military/client`) and a started `LiveClient`, and in a `PlanContext` saying which plan items the reader can see. Marking colours come from the vocabulary's levels; other colours are CSS custom properties you can override. React and Yjs are peer dependencies, and MapLibre is too if you use the map or course of action editors. If your content security policy requires the MapLibre worker from your own origin, call MapLibre's `setWorkerUrl` before loading them.

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
