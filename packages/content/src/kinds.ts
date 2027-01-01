// No Yjs here, so the kinds can be used without loading the content models (as @military/content/kinds).

/** Object types whose content is edited live. */
export const ARTIFACT_KINDS = ['document', 'spreadsheet', 'map', 'course_of_action', 'decision_matrix'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
export const isArtifact = (type: string): type is ArtifactKind => (ARTIFACT_KINDS as readonly string[]).includes(type);
