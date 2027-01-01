/** Lowest to highest. Membership is explicit per workspace and is not inherited from parents. */
export const WORKSPACE_ROLES = ['viewer', 'editor', 'admin'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];
export const hasRole = (held: WorkspaceRole, minimum: WorkspaceRole): boolean =>
  WORKSPACE_ROLES.indexOf(held) >= WORKSPACE_ROLES.indexOf(minimum);

/** A kind of workspace's key. Which kinds exist comes from the vocabulary; see vocabulary.ts. */
export type WorkspaceKind = string;
export interface WorkspaceKindDef {
  key: WorkspaceKind;
  label: string;
}

export const MILITARY_WORKSPACE_KINDS: WorkspaceKindDef[] = [
  { key: 'organization', label: 'Organization' },
  { key: 'command', label: 'Command' },
  { key: 'operation', label: 'Operation' },
  { key: 'exercise', label: 'Exercise' },
  { key: 'planning_team', label: 'Planning team' },
  { key: 'project', label: 'Project' },
];
