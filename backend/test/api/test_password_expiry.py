"""A password expires ``REQUIRE_PASSWORD_CHANGE_DAYS`` after its last change (#425).

The expiry is computed from ``last_changed_password_date``, never stored. An
expired password restricts the account the way a temporary one does (ADR 0014):
403 ``password_change_required`` on every route but change password, logout,
logout all and reading one's own profile. See ADR 0016.

In ``test/api/`` because these boot the app in-process: see
`ADR 0012 <../../../docs/adr/0012-test-suites-split-by-environment.md>`_.
"""

from datetime import datetime, timedelta, timezone
from test.utils import API_TEST_PASSWORD, get_csrf_token, seeded_permission
from typing import Any, Dict, Iterable
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlmodel.ext.asyncio.session import AsyncSession

from app.core.config import Settings, settings

PASSWORD = API_TEST_PASSWORD
NEW_PASSWORD = "ReplacementPassword!42"

PASSWORD_CHANGE_REQUIRED = {
    "detail": {"code": "password_change_required", "message": "Password change required."}
}


@pytest.fixture(autouse=True)
def default_lifetime(monkeypatch: pytest.MonkeyPatch) -> None:
    """The day counts below assume the default window, whatever the environment says."""
    monkeypatch.setattr(settings, "REQUIRE_PASSWORD_CHANGE_DAYS", 90)


def url(path: str) -> str:
    return f"{settings.API_V1_STR}{path}"


def changed_days_ago(days: int) -> datetime:
    """A ``last_changed_password_date`` as the column stores it: naive UTC."""
    return (datetime.now(timezone.utc) - timedelta(days=days)).replace(tzinfo=None)


def instant(value: str) -> datetime:
    """An API timestamp that must say it is UTC."""
    assert value.endswith(("Z", "+00:00")), value
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


async def login(client: AsyncClient, email: str) -> Dict[str, Any]:
    _, headers = await get_csrf_token(client)
    response = await client.post(
        url("/auth/login"), json={"email": email, "password": PASSWORD}, headers=headers
    )
    assert response.status_code == 200, response.text
    data: Dict[str, Any] = response.json()["data"]
    return data


async def bearer(client: AsyncClient, access_token: str) -> Dict[str, str]:
    """CSRF and bearer headers, enough for any route."""
    _, headers = await get_csrf_token(client)
    return {**headers, "Authorization": f"Bearer {access_token}"}


async def session_for(client: AsyncClient, user_factory: Any, **user: Any) -> Dict[str, str]:
    """Headers for a new user built from ``user``."""
    email = f"expiry-{uuid4().hex[:8]}@example.com"
    await user_factory.create(email=email, password=PASSWORD, **user)
    data = await login(client, email)
    return await bearer(client, data["access_token"])


async def clear_change_date(db: AsyncSession, user: Any) -> None:
    """Passing None on create takes the column default, so clear it afterwards."""
    user.last_changed_password_date = None
    db.add(user)
    await db.commit()


async def session_holding(
    client: AsyncClient,
    user_factory: Any,
    role_factory: Any,
    permission_factory: Any,
    permission_names: Iterable[str],
) -> Dict[str, str]:
    """Headers for a non-superuser whose one role holds ``permission_names``."""
    permissions = [await seeded_permission(permission_factory, name) for name in permission_names]
    role = await role_factory.create(name=f"role-{uuid4().hex[:8]}", permissions=permissions)
    return await session_for(client, user_factory, roles=[role])


async def test_expired_user_signs_in_and_is_restricted(client: AsyncClient, user_factory: Any) -> None:
    email = f"expired-{uuid4().hex[:8]}@example.com"
    changed = changed_days_ago(91)
    await user_factory.create(email=email, password=PASSWORD, last_changed_password_date=changed)

    data = await login(client, email)

    assert data["user"]["needs_to_change_password"] is True
    assert instant(data["user"]["password_expires_at"]) == changed.replace(tzinfo=timezone.utc) + timedelta(
        days=90
    )
    refused = await client.get(url("/dashboard"), headers=await bearer(client, data["access_token"]))
    assert refused.status_code == 403, refused.text
    assert refused.json() == PASSWORD_CHANGE_REQUIRED


async def test_expired_user_can_read_own_profile(client: AsyncClient, user_factory: Any) -> None:
    headers = await session_for(client, user_factory, last_changed_password_date=changed_days_ago(91))

    response = await client.get(url("/users/me"), headers=headers)

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["needs_to_change_password"] is True
    assert instant(data["password_expires_at"]) < datetime.now(timezone.utc)


