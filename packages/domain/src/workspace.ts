/** Lowest to highest. Membership is explicit per workspace and is not inherited from parents. */
export const WORKSPACE_ROLES = ['viewer', 'editor', 'admin'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];
export const hasRole = (held: WorkspaceRole, minimum: WorkspaceRole): boolean =>
  WORKSPACE_ROLES.indexOf(held) >= WORKSPACE_ROLES.indexOf(minimum);

export const WORKSPACE_KINDS = ['organization', 'command', 'operation', 'exercise', 'planning_team', 'project'] as const;
export type WorkspaceKind = (typeof WORKSPACE_KINDS)[number];
