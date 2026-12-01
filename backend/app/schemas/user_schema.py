from datetime import datetime
from enum import Enum
from typing import Any, List  # Added List import back
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field  # Added ConfigDict import

from app.models.user_model import User, UserBase
from app.utils.partial import optional

# Removed unused SQLModel import


# What crud.user.create / create_with_role need besides the password. There is
# deliberately no password field: CRUD takes the hash only from the
# AcceptedPassword that password_policy.accept_initial_password returns (#272),
# so internally built create payloads never carry a plaintext.
class IUserCreateFields(UserBase):
    role_id: list[UUID] | None = None
    last_changed_password_date: datetime | None = None
    number_of_failed_attempts: int | None = 0  # Adding the missing field with default value
    verified: bool = False  # Add verified field, default to False
    roles: list[dict[str, Any]] | None = None  # Adding roles field


# Properties to receive via API on creation
class IUserCreate(IUserCreateFields):
    # No min_length here: the policy lives in settings and is applied by
    # password_policy.accept_initial_password in the admin create endpoint (#198).
    # CRUD never reads this field; it takes the AcceptedPassword instead (#272).
    password: str


# Properties for user registration
class UserRegister(BaseModel):
    email: EmailStr
    # No min_length here: the policy lives in settings (PASSWORD_MIN_LENGTH is
    # 12) and is applied by password_policy.accept_initial_password. A
    # schema-level 8 was a second, looser rule that contradicted it and
    # answered 422 with no indication of which policy rule failed (#192).
    password: str
    first_name: str | None = None
    last_name: str | None = None


# Properties for email verification
class VerifyEmail(BaseModel):
    token: str


# Properties to receive via API on update
@optional()
class IUserUpdate(UserBase):
    # Let @optional handle making fields optional, remove conflicting '| None'
    first_name: str
    last_name: str
    email: EmailStr
    is_active: bool
    is_superuser: bool
    role_id: list[UUID] | None = None
    contact_phone: str | None = None
    # Optional: a supplied password goes through password_policy.change_password
    # in the admin update endpoint (#198, #271). Blank / omitted means leave as-is.
    password: str


class IUserRead(UserBase):
    id: UUID
    roles: list[dict[str, Any]]  # Change to accept role objects instead of strings
    permissions: list[str] | None = []  # Add permissions field
    # Computed on read from the last change and REQUIRE_PASSWORD_CHANGE_DAYS,
    # never stored (#425). None when the password does not expire.
    password_expires_at: datetime | None = None

    # This usage is standard for Pydantic v2/SQLModel
    model_config = {  # Changed from SQLModel.Config(...) to a dictionary
        "from_attributes": True,
        "json_schema_extra": {
            "example": {
                "id": "e7954260-7873-4f90-836a-30eda72b89b8",
                "email": "user@example.com",
                "is_active": True,
                "is_superuser": False,
                "first_name": "John",
                "last_name": "Doe",
                "roles": [
                    {
                        "id": "a1b2c3d4-e5f6-7890-1234-567890abcdef",
                        "name": "user",
                        "description": "A standard user",
                        "permissions": [
                            {
                                "id": "09876543-2109-8765-4321-fedcba098765",
                                "name": "read_own_data",
                                "description": "Can read own data",
                                "group_id": "g1h2i3j4-k5l6-m7n8-o9p0-q1r2s3t4u5v6",
                            }
                        ],
                        "role_group_id": "r1s2t3u4-v5w6-x7y8-z9a0-b1c2d3e4f5g6",
                    }
                ],
                "permissions": ["read_own_data"],  # Added example for permissions
            }
        },
    }


class IUserReadWithSignIn(IUserRead):
    """``IUserRead`` plus the user's last sign-in time (#454).

    Only the users list and user read responses use it. ``None`` means the user
    has never signed in. Other responses stay on ``IUserRead`` so they do not
    send a ``null`` that would read the same way.
    """

    last_login_at: datetime | None = None


@optional()
class IUserOutput(BaseModel):
    model_config = ConfigDict({})


class IUserOutputPaginated(BaseModel):
    data: list[User] | None = None
    total: int | None = None
    count: int | None = None
    pagination: dict[str, Any] = {}


class IUserOutputPaginatedSchema(BaseModel):
    data: IUserOutputPaginated | None = None
    status: str | None = None
    message: str | None = None


class IUserLoginSchema(BaseModel):
    id: int | None = None
    first_name: str | None = None
    last_name: str | None = None
    email: EmailStr | None = None
    is_active: bool = False
    verified: bool = False
    is_superuser: bool = False
    needs_to_change_password: bool = False
    contact_phone: str | None = None
    number_of_failed_attempts: int | None = None
    role: list[str] | None = None
    permissions: list[str] | None = None


class IUserStatus(str, Enum):
    active = "active"
    inactive = "inactive"


class IVerifyEmail(BaseModel):
    token: str = Field(..., description="Verification token received via email")
    email: EmailStr = Field(..., description="Email address of the user to verify")


# Schemas for password reset functionality
class PasswordResetRequest(BaseModel):
    """Schema for requesting a password reset"""

    email: EmailStr = Field(..., description="Email address of the user requesting password reset")


class IUserRoleAssign(BaseModel):
    user_id: str
    role_ids: List[str]
