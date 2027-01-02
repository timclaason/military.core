# Design: sign-in and administration

Status: approved, with the proposed answers to every question (see Decisions). All three stages are built; see the build order.

## Problem

The app cannot be deployed for real use yet.

- **Sign-in:** the server accepts OpenID Connect bearer tokens, but the web app cannot get one. It offers only development sign-in, where anyone picks any user from a list. Since approvals record who decided, development sign-in also means anyone can approve as the commander.
- **Administration:** granting a clearance, adding someone to a workspace or reading the audit log needs the API. A deployment's administrators should not need curl to do their job.

## Summary

- **Sign-in goes through the organization's identity provider**, using OpenID Connect. Smart cards (CAC or PIV), multifactor authentication and password rules stay with the identity provider, as they do today.
- **The server runs the sign-in and keeps the session.** The browser gets a session cookie it cannot read and never sees a token. The server also serves the web app, so the app and the API share one address.
- **Access stays in this database.** Signing in proves who someone is. Their clearance, caveats and workspace roles come from the app's administrators, are read on every request, and take effect as soon as they change.
- **Administration screens** cover people and their access, workspaces and members, the list of caveats, custom types and the audit log.
- **Development sign-in stays** for local work and tests, behind a clear warning, and is still refused in production.

## Sign-in

### The flow

1. The user opens the app. With no session, they see the sign-in page. It shows the deployment's sign-in notice, if one is configured, and a "Sign in" button.
2. The server sends them to the identity provider with an authorization code request. The request uses PKCE, a `state` value and a `nonce`, all kept by the server for that attempt.
3. The identity provider signs them in, with a smart card or multifactor authentication as it requires, and returns them to `/auth/callback`.
4. The server exchanges the code for tokens, verifies the ID token (issuer, audience, signature, expiry, nonce), and finds or creates the user by `sub`. It then starts a session and sets the cookie.
5. The app opens where they were going. The return path is accepted only if it points into the app, so the sign-in cannot be used to redirect people elsewhere.

The server uses the identity provider's published discovery document, so only the issuer, client ID and client credentials need setting. The `openid-client` library handles the protocol; it is by the author of `jose`, which the server already uses.

### Why the server keeps the session

The alternative is for the browser to sign in itself and hold the tokens. Keeping them on the server is safer and simpler here:

- **Tokens never reach the page.** A cross-site scripting bug cannot steal a session cookie it cannot read.
- **Sign-out and revocation are immediate.** Ending a session on the server ends it everywhere, without waiting for a token to expire.
- **Live editing keeps working.** The WebSocket ticket is issued over the session, as it is now over a bearer token.

API clients and scripts can still send bearer tokens, as they do now. Their tokens are checked the same way, and a disabled user is refused either way.

### Sessions

- **Cookie:** `HttpOnly`, `Secure`, `SameSite=Lax`, with the `__Host-` prefix, holding a random session ID. The database stores only a hash of the ID.
- **Timeouts:** a session ends after a period without activity (default 15 minutes) and after a maximum length (default 12 hours), whichever comes first. Both are configurable. Shortly before the idle limit, the app warns "You will be signed out in 2 minutes" with a "Stay signed in" button.
- **Live edits survive a timeout:** edits already sent are saved. The editor stops accepting changes and asks the person to sign in again, then reconnects.
- **Sign-out** ends the session in the app. If the identity provider supports it, the browser is then sent to the provider's sign-out page.
- **Last sign-in:** the account menu shows when the person last signed in, so they can spot use they do not recognize.

### Protection against forged requests

- **Cross-site requests:** requests that change something must carry an `Origin` header matching the app, and a custom header the app's own code adds. The `SameSite` cookie already stops most of these; the checks cover old browsers and same-site subdomains.
- **WebSocket:** the connection is accepted only from the app's origin.
- **Security headers:** the server sends a strict content security policy (scripts only from the app itself), refuses to be shown inside a frame, and turns off content-type guessing. Map tile servers, when configured, are added to the policy automatically.

### Sign-in notice

Many deployments must show a notice and have users accept it before signing in, such as the standard US government system-use notice. `SIGN_IN_NOTICE` sets its text; when set, "Sign in" stays disabled until the user checks "I have read and accept this notice". Each acceptance is audited. It is off by default, since the wording belongs to the deployment.

### New, waiting and disabled users

- **First sign-in:** the user is created with no clearance and no workspaces, as today. They see "Your account is set up, but you have no access yet", with their name and the ID an administrator needs. Administrators can see who is waiting.
- **Names:** the display name and email come from the token at each sign-in. The `sub` claim is the identity, so a changed name or email does not create a new user.
- **Disabled users** cannot sign in. Disabling someone ends their sessions and closes their live connections at once. Users are never deleted: their submissions, approvals and audit events keep pointing to them.
- **The first administrator** is named with `BOOTSTRAP_ADMIN_SUBJECT`, as today. Built in stage 2: they are created with both system roles, and with the access set in `BOOTSTRAP_ADMIN_ACCESS` (such as `SECRET//NOFORN`), so they can grant it to others. Its caveats are added to the list of caveats.

