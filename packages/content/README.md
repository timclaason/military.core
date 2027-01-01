# @military/content

The content models behind live editing, on [Yjs](https://github.com/yjs/yjs): documents with order templates, spreadsheets and their formula language, maps, courses of action that play out over time, and decision matrices that score courses of action.

```ts
import { evaluate } from '@military/content';
import { ARTIFACT_KINDS } from '@military/content/kinds'; // without loading Yjs
```

Yjs is a peer dependency: install it yourself, so your app and this package share one copy.

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
