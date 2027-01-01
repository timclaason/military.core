/** Scores courses of action against weighted criteria, with reasons, evidence and a range for each score. */
import {
  type Score, JUDGMENT_NOTE, MAX_EVIDENCE, MAX_OPTIONS, MAX_WEIGHT, SCALES, addCriterion, addOption, evaluate, formatHour, formatTotal,
  isArtifact, matrixParts, matrixReferences, newId, parseHour, readMatrix, removeLine, resultSummary, scoreKey, sensitivity, sensitivityText,
} from '@military/content';
import { useEffect, useMemo, useReducer, useState } from 'react';
import * as Y from 'yjs';
import type { Channel } from '@military/client';
import type { PendingComment } from './comments.ts';
import { openAt } from './focus.ts';
import { useCollaborators } from './context.tsx';
import { usePlan } from './plan.ts';
import { Mark } from './ui.tsx';

const LOCAL = Symbol('local edit');
const HIDDEN = 'A course of action you cannot see';

export function MatrixEditor({ objectId, channel, commented, onComment, focusCell }: {
  objectId: string;
  channel: Channel;
  commented: Set<string>;
  onComment: (pending: PendingComment) => void;
  focusCell: { key: string } | undefined;
}) {
  const { doc, canEdit } = channel;
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  const [undo, setUndo] = useState<Y.UndoManager>();
  useEffect(() => {
    const { criteria, options, scores, settings } = matrixParts(doc);
    const manager = new Y.UndoManager([criteria, options, scores, settings] as Y.AbstractType<any>[], { trackedOrigins: new Set([LOCAL]) });
    setUndo(manager);
    doc.on('update', bump);
    bump();
    return () => {
      doc.off('update', bump);
      manager.destroy();
    };
  }, [doc]);
  // `version` stands for the shared content, which React cannot observe.
  const m = useMemo(() => readMatrix(doc), [doc, version]);
  const plan = usePlan(useMemo(() => matrixReferences(doc), [doc, version]));
  const result = useMemo(() => evaluate(m), [m]);
  const others = useCollaborators(channel);
  const [selected, setSelected] = useState<string>();
  const [evidence, setEvidence] = useState('');
  const [evidenceAt, setEvidenceAt] = useState('');

  const edit = (work: () => void, typing = false) => {
    if (!canEdit) return;
    if (!typing) undo?.stopCapturing();
    doc.transact(work, LOCAL);
    // Typing straight afterwards starts a new undo step.
    if (!typing) undo?.stopCapturing();
  };
  const name = (option: string) => {
    const o = m.options.find((x) => x.id === option);
    return (o && plan.find(o.object)?.title) || HIDDEN;
  };
  const select = (key: string | undefined) => {
    setSelected(key);
    channel.awareness.setLocalStateField('cell', key ?? null);
  };
  useEffect(() => {
    if (focusCell) select(focusCell.key);
  }, [focusCell]);

  const setScore = (key: string, change: Partial<Score> | undefined, typing = false) =>
    edit(() => {
      const { scores } = matrixParts(doc);
      if (change === undefined) return void scores.delete(key);
      const current = readMatrix(doc).scores.get(key);
      const next = { ...(current ?? { score: Math.ceil(m.scale / 2), evidence: [] }), ...change } as Score & Record<string, unknown>;
      // A range that only repeats the score is not stored.
      if (next.low === next.score) delete next.low;
      if (next.high === next.score) delete next.high;
      if (!next.reason) delete next.reason;
      scores.set(key, next);
    }, typing);
  const setCriterion = (id: string, change: Record<string, unknown>, typing = false) =>
    edit(() => {
      const { criteria } = matrixParts(doc);
      const current = criteria.get(id);
      if (current) criteria.set(id, { ...current, ...change });
    }, typing);

  const totalOf = (option: string) => result.totals.find((t) => t.option === option)!;
  const editingIn = (key: string) => others.filter((p) => p.cell === key);
  const highlight = (key: string) => {
    const person = editingIn(key)[0];
    return person ? { boxShadow: `inset 0 0 0 2px ${person.color}` } : undefined;
  };
  const candidates = plan.objects.filter((o) => o.type === 'course_of_action' && !m.options.some((x) => x.object === o.id));
  const [criterionId, optionId] = selected?.includes(':') ? selected.split(':') : [selected, undefined];
  const criterion = m.criteria.find((c) => c.id === criterionId);
  const option = m.options.find((o) => o.id === optionId);
  const score = selected && option ? m.scores.get(selected) : undefined;
  const scale = Array.from({ length: m.scale }, (_, i) => i + 1);
  const evidenceType = plan.objects.find((o) => o.id === evidence)?.type;
  const best = m.criteria.reduce((sum, c) => sum + c.weight * m.scale, 0);
  const sensitivities = result.leader ? sensitivity(m, result) : [];
  const recommended = m.recommendation?.option;

  return (
    <div className="matrix">
      <div className="toolbar" role="toolbar" aria-label="Matrix tools">
        {canEdit && (
          <>
            <button type="button" onClick={() => edit(() => addCriterion(doc, newId(), `Criterion ${m.criteria.length + 1}`))}>Add criterion</button>
            <select
              aria-label="Add a course of action" value="" disabled={m.options.length >= MAX_OPTIONS}
              onChange={(e) => e.target.value && edit(() => addOption(doc, newId(), e.target.value))}
            >
              <option value="">{candidates.length ? 'Add a course of action…' : 'No other courses of action'}</option>
              {candidates.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
            </select>
            <button type="button" onClick={() => undo?.undo()}>Undo</button>
            <button type="button" onClick={() => undo?.redo()}>Redo</button>
          </>
        )}
        <label className="inline">
          Scale{' '}
          <select
            value={m.scale} disabled={!canEdit}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (m.scores.size > 0 && next < m.scale && !confirm(`Scores above ${next} will become ${next}. Continue?`)) return;
              edit(() => matrixParts(doc).settings.set('scale', next));
            }}
          >
            {SCALES.map((s) => <option key={s} value={s}>1 to {s}</option>)}
          </select>
        </label>
        <span className="muted">Higher is better.</span>
      </div>

      <div className="matrix-scroll">
        <table className="matrix-table">
          <caption className="muted">{JUDGMENT_NOTE}</caption>
          <thead>
            <tr>
              <th scope="col">Criterion</th>
              <th scope="col">Weight</th>
              {m.options.map((o) => (
                <th key={o.id} scope="col" className={result.leader === o.id ? 'leader' : undefined}>
                  <button type="button" className="link" disabled={!plan.find(o.object)} onClick={() => plan.select(o.object)}>{name(o.id)}</button>
                  {recommended === o.id && <span className="matrix-tag">Recommended</span>}
                  {canEdit && (
                    <button type="button" className="matrix-remove" aria-label={`Remove ${name(o.id)}`} onClick={() => edit(() => removeLine(doc, 'option', o.id))}>×</button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {m.criteria.map((c) => (
              <tr key={c.id}>
                <th scope="row" className={selected === c.id ? 'selected' : undefined} style={highlight(c.id)}>
                  <input
                    aria-label="Criterion name" value={c.name} maxLength={300} disabled={!canEdit}
                    onFocus={() => select(c.id)} onChange={(e) => setCriterion(c.id, { name: e.target.value }, true)}
                  />
                  <input
                    className="matrix-description" aria-label={`How to score ${c.name}`} placeholder="How to score it" value={c.description ?? ''} maxLength={1000}
                    disabled={!canEdit} onFocus={() => select(c.id)} onChange={(e) => setCriterion(c.id, { description: e.target.value }, true)}
                  />
                  {commented.has(c.id) && <span className="matrix-commented" title="Has comments">●</span>}
                </th>
                <td>
                  <input
                    type="number" className="matrix-weight" aria-label={`Weight of ${c.name}`} min={0} max={MAX_WEIGHT} step={0.5} value={c.weight} disabled={!canEdit}
                    onFocus={() => select(c.id)}
                    onChange={(e) => {
                      const weight = Number(e.target.value);
                      if (e.target.value !== '' && Number.isFinite(weight)) setCriterion(c.id, { weight: Math.max(0, Math.min(MAX_WEIGHT, weight)) }, true);
                    }}
                  />
                </td>
                {m.options.map((o) => {
                  const key = scoreKey(c.id, o.id);
                  const s = m.scores.get(key);
                  return (
                    <td key={o.id} className={selected === key ? 'selected' : undefined} style={highlight(key)}>
                      <div className="matrix-cell">
                        <select
                          aria-label={`${c.name} score for ${name(o.id)}`} value={s?.score ?? ''} disabled={!canEdit}
                          onFocus={() => select(key)}
                          onChange={(e) => setScore(key, e.target.value ? { score: Number(e.target.value) } : undefined)}
                        >
                          <option value="">–</option>
                          {scale.map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                        <button type="button" className="link" aria-label={`Details of ${c.name} for ${name(o.id)}`} aria-pressed={selected === key} onClick={() => select(selected === key ? undefined : key)}>
                          {s && (s.low !== s.score || s.high !== s.score) ? `${s.low}–${s.high}` : 'Details'}
                        </button>
                        {(s?.reason || (s?.evidence.length ?? 0) > 0) && <span className="matrix-has" title="Has a reason or evidence">✎</span>}
                        {commented.has(key) && <span className="matrix-commented" title="Has comments">●</span>}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {m.options.length > 0 && (
            <tfoot>
              <tr>
                <th scope="row">Weighted total</th>
                <td className="muted">of {best.toLocaleString('en-US', { maximumFractionDigits: 2 })}</td>
                {m.options.map((o) => <td key={o.id}><strong>{formatTotal(totalOf(o.id))}</strong></td>)}
              </tr>
              <tr>
                <th scope="row">Share of best possible</th>
                <td />
                {m.options.map((o) => {
                  const t = totalOf(o.id);
                  const at = (n: number) => `${best > 0 ? (n / best) * 100 : 0}%`;
                  return (
                    <td key={o.id}>
                      <div className="matrix-bar" role="img" aria-label={`${Math.round(t.percent)}%, range ${Math.round(best ? (t.low / best) * 100 : 0)}% to ${Math.round(best ? (t.high / best) * 100 : 0)}%`}>
                        <span className="matrix-fill" style={{ width: at(t.total) }} />
                        <span className="matrix-range" style={{ left: at(t.low), width: `calc(${at(t.high)} - ${at(t.low)})` }} />
                      </div>
                      {Math.round(t.percent)}%{t.missing > 0 && <span className="muted">, {t.missing} missing</span>}
                    </td>
                  );
                })}
              </tr>
              <tr>
                <th scope="row">Rank</th>
                <td />
                {m.options.map((o) => <td key={o.id}>{result.missing ? '' : totalOf(o.id).rank}</td>)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {criterion && (
        <section className="matrix-details" aria-label={option ? `${criterion.name} for ${name(option.id)}` : criterion.name}>
          <h3>{option ? `${criterion.name}: ${name(option.id)}` : criterion.name}</h3>
          {!option && (
            <>
              <p className="muted">{criterion.description || 'No scoring guidance yet.'}</p>
              <p className="actions">
                <button type="button" onClick={() => onComment({ anchor: criterion.id, quote: criterion.name, cancel: () => {} })}>Comment</button>
                {canEdit && (
                  <button type="button" onClick={() => { edit(() => removeLine(doc, 'criterion', criterion.id)); select(undefined); }}>Delete criterion</button>
                )}
              </p>
            </>
          )}
          {option && (
            <>
              {score ? (
                <div className="matrix-range-fields">
                  {(['low', 'high'] as const).map((end) => (
                    <div key={end} className="field">
                      <label htmlFor={`score-${end}`}>{end === 'low' ? 'Could be as low as' : 'Could be as high as'}</label>
                      <select
                        id={`score-${end}`} value={score[end]} disabled={!canEdit}
                        onChange={(e) => setScore(selected!, { [end]: Number(e.target.value) })}
                      >
                        {scale.filter((n) => (end === 'low' ? n <= score.score : n >= score.score)).map((n) => <option key={n} value={n}>{n}</option>)}
                      </select>
                    </div>
                  ))}
                  <p className="muted">A range shows how sure the planners are. Totals and the result take it into account.</p>
                </div>
              ) : (
                <p className="muted">Not scored yet.</p>
              )}
              <div className="field">
                <label htmlFor="score-reason">Reason</label>
                <textarea
                  id="score-reason" rows={3} maxLength={2000} disabled={!canEdit || !score} placeholder={score ? 'Why this score?' : 'Choose a score first'}
                  value={score?.reason ?? ''} onChange={(e) => setScore(selected!, { reason: e.target.value }, true)}
                />
              </div>
              <h4>Evidence</h4>
              {score && score.evidence.length === 0 && <p className="muted">None yet. Link the plan items this score rests on.</p>}
              <ul className="rows">
                {score?.evidence.map((e, i) => {
                  const item = plan.find(e.object);
                  return (
                    <li key={`${e.object}-${i}`}>
                      {item ? (
                        <button type="button" className="link" onClick={() => (e.at !== undefined ? openAt(plan.select, e.object, e.at) : plan.select(e.object))}>
                          {item.title}{e.at !== undefined ? ` at ${formatHour(e.at)}` : ''}
                        </button>
                      ) : <span className="muted">{item === null ? 'An item you cannot see' : 'Loading…'}</span>}
                      {item && <Mark marking={item.marking} />}
                      {canEdit && (
                        <button type="button" aria-label="Remove evidence" onClick={() => setScore(selected!, { evidence: score.evidence.filter((_, j) => j !== i) })}>Remove</button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {canEdit && score && score.evidence.length < MAX_EVIDENCE && (
                <form
                  className="add-link"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!evidence) return;
                    const at = evidenceType === 'course_of_action' && evidenceAt ? parseHour(evidenceAt) : undefined;
                    setScore(selected!, { evidence: [...score.evidence, { object: evidence, ...(at !== undefined && { at }) }] });
                    setEvidence('');
                    setEvidenceAt('');
                  }}
                >
                  <select aria-label="Evidence" value={evidence} onChange={(e) => setEvidence(e.target.value)}>
                    <option value="">Link a plan item…</option>
                    {plan.types.map((t) => {
                      const items = plan.objects.filter((o) => o.type === t.key && o.id !== objectId && (!isArtifact(t.key) || t.key === 'course_of_action'));
                      return items.length > 0 && (
                        <optgroup key={t.key} label={t.label}>
                          {items.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                        </optgroup>
                      );
                    })}
                  </select>
                  {evidenceType === 'course_of_action' && (
                    <input
                      aria-label="Moment in the playback" placeholder="At, such as H+2:00" className="coa-time" value={evidenceAt}
                      aria-invalid={evidenceAt !== '' && parseHour(evidenceAt) === undefined} onChange={(e) => setEvidenceAt(e.target.value)}
                    />
                  )}
                  <button disabled={!evidence || (evidenceAt !== '' && parseHour(evidenceAt) === undefined)}>Link</button>
                </form>
              )}
              <p className="actions">
                <button type="button" onClick={() => onComment({ anchor: selected!, quote: `${criterion.name}: ${name(option.id)}`, cancel: () => {} })}>Comment</button>
              </p>
            </>
          )}
        </section>
      )}

      <section className="matrix-result" aria-label="Result">
        <h3>Result</h3>
        <p>{resultSummary(m, result, name)}</p>
        {sensitivities.length > 0 && (
          <>
            <h4>Sensitivity to weights</h4>
            <ul>{sensitivities.map((s) => <li key={s.criterion}>{sensitivityText(m, s, name)}</li>)}</ul>
          </>
        )}
        <h4>Recommendation</h4>
        <div className="field">
          <label htmlFor="recommendation">Recommended course of action</label>
          <select
            id="recommendation" value={recommended ?? ''} disabled={!canEdit}
            onChange={(e) => edit(() => (e.target.value ? matrixParts(doc).settings.set('recommendation', e.target.value) : matrixParts(doc).settings.delete('recommendation')))}
          >
            <option value="">None yet</option>
            {m.options.map((o) => <option key={o.id} value={o.id}>{name(o.id)}</option>)}
          </select>
        </div>
        {recommended && result.leader && recommended !== result.leader && (
          <p className="warning">This is not the course of action with the highest total. Say why in the rationale.</p>
        )}
        <div className="field">
          <label htmlFor="rationale">Rationale</label>
          <textarea
            id="rationale" rows={3} maxLength={4000} disabled={!canEdit} value={(matrixParts(doc).settings.get('rationale') as string) ?? ''}
            onChange={(e) => edit(() => matrixParts(doc).settings.set('rationale', e.target.value), true)}
          />
        </div>
      </section>
    </div>
  );
}
