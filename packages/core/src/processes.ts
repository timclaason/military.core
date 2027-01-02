import {
  type ProcessDef,
  type StepDef,
  processEvolutionProblems,
  processProblems,
  slotTemplateProblems,
} from '@military/domain';
import { type Actor, requireRole, requireWorkspaceAccess } from './access.ts';
import { audit } from './audit.ts';
import type { Db, Queryable } from './db.ts';
import { conflict, invalid } from './errors.ts';
import { listTypesIn } from './workspaces.ts';

/** A process and where it is defined: null for built-in ones. */
export type AvailableProcess = ProcessDef & { workspaceId: string | null };

interface ProcessRow {
  workspace_id: string;
  key: string;
  label: string;
  description: string;
  steps: StepDef[];
  version: number;
  depth: number;
}

/** Processes defined by the workspace and those above it. A nearer definition hides a farther one with the same key. */
async function customProcesses(db: Queryable, workspaceId: string): Promise<AvailableProcess[]> {
  const { rows } = await db.query<ProcessRow>(
    `with recursive up (id, parent_id, depth) as (
       select id, parent_id, 0 from workspaces where id = $1
       union all
       select w.id, w.parent_id, up.depth + 1 from workspaces w join up on w.id = up.parent_id where up.depth < 50
     )
     select p.workspace_id, p.key, p.label, p.description, p.steps, p.version, up.depth
     from processes p join up on up.id = p.workspace_id order by up.depth, p.label`,
    [workspaceId],
  );
  const found = new Map<string, AvailableProcess>();
  for (const r of rows) {
    if (found.has(r.key)) continue;
    found.set(r.key, {
      key: r.key,
      label: r.label,
      description: r.description,
      steps: r.steps,
      version: r.version,
      builtIn: false,
      workspaceId: r.workspace_id,
    });
  }
  return [...found.values()];
}

export async function listProcesses(db: Db, actor: Actor, workspaceId: string): Promise<AvailableProcess[]> {
  await requireWorkspaceAccess(db, actor, workspaceId);
  const builtIn = db.vocabulary.processes.map((p) => ({ ...p, workspaceId: null }));
  return [...builtIn, ...(await customProcesses(db, workspaceId))];
}

export async function findProcess(db: Queryable, workspaceId: string, key = db.vocabulary.defaultProcess): Promise<AvailableProcess> {
  const builtIn = db.vocabulary.process(key);
  if (builtIn) return { ...builtIn, workspaceId: null };
  const found = (await customProcesses(db, workspaceId)).find((p) => p.key === key);
  if (!found) throw invalid(`Unknown planning process "${key}"`);
  return found;
}

/** Starts a plan on a process. The plan keeps its own copy of the definition. */
export async function attachProcess(tx: Queryable, workspaceId: string, planId: string, key?: string): Promise<void> {
  const { workspaceId: source, ...process } = await findProcess(tx, workspaceId, key);
  await tx.query('insert into plans (object_id, process_workspace_id, process) values ($1, $2, $3::jsonb)', [
    planId,
    source,
    JSON.stringify(process),
  ]);
}

/** Creates a process when `expectedVersion` is 0, otherwise evolves the existing one. */
export async function saveProcess(
  db: Db,
  actor: Actor,
  workspaceId: string,
  key: string,
  input: { label: string; description: string; steps: StepDef[]; expectedVersion: number },
): Promise<AvailableProcess> {
  await requireRole(db, actor, workspaceId, 'admin');
  if (db.vocabulary.process(key)) throw conflict('Built-in processes cannot be changed; define one with another key');
  return db.tx(async (tx) => {
    const { rows } = await tx.query<{ steps: StepDef[]; version: number }>(
      'select steps, version from processes where workspace_id = $1 and key = $2 for update',
      [workspaceId, key],
    );
    const current = rows[0];
    if ((current?.version ?? 0) !== input.expectedVersion) {
      throw conflict('The process changed since you loaded it', { currentVersion: current?.version ?? 0 });
    }
    const types = new Set((await listTypesIn(tx, workspaceId)).map((t) => t.key));
    const problems = [
      ...processProblems(input, (type) => types.has(type)),
      ...slotTemplateProblems(input, (template) => tx.vocabulary.template(template) !== undefined),
      ...(current ? processEvolutionProblems(current, input) : []),
    ];
    if (problems.length > 0) throw invalid('The process is not valid', problems);
    const version = (current?.version ?? 0) + 1;
    await tx.query(
      `insert into processes (workspace_id, key, label, description, steps, version) values ($1, $2, $3, $4, $5::jsonb, $6)
       on conflict (workspace_id, key) do update
       set label = excluded.label, description = excluded.description, steps = excluded.steps, version = excluded.version`,
      [workspaceId, key, input.label, input.description, JSON.stringify(input.steps), version],
    );
    await audit(tx, {
      actorId: actor.id,
      action: 'process.saved',
      workspaceId,
      resourceType: 'process',
      resourceId: key,
      detail: { version },
    });
    return { key, label: input.label, description: input.description, steps: input.steps, version, builtIn: false, workspaceId };
  });
}
