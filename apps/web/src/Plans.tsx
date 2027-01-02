import { isArtifact } from '@military/content';
import {
  type Marking,
  type ObjectData,
  type ObjectType,
  type SlotDef,
  type StepAction,
  type StepDef,
  type StepStatus,
  STEP_STATUSES,
  findSlot,
} from '@military/domain';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  type Me, type PlanPerson, type PlanObject, type PlanOutput, type PlanView, type Review, type Workspace,
  call, routes, useLoad,
} from './api.ts';
import { Fields, Mark, MarkingInput, UnitSymbol, useLive, useVocabulary } from '@military/react';
import { CreateObject, Detail, issueMap } from './Detail.tsx';
import { ApprovalBadge, BaselineLine, PeoplePanel, ReviewPanel, approvalOf, rolesOf } from './Review.tsx';
import type { Route } from './route.ts';
import { SharingPanel } from './Sharing.tsx';

interface Shared {
  me: Me;
  workspace: Workspace;
  types: ObjectType[];
  objects: PlanObject[];
  onChanged: () => void;
}

/** Reloads when anything changes, as other pages do. */
function useReloadOnChange(reload: () => void) {
  const live = useLive();
  useEffect(() => live.subscribe((e) => { if (e.t === 'changed') reload(); }), [live, reload]);
}

const NO_REVIEWS: Review[] = [];
const typeLabel = (types: ObjectType[], key: string) => types.find((t) => t.key === key)?.label ?? key;

/** The step to show when none is named: the first in progress, otherwise the first not done. */
function currentStep<S extends { key: string; status: StepStatus }>(steps: S[]): S | undefined {
  return steps.find((s) => s.status === 'In progress') ?? steps.find((s) => s.status !== 'Done') ?? steps.at(-1);
}

/** Each item in the plan once, with the slots it fills. */
function contentsOf(view: PlanView): { object: PlanObject; slots: string[] }[] {
  const byId = new Map<string, { object: PlanObject; slots: string[] }>();
  for (const o of view.outputs) {
    const entry = byId.get(o.object.id) ?? { object: o.object, slots: [] };
    if (o.slot !== null) entry.slots.push(o.slot);
    byId.set(o.object.id, entry);
  }
  return [...byId.values()];
}

const STATUS_ICON: Record<StepStatus, string> = { 'Not started': '○', 'In progress': '◐', Done: '●' };
function StepMark({ status }: { status: StepStatus }) {
  return <span className={`step-mark step-${status.toLowerCase().replace(' ', '-')}`} aria-hidden="true">{STATUS_ICON[status]}</span>;
}

