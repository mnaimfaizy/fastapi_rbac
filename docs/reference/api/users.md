# Users API

This document provides comprehensive information about the user management endpoints of the FastAPI RBAC API. It is fully aligned with the backend implementation as of July 2025.

---

## Overview

- All endpoints require authentication (Bearer token) and appropriate permissions.
- Most endpoints require `admin` or `manager` roles, except for self-profile endpoints.
- All responses are wrapped in a `data` field and may include a `message`.
- Error responses follow the standard error format with appropriate HTTP status codes.

---

## Endpoints

### GET /api/v1/users

Retrieve a paginated list of users. Supports optional filtering by email.

**Query Parameters:**

- `email` (string, optional): Filter users by email (exact match).
- Pagination params: `page`, `size`, etc.

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Response:**

```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "email": "user@example.com",
        "first_name": "John",
        "last_name": "Doe",
        "is_active": true,
        "is_superuser": false,
        "verified": true,
        "needs_to_change_password": false,
        "password_expires_at": "2023-04-01T00:00:00Z",
        "roles": [
          { "id": "uuid", "name": "admin", "description": "Administrator role" }
        ],
        "permissions": ["user.read", "user.update"],
        "created_at": "2023-01-01T00:00:00Z",
        "updated_at": "2023-01-01T00:00:00Z"
      }
    ],
    "total": 1,
    "page": 1,
    "size": 20,
    "pages": 1
  }
}
```