@pytest.mark.parametrize("path", ["/auth/logout", "/auth/logout/all"])
async def test_expired_user_can_log_out(client: AsyncClient, user_factory: Any, path: str) -> None:
    headers = await session_for(client, user_factory, last_changed_password_date=changed_days_ago(91))

    response = await client.post(url(path), headers=headers)

    assert response.status_code == 200, response.text


async def test_password_change_releases_an_expired_user(client: AsyncClient, user_factory: Any) -> None:
    headers = await session_for(client, user_factory, last_changed_password_date=changed_days_ago(91))

    response = await client.post(
        url("/auth/change_password"),
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        headers=headers,
    )

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["user"]["needs_to_change_password"] is False
    lifetime = instant(data["user"]["password_expires_at"]) - datetime.now(timezone.utc)
    assert timedelta(days=89) < lifetime <= timedelta(days=90)
    after = await client.get(url("/dashboard"), headers=await bearer(client, data["access_token"]))
    assert after.status_code == 200, after.text


async def test_expired_superuser_is_also_refused(client: AsyncClient, user_factory: Any) -> None:
    headers = await session_for(
        client, user_factory, is_superuser=True, last_changed_password_date=changed_days_ago(91)
    )

    response = await client.get(url("/users/list"), headers=headers)

    assert response.status_code == 403, response.text
    assert response.json() == PASSWORD_CHANGE_REQUIRED


async def test_a_session_is_restricted_once_the_password_expires(
    client: AsyncClient, db: AsyncSession, user_factory: Any
) -> None:
    """The row is read on every request, so no token carries the answer."""
    email = f"midway-{uuid4().hex[:8]}@example.com"
    user = await user_factory.create(email=email, password=PASSWORD)
    headers = await bearer(client, (await login(client, email))["access_token"])
    before = await client.get(url("/dashboard"), headers=headers)
    assert before.status_code == 200, before.text

    user.last_changed_password_date = changed_days_ago(91)
    db.add(user)
    await db.commit()

    after = await client.get(url("/dashboard"), headers=headers)
    assert after.status_code == 403, after.text
    assert after.json() == PASSWORD_CHANGE_REQUIRED


async def test_expiry_never_writes_the_temporary_password_flag(
    client: AsyncClient, db: AsyncSession, user_factory: Any
) -> None:
    email = f"column-{uuid4().hex[:8]}@example.com"
    user = await user_factory.create(
        email=email, password=PASSWORD, last_changed_password_date=changed_days_ago(91)
    )

    data = await login(client, email)

    assert data["user"]["needs_to_change_password"] is True
    await db.refresh(user)
    assert user.needs_to_change_password is False


@pytest.mark.parametrize(("days", "status_code"), [(89, 200), (91, 403)])
async def test_the_default_window_is_90_days(
    client: AsyncClient, user_factory: Any, days: int, status_code: int
) -> None:
    assert Settings.model_fields["REQUIRE_PASSWORD_CHANGE_DAYS"].default == 90
    headers = await session_for(client, user_factory, last_changed_password_date=changed_days_ago(days))

    response = await client.get(url("/dashboard"), headers=headers)

    assert response.status_code == status_code, response.text


async def test_the_setting_changes_the_window(
    client: AsyncClient, user_factory: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "REQUIRE_PASSWORD_CHANGE_DAYS", 30)
    changed = changed_days_ago(31)
    headers = await session_for(client, user_factory, last_changed_password_date=changed)

    refused = await client.get(url("/dashboard"), headers=headers)
    me = await client.get(url("/users/me"), headers=headers)

    assert refused.status_code == 403, refused.text
    assert refused.json() == PASSWORD_CHANGE_REQUIRED
    assert instant(me.json()["data"]["password_expires_at"]) == changed.replace(
        tzinfo=timezone.utc
    ) + timedelta(days=30)


@pytest.mark.parametrize("lifetime", [0, -1])
async def test_a_setting_of_zero_or_less_turns_expiry_off(
    client: AsyncClient, user_factory: Any, monkeypatch: pytest.MonkeyPatch, lifetime: int
) -> None:
    monkeypatch.setattr(settings, "REQUIRE_PASSWORD_CHANGE_DAYS", lifetime)
    headers = await session_for(
        client, user_factory, is_superuser=True, last_changed_password_date=changed_days_ago(400)
    )

    allowed = await client.get(url("/dashboard"), headers=headers)
    me = await client.get(url("/users/me"), headers=headers)
    listed = await client.get(url("/users/list?status=expiring"), headers=headers)

    assert allowed.status_code == 200, allowed.text
    assert allowed.json()["data"]["stats"]["passwords_expiring_soon"] == 0
    assert me.json()["data"]["needs_to_change_password"] is False
    assert me.json()["data"]["password_expires_at"] is None
    assert listed.json()["data"]["total"] == 0


