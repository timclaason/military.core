# @military/domain

Planning concepts as plain TypeScript: item types, the relationships between them and what each change affects, classification markings and who may read what, planning processes, field validation, and MGRS coordinates. The terms form a *vocabulary*; `MILITARY`, the default, has doctrinal item types (units, tasks, objectives, courses of action and more), United States levels, MDMP and the five-paragraph order. Build your own with `defineVocabulary`.

```ts
import { MILITARY, defineVocabulary, mgrsToPosition } from '@military/domain';

MILITARY.canAccess({ level: 'SECRET', caveats: [] }, { level: 'CUI', caveats: [] }); // true
const civil = defineVocabulary({ ...MILITARY, levels: [{ name: 'OFFICIAL', background: '#1d70b8', color: '#fff' }] });
mgrsToPosition('33UXP0500444996'); // [longitude, latitude]
```

No framework, and one small dependency (`mgrs`). Works in browsers and Node.

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