### Development sign-in

`AUTH_MODE=dev` keeps the user list, the "Signed in as" menu and the seed users. The page shows a "Development sign-in: anyone can act as anyone" warning in place of the account menu. The server still refuses dev mode when `NODE_ENV=production`.

## Who administers what

| Role | Can | Granted by |
| --- | --- | --- |
| System administrator | Create top-level workspaces, name a workspace's admins (new), disable and enable people, end sessions, read the whole audit log and check it | Another system administrator, or the bootstrap setting |
| Security officer (proposed; see the questions) | Grant clearance and caveats, up to their own; manage the list of caveats | A system administrator |
| Workspace admin | Add and remove members, set roles, create workspaces below theirs, workspace settings, custom types and planning processes; read that workspace's audit log. Admins of a top-level workspace also manage its groups, as system administrators can. A group gives no access until a plan is shared with it | A system administrator, or another admin of the workspace |
| Plan manager | Share the plan with people, groups and workspaces, and change their roles on it | The plan's creator, or another manager of the plan |

- **No one grants access they lack.** A clearance or caveat can be granted only by someone who holds it. This stops someone with administrator rights but low access from raising someone else's, or their own.
- **No one changes their own access.** Nobody grants themselves clearance, or removes their own administrator role (this is already enforced).
- **Naming a workspace's admins is new for system administrators.** Today only a workspace's own admins change its members, so a workspace whose admins have all left cannot be recovered. A system administrator can name admins, but cannot add themselves without being named by someone else.
- **Workspace roles stay explicit:** membership is still not inherited from parent workspaces, and system administrators get no automatic access to content. Their role is to administer the system, not to read the plans.

## Screens

**For everyone:**
- **Sign-in page:** the notice, the "Sign in" button, and messages for signed out, session ended and access refused.
- **Waiting for access:** for users with no clearance or no workspaces yet.
- **Account menu:** name, clearance and caveats, last sign-in, and "Sign out". This replaces "Signed in as" outside dev mode.

**Administration**, a tab shown only to administrators, holds these screens:
- **People:**
  - search by name, ID or email, with "Waiting for access" and "Disabled" filters;
  - each person shows their clearance and caveats, system roles, workspaces and roles, last sign-in and open sessions;
  - actions: change access, disable or enable, end all sessions. Changes ask for a reason, which goes in the audit log.
- **Workspaces:**
  - the workspace tree, and creating a workspace;
  - members, with a person search and a role for each;
  - settings, such as self-approval.
- **Caveats:** the deployment's caveats, such as NOFORN or REL TO lists, with a description of each. Marking pickers offer this list instead of free text, so a mistyped caveat cannot create a marking nobody holds. Caveats in use cannot be removed.
- **Types:** custom types and their fields, with the existing checks that stop a change from breaking stored items.
- **Audit log:**
  - filters for workspace, person, action and date;
  - the chain check with its result.

  Events still hold IDs, not titles. The screen shows titles only for items the reader can see.

**Finding people:** workspace admins who are not system administrators need to find people to add. A directory search returns names and IDs only, not clearances. Adding a member who lacks the clearance for the workspace's items is allowed: they simply see nothing above their access.

## Data

- `sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ended_at, ended_reason)`. `last_seen_at` is updated at most once a minute per session, so reads stay cheap.
- `users` gains `disabled_at`, `last_sign_in_at`, `email` and `is_security_officer`.
- `caveats (name, description, created_by, created_at)`. Existing caveats on users and items are added to it by the migration.
- **Audit events:**
  - sign-in and sign-out;
  - sign-in refused, with the reason (disabled, or a token rejected after its signature was valid);
  - notice accepted;
  - session ended by an administrator, or timed out;
  - user disabled and enabled;
  - caveat added and removed;
  - plus the existing access and membership changes, now with the reason given.

**Settings:**
- `OIDC_ISSUER`, `OIDC_CLIENT_ID`, and either `OIDC_CLIENT_SECRET` or a private key for `private_key_jwt`;
- `PUBLIC_URL`;
- `SESSION_IDLE_MINUTES` and `SESSION_MAX_HOURS`;
- `SIGN_IN_NOTICE`.

`OIDC_AUDIENCE` stays for bearer tokens. `OIDC_JWKS_URI` becomes optional, since discovery provides it.

## Testing

- **A small test identity provider** runs inside the tests. It signs tokens with a local key and serves discovery and token endpoints. Server tests then cover the whole flow:
  - a replayed or forged `state` or `nonce`, a wrong audience, an expired token;
  - an unsafe return path, a disabled user;
  - idle and maximum timeouts, cross-site requests.
