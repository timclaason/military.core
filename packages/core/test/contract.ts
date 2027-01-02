/**
 * Compile-time check that the server returns what @military/api says it does. `npm run typecheck` fails when a
 * service gains, loses or changes a field the contract does not describe, or the contract describes one the
 * service does not return. Nothing here runs.
 */
import type * as Api from '@military/api';
import type { Wire } from '@military/api';
import type { ObjectType } from '@military/domain';
import type { Actor } from '../src/access.ts';
import type * as admin from '../src/admin.ts';
import type * as artifacts from '../src/artifacts.ts';
import type * as audit from '../src/audit.ts';
import type * as auditlog from '../src/auditlog.ts';
import type * as comments from '../src/comments.ts';
import type * as objects from '../src/objects.ts';
import type * as plans from '../src/plans.ts';
import type * as processes from '../src/processes.ts';
import type * as relationships from '../src/relationships.ts';
import type * as reviews from '../src/reviews.ts';
import type * as sharing from '../src/sharing.ts';
import type * as workspaces from '../src/workspaces.ts';

type Returns<F extends (...args: never[]) => unknown> = Wire<Awaited<ReturnType<F>>>;

/**
 * Fails where the server returns a field of another type than the contract says, or where the two disagree on
 * which fields there are, at any depth. The error lists each disagreement as a path, such as
 * `[].object.createdAt is not in the contract`.
 */
type Exact<Contract, Server extends Contract & ([Diff<Contract, Server>] extends [never] ? unknown : { problems: Diff<Contract, Server> })> =
  Server;

type Keys<T> = T extends unknown ? keyof T & string : never;
type Prop<T, K extends string> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;
type Diff<C, S, Path extends string = ''> = C extends readonly (infer U)[]
  ? S extends readonly (infer V)[]
    ? Diff<U, V, `${Path}[]`>
    : never
  : C extends object
    ? S extends object
      ?
          | `${Path}.${Exclude<Keys<S>, Keys<C>>} is not in the contract`
          | `${Path}.${Exclude<Keys<C>, Keys<S>>} is not returned by the server`
          | { [K in Keys<C> & Keys<S>]: Diff<Prop<C, K>, Prop<S, K>, `${Path}.${K}`> }[Keys<C> & Keys<S>]
      : never
    : never;

export type Checked = [
  Exact<Api.Me, Wire<Actor>>,
  Exact<Api.User[], Returns<typeof workspaces.listUsers>>,
  Exact<Api.AdminPerson[], Returns<typeof admin.listPeople>>,
  Exact<Api.UserName[], Returns<typeof admin.directory>>,
  Exact<Api.Caveat[], Returns<typeof admin.listCaveats>>,
  Exact<Api.Caveat, Returns<typeof admin.addCaveat>>,
  Exact<number, Returns<typeof admin.endSessions>>,
  Exact<Api.Workspace[], Returns<typeof workspaces.listWorkspaces>>,
  Exact<Api.Workspace, Returns<typeof workspaces.createWorkspace>>,
  Exact<Api.AdminWorkspace[], Returns<typeof workspaces.adminWorkspaces>>,
  Exact<Api.Member[], Returns<typeof workspaces.listMembers>>,
  Exact<ObjectType[], Returns<typeof workspaces.listTypes>>,
  Exact<ObjectType, Returns<typeof workspaces.saveType>>,
  Exact<Api.AvailableProcess[], Returns<typeof processes.listProcesses>>,
  Exact<Api.AvailableProcess, Returns<typeof processes.saveProcess>>,
  Exact<Api.AuditPage, Returns<typeof auditlog.readAudit>>,
  Exact<Api.WorkspaceAuditEvent[], Returns<typeof audit.listAudit>>,
  Exact<string[], Returns<typeof auditlog.auditActions>>,
  Exact<Api.AuditVerification, Returns<typeof audit.verifyAudit>>,
  Exact<Api.PlanObject[], Returns<typeof objects.listObjects>>,
  Exact<Api.PlanObject, Returns<typeof objects.getObject>>,
  Exact<Api.PlanObject, Returns<typeof objects.createObject>>,
  Exact<Api.PlanObject, Returns<typeof objects.updateObject>>,
  Exact<Api.PlanObject, Returns<typeof objects.restoreRevision>>,
  Exact<Api.Revision[], Returns<typeof objects.listRevisions>>,
  Exact<Api.PlanSummary[], Returns<typeof plans.listPlans>>,
  Exact<Api.PlanView, Returns<typeof plans.getPlan>>,
  Exact<Api.PlanOutput, Returns<typeof plans.addToPlan>>,
  Exact<Api.PlanOutput, Returns<typeof plans.createInPlan>>,
  Exact<Api.ActionResult, Returns<typeof plans.runAction>>,
  Exact<Api.PlanPerson[], Returns<typeof reviews.listPeople>>,
  Exact<Api.Review[], Returns<typeof reviews.listReviews>>,
  Exact<Api.Review, Returns<typeof reviews.submit>>,
  Exact<Api.Review, Returns<typeof reviews.setOpinion>>,
  Exact<Api.Review, Returns<typeof reviews.decide>>,
  Exact<Api.Review, Returns<typeof reviews.withdraw>>,
  Exact<Api.ReviewChanges, Returns<typeof reviews.reviewChanges>>,
  Exact<Api.Waiting[], Returns<typeof reviews.waiting>>,
  Exact<Api.Related[], Returns<typeof relationships.listRelationships>>,
  Exact<Api.Impact, Returns<typeof relationships.analyzeImpact>>,
  Exact<Api.Relationship, Returns<typeof relationships.createRelationship>>,
  Exact<Api.PlanObject, Returns<typeof artifacts.createArtifact>>,
  Exact<Api.Version[], Returns<typeof artifacts.listVersions>>,
  Exact<Api.VersionText, Returns<typeof artifacts.versionText>>,
  Exact<Api.Comment[], Returns<typeof comments.listComments>>,
  Exact<Api.Notification[], Returns<typeof comments.listInbox>>,
  Exact<Api.PlanSharing, Returns<typeof sharing.getSharing>>,
  Exact<Api.ShareCandidates, Returns<typeof sharing.shareCandidates>>,
  Exact<Api.Group[], Returns<typeof sharing.listGroups>>,
  Exact<Api.Group, Returns<typeof sharing.createGroup>>,
];
