# USERS feature brief

## Summary

| | |
|---|---|
| Command | USERS |
| Aliases | none |
| Name | Users |
| Group | operations |
| Owner | @jaydenfung2 |
| Minimum role | admin |
| Status | idea |

## What it is for

Admin only. Lists the people who can sign in, adds people, changes their role and deactivates or reactivates them. Every change writes an audit row. People are never deleted, because trades refer to them.

## Command line

| Part | Rule |
|---|---|
| Ticker | none |
| Default page | Add person form above the list of users |

| Sub-page | Shows |
|---|---|
| (default) | Add person form and all users, active first |

No options.

Examples

```
USERS
```

## Data

| Reads | From |
|---|---|
| users | /api/users |

| Writes | Table | Who can |
|---|---|---|
| Add a person | users, audit_log | admin |
| Change role, name or initials | users, audit_log | admin |
| Deactivate or reactivate | users, audit_log | admin |

Routes are `GET /api/users`, `POST /api/users` and `PATCH /api/users/:id`, all admin only. Changes are versioned, so the first save wins and a stale save gets the conflict message.

## Calculations

None.

## Screens

Table columns are initials, name, email, role, status and added. The role is a drop-down and each row has a Deactivate or Reactivate button. Controls are disabled on your own row. The Add person form takes email, username, initials and role. A note under it reads "Also add their email to the Cloudflare Access allow list, or they cannot sign in."

## Edge cases

An admin cannot change their own role or deactivate themselves. A change that would leave no active admin is refused. A duplicate email or username is refused with a clear line. Deactivated people are signed out on their next request.

## Out of scope

Deleting people, editing the Cloudflare Access allow list, sign-in history.

## Open questions

None.
