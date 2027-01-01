import { type ArtifactKind, addOptions, isArtifact, missingOptions } from '@military/content';
import {
  type Marking,
  type ObjectData,
  type ProcessDef,
  type SlotDef,
  type StepAction,
  type StepStatus,
  findSlot,
} from '@military/domain';
import { type Actor, requireRole, visible } from './access.ts';
import { createArtifact } from './artifacts.ts';
import { audit } from './audit.ts';
import type { Db, Queryable } from './db.ts';
import { conflict, invalid, notFound } from './errors.ts';
import type { Live } from './live.ts';
import { type PlanObject, OBJECT_COLUMNS, createObject, getObject, toObject } from './objects.ts';

type StoredProcess = Omit<ProcessDef, 'builtIn'> & { builtIn?: boolean };

interface PlanState {
  plan: PlanObject;
  process: StoredProcess;
  processWorkspaceId: string | null;
  stepStatus: Record<string, StepStatus>;
}

export async function planState(db: Queryable, actor: Actor, planId: string, lock = false): Promise<PlanState> {
  const plan = await getObject(db, actor, planId, lock);
  if (plan.type !== 'plan') throw notFound('Plan');
  const { rows } = await db.query<{ process: StoredProcess; process_workspace_id: string | null; step_status: Record<string, StepStatus> }>(
    `select process, process_workspace_id, step_status from plans where object_id = $1 ${lock ? 'for update' : ''}`,
    [planId],
  );
  if (!rows[0]) throw notFound('Plan');
  return { plan, process: rows[0].process, processWorkspaceId: rows[0].process_workspace_id, stepStatus: rows[0].step_status };
}

export interface PlanOutput {
  slot: string;
  /** The "is in plan" relationship, used to take the item out again. */
  relationshipId: string;
  object: PlanObject;
}

/** Items in the plan's slots that the actor may see. Hidden items are left out, so their existence is not disclosed. */
export async function outputs(db: Queryable, actor: Actor, planId: string): Promise<PlanOutput[]> {
  const params: unknown[] = [planId];
  const { rows } = await db.query<Parameters<typeof toObject>[0] & { slot: string; relationship_id: string }>(
    `select r.slot, r.id as relationship_id, ${OBJECT_COLUMNS}
     from relationships r join objects o on o.id = r.from_id
     where r.kind = 'in_plan' and r.to_id = $1 and r.removed_at is null and ${visible(db, actor, 'o', params)}
     order by r.created_at, r.id`,
    params,
  );
  return rows.map((r) => ({ slot: r.slot, relationshipId: r.relationship_id, object: toObject(r) }));
}

/**
 * Where an item's approval stands: in review if a review is open, otherwise approved if an approval stands, otherwise
 * the latest outcome. Withdrawn submissions leave an earlier approval in place. Uses the "visible" parameters $2 and $3.
 */
export type ApprovalState = 'draft' | 'in_review' | 'approved' | 'changes_requested' | 'revoked';
const APPROVAL_SQL = `select r.state from reviews r
  where r.plan_id = o.id and r.object_id = o.id and r.state in ('in_review', 'approved', 'changes_requested', 'revoked')
    and r.level = any($2::text[]) and r.caveats <@ $3::text[]
  order by case r.state when 'in_review' then 0 when 'approved' then 1 else 2 end, r.submitted_at desc limit 1`;

/** The workspace's plans that the actor may see, with each step's status. */
export async function listPlans(db: Db, actor: Actor, workspaceId: string) {
  await requireRole(db, actor, workspaceId, 'viewer');
  const params: unknown[] = [workspaceId];
  const condition = visible(db, actor, 'o', params);
  const { rows } = await db.query<Parameters<typeof toObject>[0] & { process: StoredProcess; step_status: Record<string, StepStatus>; approval: string | null }>(
    `select ${OBJECT_COLUMNS}, p.process, p.step_status, (${APPROVAL_SQL}) as approval
     from objects o join plans p on p.object_id = o.id
     where o.workspace_id = $1 and o.type_key = 'plan' and ${condition} order by o.title, o.id`,
    params,
  );
  return rows.map((r) => ({
    plan: toObject(r),
    approval: (r.approval ?? 'draft') as ApprovalState,
    process: { key: r.process.key, label: r.process.label },
    steps: r.process.steps
      .filter((s) => !s.retired)
      .map((s) => ({ key: s.key, label: s.label, status: r.step_status[s.key] ?? ('Not started' as StepStatus) })),
  }));
}

