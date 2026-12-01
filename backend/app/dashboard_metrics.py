"""Counts and lists the admin and manager dashboards read.

The endpoint decides which of these a caller may see. This module only queries.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import Boolean, cast, false, func, select
from sqlalchemy.sql.selectable import Select
from sqlmodel import col
from sqlmodel.ext.asyncio.session import AsyncSession

from app.core.config import settings
from app.models.audit_log_model import AuditLog
from app.models.permission_group_model import PermissionGroup
from app.models.permission_model import Permission
from app.models.role_group_model import RoleGroup
from app.models.role_model import Role
from app.models.user_model import User
from app.models.user_role_model import UserRole

# Password and OAuth2 sign-ins both count as a sign-in.
SIGN_IN_ACTIONS = ("successful_login", "oauth2_successful_login")
SIGN_IN_LIMIT = 10
# A password that expires within this many days counts as Expiring (#425).
EXPIRING_WINDOW_DAYS = 14


@dataclass(frozen=True)
class RoleShare:
    name: str
    count: int


@dataclass(frozen=True)
class SignInRow:
    id: UUID
    name: str
    email: str
    signed_in_at: datetime


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _naive_utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _display_name(first_name: str | None, last_name: str | None, email: str) -> str:
    name = " ".join(part for part in (first_name, last_name) if part).strip()
    return name or email


async def _count(db: AsyncSession, statement: Select[Any]) -> int:
    # ``exec`` yields a Row for ``func.count()``, not a bare int.
    value = (await db.exec(statement)).one()  # type: ignore[call-overload]
    if not isinstance(value, int):
        value = value[0]
    return int(value or 0)


async def count_users(db: AsyncSession) -> int:
    return await _count(db, select(func.count()).select_from(User))


async def count_active_users(db: AsyncSession) -> int:
    return await _count(
        db,
        select(func.count()).select_from(User).where(cast(User.is_active, Boolean).is_(True)),
    )


def locked_now_clauses() -> tuple[Any, ...]:
    """WHERE clauses for accounts sign-in would still refuse: locked, and the window has not passed."""
    return (
        cast(User.is_locked, Boolean).is_(True),
        col(User.locked_until).is_not(None),
        col(User.locked_until) > _naive_utc_now(),
    )


async def count_locked_users(db: AsyncSession) -> int:
    return await _count(
        db,
        select(func.count()).select_from(User).where(*locked_now_clauses()),
    )


def password_expiring_clauses() -> tuple[Any, ...]:
    """
    WHERE clauses for passwords that expire within ``EXPIRING_WINDOW_DAYS``,
    including those that already have. No recorded change date never expires,
    and a ``REQUIRE_PASSWORD_CHANGE_DAYS`` of 0 or less matches nobody.
    """
    lifetime_days = settings.REQUIRE_PASSWORD_CHANGE_DAYS
    if lifetime_days <= 0:
        return (false(),)
    latest_change = _naive_utc_now() - timedelta(days=lifetime_days - EXPIRING_WINDOW_DAYS)
    return (
        col(User.last_changed_password_date).is_not(None),
        col(User.last_changed_password_date) <= latest_change,
    )


async def count_passwords_expiring(db: AsyncSession) -> int:
    return await _count(
        db,
        select(func.count()).select_from(User).where(*password_expiring_clauses()),
    )


async def count_roles(db: AsyncSession) -> int:
    return await _count(db, select(func.count()).select_from(Role))


async def count_role_groups(db: AsyncSession) -> int:
    return await _count(db, select(func.count()).select_from(RoleGroup))


async def count_permissions(db: AsyncSession) -> int:
    return await _count(db, select(func.count()).select_from(Permission))


async def count_permission_groups(db: AsyncSession) -> int:
    return await _count(db, select(func.count()).select_from(PermissionGroup))


async def role_distribution(db: AsyncSession) -> list[RoleShare]:
    """One count per role a user holds. A user in two roles is counted in each, once."""
    statement = (
        select(col(Role.name), func.count(col(UserRole.user_id)))
        .join(UserRole, col(UserRole.role_id) == col(Role.id))
        .group_by(col(Role.id), col(Role.name))
        .order_by(col(Role.name))
    )
    rows = (await db.exec(statement)).all()  # type: ignore[call-overload]
    shares: list[RoleShare] = []
    for name, count in rows:
        if not name:
            continue
        shares.append(RoleShare(name=str(name), count=int(count)))
    return shares


async def recent_sign_ins(db: AsyncSession, limit: int = SIGN_IN_LIMIT) -> list[SignInRow]:
    """The newest sign-in events (password and OAuth2) joined to the user who signed in."""
    statement = (
        select(
            col(AuditLog.timestamp),
            col(User.id),
            col(User.first_name),
            col(User.last_name),
            col(User.email),
        )
        .join(User, col(User.id) == col(AuditLog.actor_id))
        .where(col(AuditLog.action).in_(SIGN_IN_ACTIONS))
        .order_by(col(AuditLog.timestamp).desc(), col(AuditLog.id).desc())
        .limit(limit)
    )
    rows = (await db.exec(statement)).all()  # type: ignore[call-overload]
    sign_ins: list[SignInRow] = []
    for timestamp, user_id, first_name, last_name, email in rows:
        sign_ins.append(
            SignInRow(
                id=user_id,
                name=_display_name(first_name, last_name, email),
                email=email,
                signed_in_at=_as_utc(timestamp),
            )
        )
    return sign_ins
