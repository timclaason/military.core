# @military/domain

Military planning concepts as plain TypeScript: the built-in item types (units, tasks, objectives, courses of action and more), the relationships between them and what each change affects, classification markings and who may read what, planning processes such as MDMP, field validation, and MGRS coordinates.

```ts
import { BUILT_IN_TYPES, canAccess, mgrsToPosition } from '@military/domain';

canAccess({ level: 'SECRET', caveats: [] }, { level: 'CUI', caveats: [] }); // true
mgrsToPosition('33UXP0500444996'); // [longitude, latitude]
```

No framework, and one small dependency (`mgrs`). Works in browsers and Node.

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