export async function getPlan(db: Db, actor: Actor, live: Live, planId: string) {
  const state = await planState(db, actor, planId);
  const current = await outputs(db, actor, planId);
  const actions = [];
  for (const step of state.process.steps) {
    for (const action of step.actions ?? []) actions.push({ step: step.key, ...(await actionState(live, action, current)) });
  }
  return {
    plan: state.plan,
    process: { ...state.process, workspaceId: state.processWorkspaceId },
    steps: state.process.steps.map((s) => ({ key: s.key, status: state.stepStatus[s.key] ?? ('Not started' as StepStatus) })),
    outputs: current,
    actions,
  };
}

/** The plan's process and the items the actor may see in it, for documents that show them. */
export async function planContents(db: Queryable, actor: Actor, planId: string) {
  const state = await planState(db, actor, planId);
  return { plan: state.plan, process: state.process, outputs: await outputs(db, actor, planId) };
}

/** The items of a type in the plan, if its process has a slot for that type; otherwise undefined. */
export function planItemsOfType(contents: Awaited<ReturnType<typeof planContents>>, type: string): PlanObject[] | undefined {
  if (!contents.process.steps.some((s) => s.outputs.some((o) => o.type === type))) return undefined;
  const seen = new Map<string, PlanObject>();
  for (const o of contents.outputs) if (o.object.type === type) seen.set(o.object.id, o.object);
  return [...seen.values()];
}

/** What an action would do now, judged from what the actor can see. */
async function actionState(live: Live, action: StepAction, current: PlanOutput[]) {
  const matrix = current.find((o) => o.slot === action.matrix && o.object.type === 'decision_matrix')?.object;
  const options = current.filter((o) => o.slot === action.options).map((o) => o.object.id);
  const pending = matrix ? await live.withRoom(matrix.id, 'decision_matrix', (doc) => missingOptions(doc, options)) : options;
  return { key: action.key, matrix: matrix?.id ?? null, pending: pending.length };
}

/** Runs a step action. `add_options` adds the plan's items to its decision matrix as options. */
export async function runAction(db: Db, actor: Actor, live: Live, planId: string, stepKey: string, actionKey: string) {
  const state = await planState(db, actor, planId);
  await requireRole(db, actor, state.plan.workspaceId, 'editor');
  const step = state.process.steps.find((s) => s.key === stepKey);
  const action = step?.actions?.find((a) => a.key === actionKey);
  if (!step || !action) throw notFound('Action');
  const current = await outputs(db, actor, planId);
  const matrix = current.find((o) => o.slot === action.matrix && o.object.type === 'decision_matrix')?.object;
  if (!matrix) throw invalid(`Create "${findSlot(state.process, action.matrix)?.label ?? action.matrix}" first`);
  const options = current.filter((o) => o.slot === action.options).map((o) => o.object.id);
  if (options.length === 0) throw invalid(`There is nothing in "${findSlot(state.process, action.options)?.label ?? action.options}" yet`);
  let added = 0;
  await live.edit(actor, matrix.id, 'decision_matrix', (doc) => {
    added = addOptions(doc, options);
  });
  await db.tx((tx) =>
    audit(tx, {
      actorId: actor.id,
      action: 'plan.action_run',
      workspaceId: state.plan.workspaceId,
      resourceType: 'plan',
      resourceId: planId,
      detail: { step: step.key, action: action.key, matrix: matrix.id, added },
    }),
  );
  return { matrix: matrix.id, added };
}

function usableSlot(process: StoredProcess, key: string): SlotDef {
  const slot = findSlot(process, key);
  if (!slot) throw invalid(`The plan's process has no slot "${key}"`);
  if (slot.retired || process.steps.some((s) => s.retired && s.outputs.includes(slot))) {
    throw invalid(`"${slot.label}" is no longer used by the plan's process`);
  }
  return slot;
}

/** Checks that `slot` can take another item, before one is created for it. */
async function checkRoom(db: Queryable, actor: Actor, planId: string, slot: SlotDef): Promise<void> {
  if (slot.many) return;
  // Only items the actor can see are counted: refusing because of a hidden one would disclose it.
  if ((await outputs(db, actor, planId)).some((o) => o.slot === slot.key)) {
    throw conflict(`"${slot.label}" already holds an item. Take it out first.`);
  }
}