export function Crumbs({ items }: { items: { label: string; onClick?: () => void }[] }) {
  return (
    <nav aria-label="Breadcrumb" className="crumbs">
      <ol>
        {items.map((c, i) => (
          <li key={i}>
            {c.onClick && i < items.length - 1
              ? <button type="button" className="link" onClick={c.onClick}>{c.label}</button>
              : <span aria-current={i === items.length - 1 ? 'page' : undefined}>{c.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function PlansPage({ me, workspace, types, count, onOpen, onBrowse }: {
  me: Me;
  workspace: Workspace;
  types: ObjectType[];
  count: number;
  onOpen: (plan: string) => void;
  onBrowse: () => void;
}) {
  const list = useLoad(() => call(routes.plans, { query: { workspaceId: workspace.id } }), [workspace.id]);
  useReloadOnChange(list.reload);
  const [creating, setCreating] = useState(false);
  // Someone with only a shared plan here, and no role in the workspace, cannot start plans in it.
  const canEdit = workspace.role === 'editor' || workspace.role === 'admin';

  return (
    <div className="page-wide">
      <header className="page-head">
        <h2>Plans</h2>
        {canEdit && !creating && <button className="primary" onClick={() => setCreating(true)}>New plan</button>}
      </header>
      {creating && <NewPlan me={me} workspace={workspace} types={types} onCreated={onOpen} onCancel={() => setCreating(false)} />}
      {list.error && <p className="error" role="alert">{list.error}</p>}
      {!list.data && !list.error && <p>Loading…</p>}
      {list.data?.length === 0 && !creating && (
        <p className="muted">
          No plans in this workspace yet. A plan follows a planning process step by step and keeps what each step produces.
        </p>
      )}
      <ul className="plan-list">
        {list.data?.map(({ plan, approval, process, steps }) => {
          const current = currentStep(steps);
          const done = steps.filter((s) => s.status === 'Done').length;
          return (
            <li key={plan.id}>
              <button type="button" className="plan-card" onClick={() => onOpen(plan.id)}>
                <span className="plan-card-head">
                  <strong>{plan.title}</strong>
                  <Mark marking={plan.marking} />
                </span>
                <span className="muted">
                  {String(plan.data.kind ?? 'Plan')} · {process.label}
                </span>
                <span>{approval === 'draft' ? <span className="muted">Not submitted for approval</span> : <ApprovalBadge state={approval} />}</span>
                <span className="step-bar" aria-hidden="true">
                  {steps.map((s) => <span key={s.key} className={`step-${s.status.toLowerCase().replace(' ', '-')}`} title={`${s.label}: ${s.status}`} />)}
                </span>
                <span>
                  {done === steps.length ? 'All steps done' : `Step ${steps.indexOf(current!) + 1} of ${steps.length}: ${current?.label}`}
                  <span className="muted"> · {done} done</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p>
        <button type="button" className="link" onClick={onBrowse}>Browse all {count} items in this workspace</button>
      </p>
    </div>
  );
}

function NewPlan({ me, workspace, types, onCreated, onCancel }: {
  me: Me;
  workspace: Workspace;
  types: ObjectType[];
  onCreated: (plan: string) => void;
  onCancel: () => void;
}) {
  const processes = useLoad(
    () => call(routes.processes, { params: { id: workspace.id } }),
    [workspace.id],
  );
  const kinds = types.find((t) => t.key === 'plan')?.fields.find((f) => f.key === 'kind')?.options ?? [];
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState(kinds[0] ?? '');
  const vocabulary = useVocabulary();
  const [processKey, setProcessKey] = useState(vocabulary.defaultProcess);
  const [marking, setMarking] = useState<Marking>(vocabulary.lowestMarking);
  const [sharing, setSharing] = useState<'private' | 'workspace'>('private');
  const [error, setError] = useState('');
  const process = processes.data?.find((p) => p.key === processKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      const created = await call(routes.createObject, {
        body: { workspaceId: workspace.id, type: 'plan', title, data: { kind }, marking, process: processKey, sharing },
      });
      onCreated(created.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <form className="panel" onSubmit={submit} aria-labelledby="new-plan">
      <h3 id="new-plan">New plan</h3>
      <div className="field">
        <label htmlFor="plan-title">Title</label>
        <input id="plan-title" required autoFocus value={title} placeholder="For example, OPLAN Ironbridge" onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="plan-kind">Kind</label>
        <select id="plan-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          {kinds.map((k) => <option key={k}>{k}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="plan-process">Planning process</label>
        <select id="plan-process" value={processKey} onChange={(e) => setProcessKey(e.target.value)}>
          {(processes.data ?? []).map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </select>
        {process && (
          <p className="muted">
            {process.description} Steps: {process.steps.filter((s) => !s.retired).map((s) => s.label).join(', ')}.
          </p>
        )}
      </div>
      <MarkingInput value={marking} onChange={setMarking} holder={me} />
      <fieldset className="field">
        <legend>Who can see it</legend>
        <label className="inline">
          <input type="radio" name="plan-sharing" checked={sharing === 'private'} onChange={() => setSharing('private')} /> Only me, until I share it
        </label>
        <label className="inline">
          <input type="radio" name="plan-sharing" checked={sharing === 'workspace'} onChange={() => setSharing('workspace')} /> Everyone in {workspace.name}, each at their role there
        </label>
      </fieldset>
      {(error || processes.error) && <p className="error" role="alert">{error || processes.error}</p>}
      <p className="actions">
        <button className="primary">Create plan</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </p>
    </form>
  );
}

export function PlanHome(props: Shared & {
  planId: string;
  step: string | undefined;
  item: string | undefined;
  go: (route: Route, replace?: boolean) => void;
  onMarking: (m: Marking) => void;
}) {
  const { planId, step, item, go, onMarking } = props;
  const vocabulary = useVocabulary();
  const view = useLoad(() => call(routes.plan, { params: { id: planId } }), [planId]);
  const people = useLoad(() => call(routes.planPeople, { params: { id: planId } }), [planId]);
  const reviewList = useLoad(() => call(routes.reviews, { params: { id: planId } }), [planId]);
  const sharing = useLoad(() => call(routes.sharing, { params: { id: planId } }), [planId]);
  useReloadOnChange(sharing.reload);
  useReloadOnChange(view.reload);
  useReloadOnChange(people.reload);
  useReloadOnChange(reviewList.reload);
  const data = view.data;
  const reviews = reviewList.data ?? NO_REVIEWS;
  // An item's page shows its detail, its reviews, and what changed since approval, which may include deleted items.
  const [detailMarking, setDetailMarking] = useState<Marking>();
  const [changeMarkings, setChangeMarkings] = useState<Marking[]>([]);
  useEffect(() => {
    if (data && !item) {
      onMarking(vocabulary.combineMarkings([data.plan.marking, ...data.outputs.map((o) => o.object.marking), ...reviews.map((r) => r.marking)]));
    } else if (item && detailMarking) {
      const own = reviews.filter((r) => r.objectId === item).map((r) => r.marking);
      onMarking(vocabulary.combineMarkings([detailMarking, ...own, ...changeMarkings]));
    }
  }, [data, item, reviews, onMarking, detailMarking, changeMarkings, vocabulary]);

  if (view.error && !data) return <p className="error notice" role="alert">{view.error}</p>;
  if (!data || !sharing.data) return <p className="notice">Loading…</p>;
  // Inside a plan, what someone may do follows the plan's sharing rather than their role in the workspace.
  const inPlan = { ...props, workspace: { ...props.workspace, role: sharing.data.role } };
  const status = new Map(data.steps.map((s) => [s.key, s.status]));
  const steps = data.process.steps.filter((s) => !s.retired).map((s) => ({ ...s, status: status.get(s.key) ?? 'Not started' as StepStatus }));
  // Without a step named in the address, the page shows what is in the plan.
  const current = steps.find((s) => s.key === step);
  const suggested = currentStep(steps);
  const toStep = (key: string) => go({ page: 'plan', plan: planId, step: key });
  const toContents = () => go({ page: 'plan', plan: planId });
  const open = (id: string) => go({ page: 'plan', plan: planId, step: current?.key, item: id });
  const reload = () => { view.reload(); people.reload(); reviewList.reload(); sharing.reload(); props.onChanged(); };
  const team = people.data ?? [];
  const approvalSlots = new Set(data.process.steps.flatMap((s) => s.outputs).filter((o) => o.approval).map((o) => o.key));
  const planApproval = approvalOf(reviews, planId);
  const crumbs = [
    { label: 'Plans', onClick: () => go({ page: 'plans' }) },
    { label: data.plan.title, onClick: toContents },
    ...(current ? [{ label: `${steps.indexOf(current) + 1}. ${current.label}`, onClick: () => toStep(current.key) }] : []),
  ];

  if (item) {
    const title = item === planId ? 'Plan details' : (data.outputs.find((o) => o.object.id === item)?.object.title ?? props.objects.find((o) => o.id === item)?.title ?? 'Item');
    return (
      <div className="detail detail-wide">
        <Crumbs items={[...crumbs, { label: title }]} />
        {(item === planId || data.outputs.some((o) => o.object.id === item)) && (
          <ReviewPanel
            planId={planId}
            objectId={item}
            me={props.me}
            workspace={inPlan.workspace}
            people={team}
            reviews={reviews}
            needsApproval={item === planId || data.outputs.some((o) => o.object.id === item && o.slot !== null && approvalSlots.has(o.slot))}
            types={props.types}
            onChanged={reload}
            onOpen={open}
            onMarkings={setChangeMarkings}
          />
        )}
        <Detail
          key={item}
          {...inPlan}
          id={item}
          onMarking={setDetailMarking}
          onSelect={open}
          onChanged={reload}
          onClose={() => (current ? toStep(current.key) : toContents())}
        />
      </div>
    );
  }

  const hHour = typeof data.plan.data.hHour === 'string' ? data.plan.data.hHour : undefined;
  const hHourLabel = props.types.find((t) => t.key === 'plan')?.fields.find((f) => f.key === 'hHour')?.label ?? 'H-hour';
  return (
    <div className="plan-home">
      <Crumbs items={current ? crumbs : [crumbs[0]!, { label: data.plan.title }]} />
      <header className="plan-head">
        <div>
          <h2>{data.plan.title} <Mark marking={data.plan.marking} /> <ApprovalBadge state={planApproval.state} changed={planApproval.review?.changed} /></h2>
          <p className="muted">
            {String(data.plan.data.kind ?? 'Plan')} · {data.process.label}
            {hHour && <> · {hHourLabel} {vocabulary.formatDateTime(hHour)}</>}
          </p>
          <BaselineLine review={planApproval.state === 'approved' ? planApproval.review : undefined} onOpen={() => open(planId)} />
        </div>
        <button type="button" onClick={() => open(planId)}>Plan details and approval</button>
      </header>
      <SharingPanel sharing={sharing.data} me={props.me} onChanged={reload} />
      <PeoplePanel planId={planId} workspace={inPlan.workspace} me={props.me} people={team} onChanged={reload} />
      <div className="plan-body">
        <div className="plan-nav">
          <nav aria-label="Plan" className="steps">
            <button type="button" aria-current={!current ? 'page' : undefined} onClick={toContents}>
              <span className="step-mark" aria-hidden="true">▤</span>
              <span className="step-name">In this plan <span className="muted">({contentsOf(data).length})</span></span>
            </button>
          </nav>
          <nav aria-label="Planning steps" className="steps">
            <h4>{data.process.label}</h4>
            <ol>
              {steps.map((s, i) => (
                <li key={s.key}>
                  <button type="button" aria-current={s.key === current?.key ? 'step' : undefined} onClick={() => toStep(s.key)}>
                    <StepMark status={s.status} />
                    <span className="step-name">{i + 1}. {s.label}</span>
                    <span className="visually-hidden">, {s.status}</span>
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        </div>
        {current
          ? <StepView key={current.key} {...inPlan} view={data} step={current} steps={steps} open={open} toStep={toStep} reload={reload} people={team} reviews={reviews} />
          : <ContentsView {...inPlan} view={data} steps={steps} suggested={suggested} open={open} toStep={toStep} reload={reload} reviews={reviews} />}
      </div>
    </div>
  );
}

function StepView({ view, step, steps, open, toStep, reload, people, reviews, ...shared }: Shared & {
  view: PlanView;
  step: StepDef & { status: StepStatus };
  steps: (StepDef & { status: StepStatus })[];
  open: (id: string) => void;
  toStep: (key: string) => void;
  reload: () => void;
  people: PlanPerson[];
  reviews: Review[];
}) {
  const canEdit = shared.workspace.role !== 'viewer';
  const [error, setError] = useState('');
  const [active, setActive] = useState<string>();
  const index = steps.indexOf(step);
  const next = steps[index + 1];
  const inSlot = (key: string) => view.outputs.filter((o) => o.slot === key);
  const slots = step.outputs.filter((s) => !s.retired);

  const setStatus = (status: StepStatus) =>
    call(routes.setStepStatus, { params: { id: view.plan.id, step: step.key }, body: { status } }).then(() => { setError(''); reload(); }, (e: Error) => setError(e.message));
  const started = () => { if (step.status === 'Not started') void setStatus('In progress'); };

  const actions = (step.actions ?? []).map((def) => ({ def, state: view.actions.find((a) => a.step === step.key && a.key === def.key) }));
  const slotLabel = (key: string) => findSlot(view.process, key)?.label ?? key;
  const titleOf = (id: string | null | undefined) => view.outputs.find((o) => o.object.id === id)?.object.title;
  const run = (action: StepAction) =>
    call(routes.runAction, { params: { id: view.plan.id, step: step.key, action: action.key } }).then(
      (result) => { setError(''); started(); reload(); open(result.matrix); },
      (e: Error) => setError(e.message),
    );
  const ready = actions.find((a) => a.state?.matrix && a.state.pending > 0);
  const compared = actions.find((a) => a.state?.matrix && a.state.pending === 0);

  // One suggestion, so the page always says what to do next.
  const mine = rolesOf(people, shared.me);
  const awaiting = slots.flatMap((s) => inSlot(s.key)).find((o) => {
    const r = approvalOf(reviews, o.object.id).review;
    return r?.state === 'in_review' && r.approver.id === shared.me.id;
  });
  const unapproved = slots.filter((s) => s.approval).flatMap((s) => inSlot(s.key).map((o) => ({ ...o, slotKey: s.key }))).find((o) => {
    const { state, review } = approvalOf(reviews, o.object.id);
    return state === 'draft' || state === 'changes_requested' || state === 'revoked' || (state === 'approved' && review?.changed);
  });
  // Later work in a step waits on approval (a warning order follows the decision), so only earlier gaps come first.
  const submitFirst = !!unapproved && mine.has('owner');
  const before = submitFirst ? slots.slice(0, slots.findIndex((s) => s.key === unapproved.slotKey)) : slots;
  const missing = before.find((s) => inSlot(s.key).length === 0);
  let suggestion: ReactNode;
  if (awaiting) {
    suggestion = <>Next: <button type="button" className="primary" onClick={() => open(awaiting.object.id)}>Decide on {awaiting.object.title}</button></>;
  } else if (canEdit && ready) {
    suggestion = <>Next: <button type="button" className="primary" onClick={() => void run(ready.def)}>{ready.def.label}</button></>;
  } else if (canEdit && missing) {
    const source = missing.choose ? inSlot(missing.choose) : undefined;
    suggestion = source && source.length === 0
      ? <>Next: add {findSlot(view.process, missing.choose!)?.label.toLowerCase()} before choosing {missing.label.toLowerCase()}.</>
      : <>Next: <button type="button" className="primary" onClick={() => setActive(missing.key)}>{missing.choose ? `Choose ${missing.label.toLowerCase()}` : actionLabel(missing, shared.types)}</button></>;
  } else if (canEdit && mine.has('owner') && unapproved) {
    suggestion = <>Next: <button type="button" className="primary" onClick={() => open(unapproved.object.id)}>Submit {unapproved.object.title} for approval</button></>;
  } else if (canEdit && step.status !== 'Done') {
    const lead = compared
      ? <span>Score them in <button type="button" className="link" onClick={() => open(compared.state!.matrix!)}>{titleOf(compared.state!.matrix) ?? slotLabel(compared.def.matrix)}</button>, then</span>
      : <span>{slots.length > 0 ? 'Everything this step produces is in place.' : 'Work on the items below, then'}</span>;
    suggestion = <>{lead} <button type="button" className="primary" onClick={() => void setStatus('Done')}>Mark step done</button></>;
  } else if (next) {
    suggestion = <>Next: <button type="button" className="primary" onClick={() => toStep(next.key)}>Go to step {index + 2}: {next.label}</button></>;
  } else {
    suggestion = <>This is the last step.</>;
  }

  return (
    <section className="step" aria-labelledby="step-title">
      <header className="step-head">
        <div>
          <h3 id="step-title">{index + 1}. {step.label}</h3>
          {step.purpose && <p className="muted">{step.purpose}</p>}
        </div>
        {canEdit ? (
          <label className="inline">
            Status
            <select value={step.status} onChange={(e) => void setStatus(e.target.value as StepStatus)}>
              {STEP_STATUSES.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
        ) : <span>{step.status}</span>}
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      <p className="next" role="status">{suggestion}</p>

      {actions.length > 0 && (
        <>
          <h4>Actions</h4>
          <ul className="rows">
            {actions.map(({ def, state }) => (
              <li key={def.key}>
                <span>
                  {!state?.matrix
                    ? `Needs ${slotLabel(def.matrix).toLowerCase()}, which is created in an earlier step.`
                    : state.pending > 0
                      ? `Adds ${state.pending} of the plan's ${slotLabel(def.options).toLowerCase()} to ${titleOf(state.matrix) ?? slotLabel(def.matrix)}.`
                      : <>All of the plan's {slotLabel(def.options).toLowerCase()} are in <button type="button" className="link" onClick={() => open(state.matrix!)}>{titleOf(state.matrix) ?? slotLabel(def.matrix)}</button>.</>}
                </span>
                {canEdit && <button type="button" disabled={!state?.matrix || state.pending === 0} onClick={() => void run(def)}>{def.label}</button>}
              </li>
            ))}
          </ul>
        </>
      )}

      {slots.length > 0 && <h4>This step produces</h4>}
      <div className="slots">
        {slots.map((slot) => (
          <SlotCard
            key={slot.key}
            {...shared}
            view={view}
            slot={slot}
            items={inSlot(slot.key)}
            reviews={reviews}
            source={slot.choose ? inSlot(slot.choose) : undefined}
            active={active === slot.key}
            onActive={(on) => setActive(on ? slot.key : undefined)}
            open={open}
            reload={reload}
            onAdded={started}
          />
        ))}
      </div>

      {step.uses.length > 0 && (
        <>
          <h4>Works on</h4>
          <ul className="rows">
            {step.uses.map((key) => {
              const slot = findSlot(view.process, key);
              const from = steps.find((s) => s.outputs.some((o) => o.key === key));
              const items = inSlot(key);
              return (
                <li key={key}>
                  <span>
                    {slot?.label ?? key}:{' '}
                    {items.length === 0
                      ? <span className="muted">none yet</span>
                      : items.map((o, i) => <span key={o.relationshipId}>{i > 0 && ', '}<button type="button" className="link" onClick={() => open(o.object.id)}>{o.object.title}</button></span>)}
                  </span>
                  {from && from.key !== step.key && (
                    <button type="button" className="link muted" onClick={() => toStep(from.key)}>
                      from step {steps.indexOf(from) + 1}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

function actionLabel(slot: SlotDef, types: ObjectType[]): string {
  return slot.many ? `Add ${typeLabel(types, slot.type).toLowerCase()}` : `Create ${slot.label.toLowerCase()}`;
}

function SlotCard({ view, slot, items, reviews, source, active, onActive, open, reload, onAdded, ...shared }: Shared & {
  view: PlanView;
  slot: SlotDef;
  items: PlanOutput[];
  reviews: Review[];
  source: PlanOutput[] | undefined;
  active: boolean;
  onActive: (on: boolean) => void;
  open: (id: string) => void;
  reload: () => void;
  onAdded: () => void;
}) {
  const canEdit = shared.workspace.role !== 'viewer';
  const [error, setError] = useState('');
  const [existing, setExisting] = useState('');
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (active) card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [active]);
  const room = slot.many || items.length === 0;
  const holding = new Set(items.map((o) => o.object.id));
  // Items already in the workspace that could go here.
  const candidates = source
    ? source.map((o) => o.object).filter((o) => !holding.has(o.id))
    : shared.objects.filter((o) => o.type === slot.type && !holding.has(o.id));

  const act = (work: Promise<unknown>, after?: () => void) =>
    work.then(() => { setError(''); reload(); after?.(); }, (e: Error) => setError(e.message));
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!existing) return;
    void act(call(routes.addToPlan, { params: { id: view.plan.id }, body: { slot: slot.key, objectId: existing } }), () => { setExisting(''); onAdded(); });
  };

  return (
    <section ref={card} className={`slot${active ? ' slot-active' : ''}`} aria-labelledby={`slot-${slot.key}`}>
      <h5 id={`slot-${slot.key}`}>
        {slot.label}
        <span className="muted"> · {slot.choose ? 'chosen from the plan' : typeLabel(shared.types, slot.type)}{slot.many ? ', several' : ''}{slot.approval ? ', needs approval' : ''}</span>
      </h5>
      {items.length === 0 && !source?.length && <p className="muted">{slot.choose ? 'Nothing to choose from yet.' : 'Not created yet.'}</p>}
      {items.length > 0 && (
        <ul className="rows">
          {items.map((o) => (
            <li key={o.relationshipId}>
              <span><button type="button" className="link" onClick={() => open(o.object.id)}>{o.object.title}</button></span>
              <ApprovalBadge state={approvalOf(reviews, o.object.id).state} changed={approvalOf(reviews, o.object.id).review?.changed} />
              <Mark marking={o.object.marking} />
              {canEdit && (
                <button type="button" className="link quiet" aria-label={`Take ${o.object.title} out of ${slot.label}`} onClick={() => void act(call(routes.removeFromSlot, { params: { id: view.plan.id, relationshipId: o.relationshipId } }))}>
                  {slot.choose ? 'Unselect' : 'Take out'}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && room && !slot.choose && (
        active
          ? <CreateInSlot {...shared} view={view} slot={slot} count={items.length} onDone={(created) => { onActive(false); reload(); onAdded(); if (created && isArtifact(slot.type)) open(created); }} onCancel={() => onActive(false)} />
          : <p className="actions"><button type="button" onClick={() => onActive(true)}>{actionLabel(slot, shared.types)}</button></p>
      )}
      {canEdit && room && candidates.length > 0 && (
        <form className="add-link" onSubmit={add}>
          <select aria-label={`${slot.choose ? 'Choose' : 'Add an existing item to'} ${slot.label}`} value={existing} onChange={(e) => setExisting(e.target.value)}>
            <option value="">{slot.choose ? 'Choose…' : 'Or add an existing one…'}</option>
            {candidates.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
          </select>
          <button className={slot.choose && active ? 'primary' : undefined} disabled={!existing}>{slot.choose ? 'Select' : 'Add'}</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

function CreateInSlot({ me, types, view, slot, count, onDone, onCancel }: Shared & {
  view: PlanView;
  slot: SlotDef;
  count: number;
  onDone: (created?: string) => void;
  onCancel: () => void;
}) {
  const artifact = isArtifact(slot.type);
  const label = typeLabel(types, slot.type);
  const [title, setTitle] = useState(!slot.many ? slot.label : artifact ? `${label} ${count + 1}` : '');
  const [marking, setMarking] = useState<Marking>(view.plan.marking);
  const [data, setData] = useState<ObjectData>(slot.data ?? {});
  const [error, setError] = useState<unknown>();
  // Only what is needed to create it; the rest is filled in on the item itself.
  const required = artifact ? [] : (types.find((t) => t.key === slot.type)?.fields ?? []).filter((f) => f.required && !f.retired);

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      const added = await call(routes.createInPlan, { params: { id: view.plan.id }, body: { slot: slot.key, title, marking, data } });
      onDone(added.object.id);
    } catch (e) {
      setError(e);
    }
  }
  return (
    <form className="create-slot" onSubmit={submit} aria-label={actionLabel(slot, types)}>
      <div className="field">
        <label htmlFor={`new-${slot.key}`}>Title</label>
        <input id={`new-${slot.key}`} required autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <Fields fields={required} data={data} onChange={setData} errors={issueMap(error)} />
      <MarkingInput value={marking} onChange={setMarking} holder={me} />
      {error instanceof Error && <p className="error" role="alert">{error.message}</p>}
      <p className="actions">
        <button className="primary">{slot.many ? 'Add' : 'Create'}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </p>
    </form>
  );
}

/** Kinds of item offered first when adding to a plan. */
const QUICK_TYPES = ['document', 'spreadsheet', 'map', 'course_of_action', 'decision_matrix'];

/** Everything in the plan, grouped by type, with ways to create or add more. */
function ContentsView({ view, steps, suggested, open, toStep, reload, reviews, ...shared }: Shared & {
  view: PlanView;
  steps: (StepDef & { status: StepStatus })[];
  suggested: (StepDef & { status: StepStatus }) | undefined;
  open: (id: string) => void;
  toStep: (key: string) => void;
  reload: () => void;
  reviews: Review[];
}) {
  const canEdit = shared.workspace.role !== 'viewer';
  const [creating, setCreating] = useState<string>();
  const [existing, setExisting] = useState('');
  const [error, setError] = useState('');
  const contents = contentsOf(view);
  const held = new Set(contents.map((c) => c.object.id));
  const candidates = shared.objects.filter((o) => o.type !== 'plan' && !held.has(o.id));
  const types = shared.types.filter((t) => t.key !== 'plan');
  const quick = QUICK_TYPES.flatMap((key) => types.filter((t) => t.key === key));
  // Where each slot is produced, to say which step an item belongs to.
  const stepOf = (slot: string) => {
    const i = steps.findIndex((s) => s.outputs.some((o) => o.key === slot));
    return i < 0 ? undefined : { step: steps[i]!, index: i, label: findSlot(view.process, slot)?.label ?? slot };
  };
  const act = (work: Promise<unknown>, after?: () => void) =>
    work.then(() => { setError(''); reload(); after?.(); }, (e: Error) => setError(e.message));
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (existing) void act(call(routes.addToPlan, { params: { id: view.plan.id }, body: { objectId: existing } }), () => setExisting(''));
  };

  return (
    <section className="step contents" aria-labelledby="contents-title">
      <header className="step-head">
        <div>
          <h3 id="contents-title">In this plan</h3>
          <p className="muted">Everything the plan holds: its documents, spreadsheets, maps, courses of action and other items.</p>
        </div>
      </header>
      {suggested && (
        <p className="next" role="status">
          Planning: <button type="button" className="link" onClick={() => toStep(suggested.key)}>step {steps.indexOf(suggested) + 1}, {suggested.label}</button>
          <span className="muted"> · {suggested.status}</span>
        </p>
      )}
      {canEdit && (
        <div className="contents-tools">
          <div className="actions" role="group" aria-label="Create in this plan">
            {quick.map((t) => (
              <button key={t.key} type="button" aria-pressed={creating === t.key} onClick={() => setCreating(creating === t.key ? undefined : t.key)}>
                New {t.label.toLowerCase()}
              </button>
            ))}
            <button type="button" aria-pressed={creating === ''} onClick={() => setCreating(creating === '' ? undefined : '')}>New other item…</button>
          </div>
          {candidates.length > 0 && (
            <form className="add-link" onSubmit={add}>
              <select aria-label="Add an existing item to the plan" value={existing} onChange={(e) => setExisting(e.target.value)}>
                <option value="">Add an existing item…</option>
                {types.map((t) => {
                  const of = candidates.filter((o) => o.type === t.key);
                  return of.length > 0 && (
                    <optgroup key={t.key} label={t.label}>
                      {of.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                    </optgroup>
                  );
                })}
              </select>
              <button disabled={!existing}>Add</button>
            </form>
          )}
        </div>
      )}
      {creating !== undefined && (
        <div className="panel">
          <CreateObject
            key={creating}
            {...shared}
            planId={view.plan.id}
            initialType={creating || undefined}
            defaultMarking={view.plan.marking}
            onSelect={(id) => { setCreating(undefined); reload(); open(id); }}
            onCancel={() => setCreating(undefined)}
          />
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}

      {contents.length === 0 && (
        <p className="muted">
          Nothing in this plan yet. Create a document, spreadsheet or map above, or work through the planning steps on the left: each step says what it produces.
        </p>
      )}
      {types.map((type) => {
        const group = contents.filter((c) => c.object.type === type.key);
        return group.length > 0 && (
          <section key={type.key} aria-labelledby={`contents-${type.key}`}>
            <h4 id={`contents-${type.key}`}>{type.label} <span className="muted">({group.length})</span></h4>
            <ul className="rows">
              {group.map(({ object, slots }) => {
                const approval = approvalOf(reviews, object.id);
                return (
                  <li key={object.id}>
                    <span>
                      <UnitSymbol code={object.data.sidc} />
                      <button type="button" className="link" onClick={() => open(object.id)}>{object.title}</button>
                      {slots.map((slot) => {
                        const at = stepOf(slot);
                        return at && (
                          <button key={slot} type="button" className="link muted fills" onClick={() => toStep(at.step.key)}>
                            {at.label}, step {at.index + 1}
                          </button>
                        );
                      })}
                    </span>
                    {approval.state !== 'draft' && <ApprovalBadge state={approval.state} changed={approval.review?.changed} />}
                    <Mark marking={object.marking} />
                    {canEdit && (
                      <button type="button" className="link quiet" aria-label={`Take ${object.title} out of the plan`}
                        onClick={() => void act(call(routes.removeFromPlan, { params: { id: view.plan.id, objectId: object.id } }))}>
                        Take out
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