These items have no `last_login_at`. Only [`GET /api/v1/users/list`](#get-apiv1userslist) and [`GET /api/v1/users/{user_id}`](#get-apiv1usersuser_id) return it.

**Permissions:** `user.read` (admin/manager)

#### Password expiry

Every user object in a response carries `password_expires_at`.

- It is the last password change plus `REQUIRE_PASSWORD_CHANGE_DAYS` (default 90), as a timezone-aware UTC time. It is computed on each read, so a changed setting applies to every user at once.
- It is `null` when no password change date is recorded, or when the setting is `0` or less, which turns expiry off.
- Once it has passed, `needs_to_change_password` is `true` and the user is restricted until they change the password. See [ADR 0016](../../adr/0016-password-expiry-restricts-like-a-temporary-password.md).

---

### GET /api/v1/users/list

Retrieve a paginated list of users (same as above, but always paginated, admin/manager only).

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Query Parameters:**

- `status` (optional): `locked`, `pending`, `disabled` or `expiring`. Any other value returns 422.
  - `locked`: `is_locked` is true, `locked_until` is set and `locked_until` is still in the future. This is the dashboard's Locked accounts rule.
  - `pending`: the user is not verified.
  - `disabled`: the user is not active.
  - `expiring`: the password expires within 14 days or has already expired. A user with no recorded password change is left out, and nobody matches when [expiry](#password-expiry) is off. This is the dashboard's `passwords_expiring_soon` rule.

**Response:**
Same shape as [`GET /api/v1/users`](#get-apiv1users), and each item also has [`last_login_at`](#last-sign-in-time):

```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "email": "user@example.com",
        "last_login_at": "2023-01-02T09:30:00Z",
        ...
      }
    ],
    "total": 1,
    "page": 1,
    "size": 20,
    "pages": 1
  }
}
```

**Permissions:** `users.read` (admin/manager)

---

### GET /api/v1/users/order_by_created_at

Retrieve a paginated list of users ordered by creation date.

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Response:**
Same shape as [`GET /api/v1/users`](#get-apiv1users), ordered by `created_at`. Items have no `last_login_at`.

**Permissions:** `users.read` (admin/manager)

---

### GET /api/v1/users/me

Get the current user's profile information.

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Response:**

```json
{
  "data": {
    "id": "uuid",
    "email": "me@example.com",
    "first_name": "Jane",
    "last_name": "Smith",
    "is_active": true,
    "is_superuser": false,
    "verified": true,
    "needs_to_change_password": false,
    "password_expires_at": "2023-04-01T00:00:00Z",
    "roles": [ ... ],
    "permissions": [ ... ],
    "created_at": "2023-01-01T00:00:00Z",
    "updated_at": "2023-01-01T00:00:00Z"
  }
}
```

**Permissions:** Authenticated user

---

### GET /api/v1/users/{user_id}

Retrieve a specific user by ID.

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Response:**

```json
{
  "data": {
    "id": "uuid",
    "email": "user@example.com",
    "first_name": "John",
    "last_name": "Doe",
    "is_active": true,
    "is_superuser": false,
    "verified": true,
    "needs_to_change_password": false,
    "password_expires_at": "2023-04-01T00:00:00Z",
    "roles": [ ... ],
    "permissions": [ ... ],
    "created_at": "2023-01-01T00:00:00Z",
    "updated_at": "2023-01-01T00:00:00Z",
    "last_login_at": "2023-01-02T09:30:00Z"
  }
}
```

**Permissions:** `users.read` (admin/manager)

#### Last sign-in time

`last_login_at` is returned by this endpoint and by each item of [`GET /api/v1/users/list`](#get-apiv1userslist). No other users endpoint returns it.

- It is the time of the user's newest `successful_login` or `oauth2_successful_login` audit event. A failed login does not count.
- It is a timezone-aware UTC time, or `null` for a user with no such event (never signed in).

---

### POST /api/v1/users

Create a new user (admin only). The password is subject to the same complexity
policy as registration; a rejected password answers `400` with
`{ "message": "...", "errors": [...] }`.

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Request Body:**

```json
{
  "email": "newuser@example.com",
  "password": "SecurePassword123!",
  "first_name": "Jane",
  "last_name": "Smith",
  "role_id": ["uuid"]
}
```

**Response:**

```json
{
  "data": {
    "id": "uuid",
    "email": "newuser@example.com",
    "first_name": "Jane",
    "last_name": "Smith",
    "is_active": true,
    "is_superuser": false,
    "verified": true,
    "roles": [ ... ],
    "permissions": [ ... ],
    "created_at": "2023-01-01T00:00:00Z",
    "updated_at": "2023-01-01T00:00:00Z"
  },
  "message": "User created successfully and verified"
}
```

**Permissions:** `users.create` (admin)

---

### PUT /api/v1/users/{user_id}

Update an existing user (admin only). A new password is optional; when
supplied it is subject to the same complexity policy as registration and
answers `400` with `{ "message": "...", "errors": [...] }` if it fails.

A successful password change revokes the target user's allowlisted access
and refresh tokens before the response is written. The acting
administrator's session is not affected. A rejected change (complexity,
reuse, unknown user) revokes nothing.

Setting `is_active` to false disables the user. That ends every allowlist
session and every emailed verification or reset link before the response,
then writes one `user_disabled` audit row whose actor is the administrator.
The caller cannot disable themselves (`403`), so their own sessions stay.
Re-enabling (`is_active` true) restores nothing; the user logs in again.

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Request Body:**

```json
{
  "first_name": "Updated",
  "last_name": "Name",
  "role_id": ["uuid"]
}
```

**Response:**

```json
{
  "data": {
    "id": "uuid",
    "email": "user@example.com",
    "first_name": "Updated",
    "last_name": "Name",
    "is_active": true,
    "is_superuser": false,
    "verified": true,
    "roles": [ ... ],
    "permissions": [ ... ],
    "created_at": "2023-01-01T00:00:00Z",
    "updated_at": "2023-01-01T00:00:00Z"
  },
  "message": "User updated successfully"
}
```

**Permissions:** `users.update` (admin), subject to the [role-grant ceiling](#role-grant-ceiling), including the target rule.

---

### PUT /api/v1/users/me

Update the current user's own profile (cannot update roles, email, or password here).

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Request Body:**

```json
{
  "first_name": "NewName",
  "last_name": "NewLastName"
}
```

**Response:**

```json
{
  "data": {
    "id": "uuid",
    "email": "me@example.com",
    "first_name": "NewName",
    "last_name": "NewLastName",
    ...
  },
  "message": "Profile updated successfully"
}
```

**Permissions:** `self.update_profile` (authenticated user)

---

### PUT /api/v1/users/bulk-update

Bulk update users (admin only). A `password` key in `updates` is refused with
`400` -- set a password on each user individually.

Setting `is_active` to false does the same as a single disable, for each
target: every session and emailed link ends before the response, and each
target gets one `user_disabled` audit row. If the caller is one of the
targets, the whole update is refused with `403` and nobody is changed.

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Request Body:**

```json
{
  "user_ids": ["uuid1", "uuid2"],
  "updates": {
    "first_name": "BulkUpdated"
  }
}
```

**Response:**

```json
{
  "data": [
    { "id": "uuid1", "first_name": "BulkUpdated", ... },
    { "id": "uuid2", "first_name": "BulkUpdated", ... }
  ],
  "message": "Bulk update successful"
}
```

**Permissions:** `users.update` (admin), subject to the [role-grant ceiling](#role-grant-ceiling), including the target rule.

---

### DELETE /api/v1/users/{user_id}

Delete a user by ID (admin only). Cannot delete self or users with roles assigned.

Before the row is removed, every allowlist session and every emailed verification or reset link for that user is ended, and one `user_deleted` audit row is written with the acting administrator as the actor. The 409 for assigned roles is raised before anything is revoked, so a refused delete leaves the user's sessions and links in place.

Password history is deleted with the user. Roles, permissions, and groups they created remain, with `created_by_id` set to null. Audit log rows remain, including the original `actor_id`. See [ADR 0013](../../adr/0013-user-deletion-foreign-keys.md).

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Response:**

```json
{
  "data": { "id": "uuid", ... },
  "message": "User removed"
}
```

**Error Responses:**

- 409 Conflict: User has roles assigned ("User has N role(s) assigned and cannot be deleted. Please remove all roles first.")
- 403 Forbidden: Cannot delete self, or the target is above the caller (see the [target rule](#who-can-be-changed-or-removed))
- 404 Not Found: User does not exist

**Permissions:** `users.delete` (admin), subject to the [target rule](#who-can-be-changed-or-removed).

---

### POST /api/v1/users/{user_id}/roles

Assign one or more roles to a user (admin only).

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Request Body:**

```json
{
  "role_ids": ["uuid1", "uuid2"]
}
```

**Response:**

```json
{
  "message": "Roles assigned successfully"
}
```

**Permissions:** `user.update` (admin), subject to the role-grant ceiling below.

**Error Responses:**

- 403 Forbidden: a role being granted or removed has a permission the caller does not hold, the caller is changing their own roles, or the target is above the caller (see the [target rule](#who-can-be-changed-or-removed))
- 404 Not Found: user or role not found
- 422 Unprocessable Entity: invalid user or role id

---

### POST /api/v1/users/{user_id}/unlock

Unlock a locked account. It clears `is_locked`, `locked_until` and `number_of_failed_attempts`, so the user can sign in at once. There is no request body.

Each real unlock writes one `user_unlocked` audit row whose actor is the caller, with the target in its details. A request for a user who is not locked writes none.

**Request Headers:**

```
Authorization: Bearer <access_token>
```

**Response:**

```json
{
  "data": {
    "id": "uuid",
    "is_locked": false,
    "locked_until": null,
    "number_of_failed_attempts": 0,
    ...
  },
  "message": "Account unlocked"
}
```

A user whose `is_locked` is false gets 200 with the message "User account is not locked", and nothing changes, the failed attempts counter included. A lock whose `locked_until` has passed but is still flagged is cleared like any other.

**Permissions:** `user.update` (admin/manager), subject to the [target rule](#who-can-be-changed-or-removed).

**Error Responses:**

- 403 Forbidden: the caller lacks `user.update`, or the target is above the caller (see the [target rule](#who-can-be-changed-or-removed))
- 404 Not Found: user not found
- 422 Unprocessable Entity: invalid user id

---

## Role-grant ceiling

Holding `user.update` or `user.create` lets a caller edit users. It does not let them hand out more authority than they have. These rules apply wherever a user's roles or superuser flag are set: `POST /users`, `PUT /users/{user_id}`, `PUT /users/bulk-update` (through `role_id` and `is_superuser`), and `POST /users/{user_id}/roles`.

- A superuser is not limited.
- Anyone else can grant or remove only roles whose permissions they already hold.
- Anyone else cannot change their own roles.
- Only a superuser can set or clear `is_superuser`.
- Only changes are checked. Resending a user's current roles or `is_superuser` value is allowed.
- `PUT /users/bulk-update` checks every target first, so a refused request changes no user.

Each refusal is a 403 Forbidden with a `detail` naming the rule.

### Who can be changed or removed

The rules above limit the authority a caller hands out. This rule limits whose record they can touch at all. It applies to `PUT /users/{user_id}`, `PUT /users/bulk-update`, `DELETE /users/{user_id}`, `POST /users/{user_id}/roles` and `POST /users/{user_id}/unlock`, whatever the request changes: password, email, `is_active` or any other field, as well as roles.

- A superuser is not limited.
- Anyone else cannot change or remove a superuser. The `detail` is "Only a superuser can change or remove a superuser."
- Anyone else cannot change or remove a user who holds a permission they do not hold, counting the permissions of all the target's roles. The `detail` is "You cannot change or remove a user who has permissions you do not hold." It does not name the permissions.
- A user whose permissions the caller all holds stays editable. That includes a peer with exactly the caller's permissions. This is deliberate: the rule stops a caller from reaching above themselves, not sideways.
- The caller's own record is not judged by this rule. The rules above still stop them changing their own roles or `is_superuser`, and `DELETE` still refuses self-deletion.
- The target is checked before anything is written, the password change included. `PUT /users/bulk-update` checks every target first, so if one is refused, no user changes.

---

## Error Responses

- 400 Bad Request: Invalid input, missing required fields, or `user_ids` that are not UUIDs on `PUT /users/bulk-update`
- 401 Unauthorized: Missing or invalid token
- 403 Forbidden: Insufficient permissions, cannot delete self, or refused by the [role-grant ceiling](#role-grant-ceiling)
- 404 Not Found: User or role not found
- 409 Conflict: User has roles assigned and cannot be deleted
- 422 Unprocessable Entity: Validation errors, locked account, unverified email, etc.
- 500 Internal Server Error: Unexpected error

---

## Notes

- All endpoints require authentication and appropriate permissions.
- Use `/api/v1/users/me` and `/api/v1/users/me` (PUT) for self-profile operations.
- Use `/api/v1/users/list` for paginated admin/manager user listing.
- Use `/api/v1/users/{user_id}/roles` to assign roles to a user.
- For authentication, registration, password reset, and verification endpoints, see the **Auth API** documentation.
- See backend code for detailed permission requirements and error handling.
