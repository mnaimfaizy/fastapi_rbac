"""``POST /users/{user_id}/unlock`` lifts an account lock (#461).

It clears ``is_locked``, ``locked_until`` and the failed attempts counter, so
the user can sign in at once. It needs ``user.update`` and obeys the
user-target ceiling, like every other route that changes a user.

In ``test/api/`` because these boot the app in-process: see
`ADR 0012 <../../../docs/adr/0012-test-suites-split-by-environment.md>`_.
"""

from datetime import datetime, timedelta, timezone
from test.api.test_role_grant_ceiling import make_role, sign_in, url
from test.api.test_user_target_ceiling import (
    CALLER_PERMISSIONS,
    HIGHER_PERMISSIONS,
    HIGHER_TARGET_DETAIL,
    SUPERUSER_TARGET_DETAIL,
)
from test.utils import API_TEST_PASSWORD as PASSWORD
from test.utils import get_csrf_token
from typing import Any, Dict, List
from uuid import uuid4

import pytest
from httpx import AsyncClient, Response

from app.core.config import settings
from app.models.role_model import Role
from app.models.user_model import User

ATTEMPTS = settings.MAX_LOGIN_ATTEMPTS


async def make_locked(
    user_factory: Any,
    roles: List[Role] | None = None,
    superuser: bool = False,
    window: timedelta = timedelta(hours=1),
) -> User:
    return await user_factory.create(
        email=f"locked-{uuid4().hex[:8]}@example.com",
        password=PASSWORD,
        is_superuser=superuser,
        roles=roles or [],
        is_locked=True,
        locked_until=(datetime.now(timezone.utc) + window).replace(tzinfo=None),
        number_of_failed_attempts=ATTEMPTS,
    )


async def unlock(client: AsyncClient, headers: Dict[str, str], user_id: Any) -> Response:
    return await client.post(url(f"/users/{user_id}/unlock"), headers=headers)


async def lock_fields(user_factory: Any, user: User) -> tuple[bool, bool, int | None]:
    """(is_locked, has a lock window, failed attempts), read back from the database."""
    await user_factory.session.refresh(
        user, attribute_names=["is_locked", "locked_until", "number_of_failed_attempts"]
    )
    return user.is_locked, user.locked_until is not None, user.number_of_failed_attempts


async def login(client: AsyncClient, email: str) -> Response:
    _, headers = await get_csrf_token(client)
    return await client.post(url("/auth/login"), json={"email": email, "password": PASSWORD}, headers=headers)


async def caller_headers(
    client: AsyncClient,
    user_factory: Any,
    role_factory: Any,
    permission_factory: Any,
    names: tuple[str, ...] = CALLER_PERMISSIONS,
) -> Dict[str, str]:
    role = await make_role(role_factory, permission_factory, names)
    _, headers = await sign_in(client, user_factory, [role])
    return headers


async def test_unlock_clears_the_lock_and_the_user_can_sign_in_at_once(
    client: AsyncClient, user_factory: Any, role_factory: Any, permission_factory: Any
) -> None:
    headers = await caller_headers(client, user_factory, role_factory, permission_factory, ("user.update",))
    target = await make_locked(user_factory)
    email = target.email
    assert (await login(client, email)).status_code != 200

    response = await unlock(client, headers, target.id)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["message"] == "Account unlocked"
    assert body["data"]["id"] == str(target.id)
    assert body["data"]["is_locked"] is False
    assert body["data"]["locked_until"] is None
    assert body["data"]["number_of_failed_attempts"] == 0
    assert await lock_fields(user_factory, target) == (False, False, 0)
    signed_in = await login(client, email)
    assert signed_in.status_code == 200, signed_in.text