async def test_no_recorded_change_never_restricts(
    client: AsyncClient, db: AsyncSession, user_factory: Any
) -> None:
    email = f"unrecorded-{uuid4().hex[:8]}@example.com"
    user = await user_factory.create(email=email, password=PASSWORD)
    await clear_change_date(db, user)
    headers = await bearer(client, (await login(client, email))["access_token"])

    allowed = await client.get(url("/dashboard"), headers=headers)
    me = await client.get(url("/users/me"), headers=headers)

    assert allowed.status_code == 200, allowed.text
    assert me.json()["data"]["needs_to_change_password"] is False
    assert me.json()["data"]["password_expires_at"] is None


async def test_user_reads_report_the_expiry_in_utc(
    client: AsyncClient, user_factory: Any, role_factory: Any, permission_factory: Any
) -> None:
    headers = await session_holding(client, user_factory, role_factory, permission_factory, ["user.read"])
    changed = changed_days_ago(95)
    target = await user_factory.create(
        email=f"read-{uuid4().hex[:8]}@example.com", password=PASSWORD, last_changed_password_date=changed
    )
    expected = changed.replace(tzinfo=timezone.utc) + timedelta(days=90)

    one = await client.get(url(f"/users/{target.id}"), headers=headers)
    listed = await client.get(url("/users/list?size=100&status=expiring"), headers=headers)

    assert one.status_code == 200, one.text
    assert instant(one.json()["data"]["password_expires_at"]) == expected
    assert one.json()["data"]["needs_to_change_password"] is True
    assert listed.status_code == 200, listed.text
    row = next(item for item in listed.json()["data"]["items"] if item["email"] == target.email)
    assert instant(row["password_expires_at"]) == expected
    assert row["needs_to_change_password"] is True


async def seed_ages(db: AsyncSession, user_factory: Any) -> Dict[str, str]:
    """One user per password age. Returns name -> email."""
    tag = uuid4().hex[:8]
    ages: Dict[str, datetime] = {
        "expired": changed_days_ago(95),
        "expiring": changed_days_ago(80),
        # Either side of the 14-day window, which opens 76 days after a change.
        "inside": changed_days_ago(77),
        "outside": changed_days_ago(75),
        "healthy": changed_days_ago(10),
    }
    emails = {name: f"{name}-{tag}@example.com" for name in [*ages, "unrecorded"]}
    for name, changed in ages.items():
        await user_factory.create(email=emails[name], password=PASSWORD, last_changed_password_date=changed)
    unrecorded = await user_factory.create(email=emails["unrecorded"], password=PASSWORD)
    await clear_change_date(db, unrecorded)
    return emails


async def expiring_count(client: AsyncClient, headers: Dict[str, str]) -> int:
    response = await client.get(url("/dashboard"), headers=headers)
    assert response.status_code == 200, response.text
    count: int = response.json()["data"]["stats"]["passwords_expiring_soon"]
    return count


async def test_the_expiring_filter_and_the_dashboard_count_agree(
    client: AsyncClient,
    db: AsyncSession,
    user_factory: Any,
    role_factory: Any,
    permission_factory: Any,
) -> None:
    headers = await session_holding(client, user_factory, role_factory, permission_factory, ["user.read"])
    before = await expiring_count(client, headers)
    emails = await seed_ages(db, user_factory)

    count = await expiring_count(client, headers)
    response = await client.get(url("/users/list?size=100&status=expiring"), headers=headers)

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    listed = {item["email"] for item in data["items"]}
    assert listed & set(emails.values()) == {emails["expired"], emails["expiring"], emails["inside"]}
    assert count - before == 3
    assert count == data["total"]


async def test_the_expiring_count_needs_user_read(
    client: AsyncClient, user_factory: Any, role_factory: Any, permission_factory: Any
) -> None:
    headers = await session_holding(client, user_factory, role_factory, permission_factory, ["role.read"])

    response = await client.get(url("/dashboard"), headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["data"]["stats"]["passwords_expiring_soon"] is None


async def test_the_expiring_filter_needs_user_read(
    client: AsyncClient, user_factory: Any, role_factory: Any, permission_factory: Any
) -> None:
    headers = await session_holding(client, user_factory, role_factory, permission_factory, ["role.read"])

    response = await client.get(url("/users/list?status=expiring"), headers=headers)

    assert response.status_code == 403, response.text