/** Puts an item that already exists into one of the plan's slots. */
export async function addToSlot(db: Db, actor: Actor, planId: string, input: { slot: string; objectId: string }): Promise<PlanOutput> {
  return db.tx(async (tx) => {
    // The same lock as other relationship changes, so checks and inserts cannot interleave.
    await tx.query('select pg_advisory_xact_lock(3)');
    const state = await planState(tx, actor, planId, true);
    await requireRole(tx, actor, state.plan.workspaceId, 'editor');
    const slot = usableSlot(state.process, input.slot);
    const item = await getObject(tx, actor, input.objectId);
    if (item.id === planId) throw invalid('A plan cannot hold itself');
    if (item.workspaceId !== state.plan.workspaceId) throw invalid('Only items in the same workspace can be added to a plan');
    if (item.type !== slot.type) throw invalid(`"${slot.label}" holds ${slot.type} items, not ${item.type}`);
    const current = await outputs(tx, actor, planId);
    if (slot.choose && !current.some((o) => o.slot === slot.choose && o.object.id === item.id)) {
      const source = findSlot(state.process, slot.choose);
      throw invalid(`Choose one of the items in "${source?.label ?? slot.choose}"`);
    }
    if (current.some((o) => o.slot === slot.key && o.object.id === item.id)) throw conflict(`This item is already in "${slot.label}"`);
    await checkRoom(tx, actor, planId, slot);
    const { rows } = await tx.query<{ id: string }>(
      `insert into relationships (kind, from_id, to_id, slot, created_by) values ('in_plan', $1, $2, $3, $4) returning id`,
      [item.id, planId, slot.key, actor.id],
    );
    const relationshipId = rows[0]!.id;
    await audit(tx, {
      actorId: actor.id,
      action: 'plan.item_added',
      workspaceId: state.plan.workspaceId,
      resourceType: 'plan',
      resourceId: planId,
      detail: { slot: slot.key, object: item.id, relationship: relationshipId },
    });
    return { slot: slot.key, relationshipId, object: item };
  });
}

/** Creates an item from the slot's recipe and puts it in the slot. */
export async function createInSlot(
  db: Db,
  actor: Actor,
  live: Live,
  planId: string,
  input: { slot: string; title: string; marking: Marking; data?: ObjectData | undefined },
): Promise<PlanOutput> {
  // Checked first so a refused request leaves no item behind. addToSlot checks again under its lock.
  const state = await planState(db, actor, planId);
  await requireRole(db, actor, state.plan.workspaceId, 'editor');
  const slot = usableSlot(state.process, input.slot);
  if (slot.choose) throw invalid(`"${slot.label}" is filled by choosing an item that is already in the plan`);
  await checkRoom(db, actor, planId, slot);
  const base = { workspaceId: state.plan.workspaceId, title: input.title, marking: input.marking };
  const item = isArtifact(slot.type)
    ? await createArtifact(db, actor, live, { ...base, type: slot.type as ArtifactKind, template: slot.template }, {
        id: planId,
        hHour: typeof state.plan.data.hHour === 'string' ? state.plan.data.hHour : undefined,
      })
    : await createObject(db, actor, { ...base, type: slot.type, data: { ...slot.data, ...input.data } });
  return addToSlot(db, actor, planId, { slot: slot.key, objectId: item.id });
}

/** Takes an item out of a slot without deleting it. Taking it out of a slot that others choose from takes it out of those too. */
export async function removeFromSlot(db: Db, actor: Actor, planId: string, relationshipId: string): Promise<string[]> {
  return db.tx(async (tx) => {
    await tx.query('select pg_advisory_xact_lock(3)');
    const state = await planState(tx, actor, planId, true);
    await requireRole(tx, actor, state.plan.workspaceId, 'editor');
    const current = await outputs(tx, actor, planId);
    const target = current.find((o) => o.relationshipId === relationshipId);
    if (!target) throw notFound('Plan item');
    const chosen = new Set(
      state.process.steps.flatMap((s) => s.outputs).filter((s) => s.choose === target.slot).map((s) => s.key),
    );
    const removed = current.filter(
      (o) => o.relationshipId === relationshipId || (chosen.has(o.slot) && o.object.id === target.object.id),
    );
    await tx.query('update relationships set removed_at = now(), removed_by = $2 where id = any($1::uuid[])', [
      removed.map((o) => o.relationshipId),
      actor.id,
    ]);
    await audit(tx, {
      actorId: actor.id,
      action: 'plan.item_removed',
      workspaceId: state.plan.workspaceId,
      resourceType: 'plan',
      resourceId: planId,
      detail: { object: target.object.id, slots: removed.map((o) => o.slot) },
    });
    return [planId, target.object.id];
  });
}

export async function setStepStatus(db: Db, actor: Actor, planId: string, step: string, status: StepStatus): Promise<void> {
  await db.tx(async (tx) => {
    const state = await planState(tx, actor, planId, true);
    await requireRole(tx, actor, state.plan.workspaceId, 'editor');
    if (!state.process.steps.some((s) => s.key === step)) throw invalid(`The plan's process has no step "${step}"`);
    await tx.query(`update plans set step_status = step_status || jsonb_build_object($2::text, $3::text) where object_id = $1`, [
      planId,
      step,
      status,
    ]);
    await audit(tx, {
      actorId: actor.id,
      action: 'plan.step_status',
      workspaceId: state.plan.workspaceId,
      resourceType: 'plan',
      resourceId: planId,
      detail: { step, from: state.stepStatus[step] ?? 'Not started', to: status },
    });
  });
}