async def test_unlocking_returns_the_users_roles_and_permissions(
    client: AsyncClient, user_factory: Any, role_factory: Any, permission_factory: Any
) -> None:
    headers = await caller_headers(client, user_factory, role_factory, permission_factory)
    lower = await make_role(role_factory, permission_factory, ("user.read",))
    role_name = lower.name
    target = await make_locked(user_factory, [lower])

    response = await unlock(client, headers, target.id)

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert [role["name"] for role in data["roles"]] == [role_name]
    assert data["permissions"] == ["user.read"]


async def test_a_lock_whose_window_has_passed_is_cleared_too(
    client: AsyncClient, user_factory: Any, role_factory: Any, permission_factory: Any
) -> None:
    headers = await caller_headers(client, user_factory, role_factory, permission_factory)
    target = await make_locked(user_factory, window=timedelta(hours=-1))

    response = await unlock(client, headers, target.id)

    assert response.status_code == 200, response.text
    assert await lock_fields(user_factory, target) == (False, False, 0)


async def test_a_superuser_can_unlock_a_superuser(client: AsyncClient, user_factory: Any) -> None:
    _, headers = await sign_in(client, user_factory, [], superuser=True)
    target = await make_locked(user_factory, superuser=True)

    response = await unlock(client, headers, target.id)

    assert response.status_code == 200, response.text
    assert await lock_fields(user_factory, target) == (False, False, 0)


async def test_a_user_who_is_not_locked_is_left_as_they_are(
    client: AsyncClient, user_factory: Any, role_factory: Any, permission_factory: Any
) -> None:
    headers = await caller_headers(client, user_factory, role_factory, permission_factory)
    target = await user_factory.create(
        email=f"open-{uuid4().hex[:8]}@example.com", password=PASSWORD, number_of_failed_attempts=2
    )

    response = await unlock(client, headers, target.id)

    assert response.status_code == 200, response.text
    assert response.json()["message"] == "User account is not locked"
    assert response.json()["data"]["is_locked"] is False
    assert await lock_fields(user_factory, target) == (False, False, 2)


async def test_unlock_needs_user_update(
    client: AsyncClient, user_factory: Any, role_factory: Any, permission_factory: Any
) -> None:
    headers = await caller_headers(
        client, user_factory, role_factory, permission_factory, ("user.read", "user.create", "user.delete")
    )
    target = await make_locked(user_factory)

    response = await unlock(client, headers, target.id)

    assert response.status_code == 403, response.text
    assert "user.update" in response.json()["detail"]
    assert await lock_fields(user_factory, target) == (True, True, ATTEMPTS)


@pytest.mark.parametrize("superuser", [True, False], ids=["superuser", "higher-role"])
async def test_a_target_above_the_caller_stays_locked(
    client: AsyncClient,
    user_factory: Any,
    role_factory: Any,
    permission_factory: Any,
    superuser: bool,
) -> None:
    headers = await caller_headers(client, user_factory, role_factory, permission_factory)
    higher = await make_role(role_factory, permission_factory, HIGHER_PERMISSIONS)
    target = await make_locked(user_factory, [] if superuser else [higher], superuser=superuser)

    response = await unlock(client, headers, target.id)

    assert response.status_code == 403, response.text
    assert response.json()["detail"] == (SUPERUSER_TARGET_DETAIL if superuser else HIGHER_TARGET_DETAIL)
    assert await lock_fields(user_factory, target) == (True, True, ATTEMPTS)


async def test_an_unknown_user_is_not_found(
    client: AsyncClient, user_factory: Any, role_factory: Any, permission_factory: Any
) -> None:
    headers = await caller_headers(client, user_factory, role_factory, permission_factory)

    response = await unlock(client, headers, uuid4())

    assert response.status_code == 404, response.text
    assert response.json()["detail"] == "User not found"


async def test_an_anonymous_caller_is_refused(client: AsyncClient, user_factory: Any) -> None:
    target = await make_locked(user_factory)
    _, headers = await get_csrf_token(client)

    response = await unlock(client, headers, target.id)

    assert response.status_code == 401, response.text
    assert await lock_fields(user_factory, target) == (True, True, ATTEMPTS)
