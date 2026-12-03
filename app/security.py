# security.py
#
# Every API route (except /auth/*) needs "Authorization: Bearer <access_token>",
# the token /auth/login returns. The token is verified locally against the
# Supabase project's public signing key (JWKS, fetched once and cached), so it
# costs about 1 ms instead of a call to Supabase. Identity always comes from
# the verified token, never from a user_id the browser sends.
import time
from dataclasses import dataclass, field

import jwt
from fastapi import Depends, Header, HTTPException

from app.supabase_client import SUPABASE_KEY, SUPABASE_URL, user_db

_jwks = jwt.PyJWKClient(
    f"{SUPABASE_URL}/auth/v1/.well-known/jwks.json",
    headers={"apikey": SUPABASE_KEY},
    cache_keys=True,
)
_ISSUER = f"{SUPABASE_URL}/auth/v1"

# Roles rarely change; cache them briefly to avoid a DB call on every request.
_ROLE_TTL_SECONDS = 300
_role_cache: dict[str, tuple[str | None, float]] = {}


@dataclass
class CurrentUser:
    id: str
    token: str
    db: object = field(repr=False)  # PostgREST client acting as this user

    @property
    def role(self) -> str | None:
        cached = _role_cache.get(self.id)
        if cached and cached[1] > time.monotonic():
            return cached[0]
        res = self.db.table("users").select("role").eq("id", self.id).execute()
        role = res.data[0]["role"] if res.data else None
        _role_cache[self.id] = (role, time.monotonic() + _ROLE_TTL_SECONDS)
        return role


def _unauthorized(detail: str):
    return HTTPException(status_code=401, detail=detail, headers={"WWW-Authenticate": "Bearer"})


def get_current_user(authorization: str | None = Header(default=None)):
    if not authorization or not authorization.lower().startswith("bearer "):
        raise _unauthorized("Not logged in")
    token = authorization[7:].strip()

    try:
        signing_key = _jwks.get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["ES256", "RS256"],
            audience="authenticated",
            issuer=_ISSUER,
            options={"require": ["exp", "sub"]},
        )
    except jwt.ExpiredSignatureError:
        raise _unauthorized("Session expired, please log in again")
    except (jwt.PyJWTError, jwt.PyJWKClientError):
        raise _unauthorized("Invalid session, please log in again")

    # The per-request client uses the shared connection pool, so there is
    # nothing to close here.
    return CurrentUser(id=claims["sub"], token=token, db=user_db(token))


def require_roles(*roles: str):
    """Dependency: the logged-in user must have one of these roles."""
    def check(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        if user.role not in roles:
            raise HTTPException(status_code=403, detail="Not allowed for your role")
        return user
    return check


def ensure_self(user: CurrentUser, user_id: str | None):
    """A user_id sent by the browser must be the logged-in user's own id."""
    if user_id is not None and user_id != user.id:
        raise HTTPException(status_code=403, detail="You can only act as yourself")
