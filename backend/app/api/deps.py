"""
This module contains the dependency injection utilities
used across the FastAPI application.
"""

from collections.abc import AsyncGenerator, Coroutine
from typing import Any, Callable, Optional

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from fastapi_csrf_protect import CsrfProtect
from redis.asyncio import Redis
from sqlmodel.ext.asyncio.session import AsyncSession

from app import crud
from app.core.config import Settings, settings
from app.core.rate_limit import remember_authenticated_identity
from app.db.session import SessionLocal, get_redis_client
from app.models.user_model import User
from app.utils import sessions
from app.utils.sanitization import InputSanitizer
from app.utils.user_utils import password_change_required

# Import CSRF protection for dependency injection
csrf_protect = None  # Will be set by main.py during startup

# Ensure Permission model and relationship attributes are correctly imported/handled
# from app.models.permission_model import Permission # If direct import is needed
# from app.schemas.role_schema import IRoleEnum # If still used elsewhere or for default roles


reusable_oauth2 = OAuth2PasswordBearer(tokenUrl=f"{settings.API_V1_STR}/auth/access-token")


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """
    Get database session for dependency injection.
    Uses AsyncSession to ensure all database operations occur within proper async context.
    """
    async with SessionLocal() as session:
        try:
            yield session
        finally:
            await session.close()


def get_settings_dependency() -> Settings:
    return settings


# Alias for get_db to maintain consistent naming
get_async_db = get_db


# The 403 body for a user holding a temporary password (#273, ADR 0014). The
# SPA matches on ``code``. The message must not mention a token or CSRF: the
# SPA's 403 handler reads those words as a CSRF retry or a logout.
PASSWORD_CHANGE_REQUIRED_DETAIL = {
    "code": "password_change_required",
    "message": "Password change required.",
}

# The 403 detail for each reason the Session module refuses an access token.
_ACCESS_REFUSALS = {
    sessions.RejectReason.MISSING_SUBJECT: "User identifier not found in token.",
    sessions.RejectReason.INVALID_SUBJECT: "Invalid user identifier in token.",
    sessions.RejectReason.NOT_ACCEPTED: "Could not validate credentials, token invalid or revoked.",
}


def get_current_user(
    required_permissions: Optional[list] = None,
    allow_pending_password_change: bool = False,
) -> Callable[..., Coroutine[Any, Any, User]]:
    """Authenticate the bearer token and authorize the caller.

    A user whose ``needs_to_change_password`` is set (an administrator chose
    their password), or whose password has expired
    (``REQUIRE_PASSWORD_CHANGE_DAYS``), is refused with 403
    ``password_change_required`` unless the route passes
    ``allow_pending_password_change=True``. Restriction is the default so a new
    route cannot forget it. Only change password, logout, logout all and
    ``GET /users/me`` opt in (ADR 0014, ADR 0016).
    """

    async def current_user(
        request: Request,
        access_token: str = Depends(reusable_oauth2),
        redis_client: Redis = Depends(get_redis_client),
        db_session: AsyncSession = Depends(get_db),
    ) -> User:
        try:
            user_id = await sessions.accepts(access_token, redis_client=redis_client)
        except sessions.SessionRejected as rejected:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=_ACCESS_REFUSALS[rejected.reason],
            )

        # Use eager loading to ensure roles and permissions are loaded
        user_from_db = await crud.user.get_with_roles_permissions(id=user_id, db_session=db_session)

        if not user_from_db:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found.")

        # Inactive users are refused by the allowlist: disable and delete end
        # their sessions before the response (#281, ADR 0011 decision 1).
        # Login still refuses an inactive account on its own.

        remember_authenticated_identity(request, user_from_db.id)

        # Before the superuser return: a temporary or expired password
        # restricts superusers too. Read from the row, never from a token claim.
        if password_change_required(user_from_db) and not allow_pending_password_change:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=PASSWORD_CHANGE_REQUIRED_DETAIL,
            )

        if hasattr(user_from_db, "is_superuser") and user_from_db.is_superuser:
            return user_from_db

        if required_permissions:
            user_perms_set: set[str] = set()
            if hasattr(user_from_db, "roles") and user_from_db.roles:
                for role in user_from_db.roles:
                    # Ensure role.permissions is loaded (might require eager loading in CRUD)
                    if hasattr(role, "permissions") and role.permissions:
                        for perm in role.permissions:
                            if hasattr(perm, "name"):
                                user_perms_set.add(perm.name)

            missing_perms = [p_name for p_name in required_permissions if p_name not in user_perms_set]

            if missing_perms:
                detail_msg = f"Insufficient permissions. Missing: {', '.join(missing_perms)}"
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=detail_msg,
                )

        return user_from_db

    return current_user


def get_input_sanitizer(strict_mode: bool = True, max_length: int = 10000) -> InputSanitizer:
    """
    Get input sanitizer instance for dependency injection.

    Args:
        strict_mode: Whether to use strict sanitization (default: True)
        max_length: Maximum allowed length for input strings (default: 10000)

    Returns:
        InputSanitizer: Configured sanitizer instance
    """
    return InputSanitizer(strict_mode=strict_mode, max_length=max_length)


def get_strict_sanitizer() -> InputSanitizer:
    """
    Get strict input sanitizer for sensitive operations.

    Returns:
        InputSanitizer: Strict sanitizer instance with shorter max length
    """
    return InputSanitizer(strict_mode=True, max_length=5000)


def get_permissive_sanitizer() -> InputSanitizer:
    """
    Get permissive input sanitizer for content that may contain HTML.

    Returns:
        InputSanitizer: Permissive sanitizer instance
    """
    return InputSanitizer(strict_mode=False, max_length=50000)


def set_csrf_protect_instance(csrf_instance: CsrfProtect) -> None:
    """
    Set the global CSRF protect instance.
    Called from main.py during application startup.
    """
    global csrf_protect
    csrf_protect = csrf_instance


def get_csrf_protect() -> CsrfProtect:
    """
    Get the CSRF protection instance for dependency injection.

    Returns:
        CsrfProtect: The CSRF protection instance
    """
    if csrf_protect is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="CSRF protection not initialized",
        )
    return csrf_protect


async def validate_csrf_token(request: Request, csrf: CsrfProtect = Depends(get_csrf_protect)) -> None:
    """
    Validate CSRF token for state-changing operations.

    Args:
        request: The FastAPI request object
        csrf: The CSRF protection instance

    Raises:
        HTTPException: If CSRF token is invalid or missing
    """
    try:
        await csrf.validate_csrf(request)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"CSRF token validation failed: {str(e)}",
        )