- **Browser checks** run against it too: sign-in, the notice, waiting for access, a timeout warning, sign-out, and each administration screen.
- **Dev-mode checks** keep running as now, so everything built so far stays covered.

## Not covered

- **Taking clearance from the identity provider.** See the questions. If wanted, it can come later as an optional mapping from token claims, with the database still holding the result.
- **Automatic account provisioning** (SCIM), so that people removed from the organization are disabled here. Until then, administrators disable them, or the identity provider stops issuing them tokens.
- **Back-channel sign-out** from the identity provider, and limits on concurrent sessions per person.
- **Editing planning processes in the app.** The Types screen comes first; the process editor is larger and follows separately.
- **Per-item permissions** beyond markings and workspace roles (K1 asks for these eventually).

## Build order

1. **Sign-in:**
   - the OpenID Connect flow, sessions and timeouts, sign-out;
   - forged-request checks, security headers, and the server serving the web app;
   - disabled users, the sign-in notice;
   - the sign-in, waiting and account screens, and the test identity provider.

   **Built.** Notes from building it:
   - **Activity** means changes, and a signal the page sends at most once a minute while someone types or clicks. Reading does not count, so a page that refreshes itself after other people's edits still times out.
   - **When a session ends**, the app stays on screen but cannot be used, under a "Sign in again" panel. Edits already sent are saved, and nothing more can be typed.
   - **Disabling someone** has an API (`PUT /users/:id/disabled`, with a reason). The People screen uses it from stage 2.
   - **Client authentication** is `client_secret_basic`, or `private_key_jwt` with an RS256 key.
   - **The server serves the built web app**, reading only the files present at start-up. Development still uses Vite.
   - **The test identity provider** (`apps/server/test/idp.ts`) is for tests and local trials only; it signs in whoever is picked from a list.
2. **People and access:**
   - the Administration tab, People, Workspaces and members, the person search, and Caveats;
   - the security officer role, and the rule that no one grants access they lack.

   **Built.** Notes from building it:
   - **The old access API is gone.** `PUT /users/:id/access` is replaced by `PUT /users/:id/clearance` (security officers) and `PUT /users/:id/roles` (system administrators). Both need a reason, which goes in the audit log with the old and new values, and both refuse a change to your own record.
   - **Existing system administrators become security officers too** when migration 009 runs, so no deployment loses the ability to grant clearance. Take the role away from those who should not hold it.
   - **The list of caveats starts from what is in use.** The migration fills it from every caveat already on people, items, history, comments and reviews. A caveat can be granted only once it is in the list, and removed only when nothing, including history, carries it.
   - **Keeping or taking away is always allowed.** A security officer can lower someone above their own level, or remove a caveat they do not hold; they cannot raise or add one.
   - **A system administrator who is not a member** of a workspace sees its name, kind and admins, but not its members or content. They can name admins, and cannot name themselves.
   - **The person search** (`GET /directory`) returns names and IDs only, so workspace admins can add people without seeing their clearance.
   - **Ending someone's sessions** (`POST /users/:id/sessions/end`, with a reason) signs them out everywhere at once, as for a lost device. They can sign in again.
3. **Types and the audit log:** the Types screen, and the Audit log screen with the chain check.

   **Built.** Notes from building it:
   - **Types belong to a workspace**, so only that workspace's admins see the Types screen, including system administrators who are admins there. Built-in types are listed for reference.
   - **A list of choices can grow but not lose a choice.** This check is new: removing a choice would have left stored items failing validation at their next edit. Retiring the field is the way out, since retired values are kept unchecked.
   - **The screen checks a change before saving**, with the same rules the server applies, and names what is wrong.
   - **The audit log** (`GET /admin/audit`) filters by workspace, person, action and dates, newest first, 100 at a time. The person filter finds what someone did and what was done to them, including people who have since been disabled.
   - **Workspace admins** read their workspaces' events only. Sign-ins, clearance and role changes, and the caveat list are deployment-wide, so only system administrators see them. Security officers do not read the log unless they also administer something.
   - **Titles and names** are looked up as the log is read: items only when the reader can see them, people by name. An item the reader cannot see shows as its ID, "not shown to you, or deleted".
   - **The chain check** is for system administrators. It says where the chain first breaks, and that removing the newest events cannot be detected.

Later: claim-based clearance, provisioning, back-channel sign-out, and the process editor.

## Decisions

Agreed as proposed:

1. **Clearances are set by administrators in the app**, not read from the identity provider.
2. **Granting clearance is a separate security officer role** (stage 2). A small deployment can give one person both roles.
3. **Sessions end after 15 minutes without activity and after 12 hours at most**, both configurable.
4. **The sign-in notice is off by default**, with the wording set by each deployment.
