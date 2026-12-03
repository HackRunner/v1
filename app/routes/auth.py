import secrets
import string
from typing import Literal

from fastapi import APIRouter, HTTPException
# supabase>=2.x raises supabase_auth errors; the old standalone `gotrue` package
# defines a different AuthApiError class, so catching that one never matched.
from supabase_auth.errors import AuthApiError, AuthError
from pydantic import BaseModel

from app.supabase_client import new_client

router = APIRouter()


class SignupRequest(BaseModel):
    email: str
    password: str
    role: Literal["student", "teacher", "developer"]  # rejects any other value with 422
    name: str

class LoginRequest(BaseModel):
    email: str
    password: str


@router.post("/signup")
def signup(req: SignupRequest):
    # A client for this request only: signing up logs it in as the new user,
    # which must never leak into other requests.
    supabase = new_client()

    # Step 1: Create user in Supabase Auth
    try:
        auth_res = supabase.auth.sign_up({
            "email": req.email,
            "password": req.password
        })
    except AuthApiError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    user = auth_res.user
    if not user:
        raise HTTPException(status_code=400, detail="Signup failed — no user returned")

    # Step 2: Insert role into users table
    # Kept separate so a DB failure doesn't get confused with an auth failure.
    # Note: if this fails, an orphaned auth user may exist — monitor 500s here.
    profile = {
        "id": user.id,
        "email": req.email,
        "role": req.role,
        "name": req.name
    }
    # Teachers get a class code that students use in /student/join-class
    class_code = None
    if req.role == "teacher":
        alphabet = string.ascii_uppercase + string.digits
        class_code = "".join(secrets.choice(alphabet) for _ in range(6))
        profile["class_code"] = class_code

    try:
        supabase.table("users").insert(profile).execute()
    except Exception as e:
        # Auth user was created but profile insert failed — log clearly
        raise HTTPException(
            status_code=500,
            detail=f"User auth created but profile insert failed: {str(e)}"
        )

    return {
        "message": "User created",
        "user_id": user.id,
        "role": req.role,
        "class_code": class_code
    }


@router.post("/login")
def login(req: LoginRequest):
    # A client for this request only (see signup).
    supabase = new_client()

    # Step 1: Authenticate credentials
    try:
        res = supabase.auth.sign_in_with_password({
            "email": req.email,
            "password": req.password
        })
    except AuthApiError as e:
        # Only a real credentials failure is "invalid credentials". Supabase also
        # rate-limits sign-ins per IP (429); reporting that as a wrong password
        # sends people hunting for a typo that isn't there.
        if e.status == 429 or e.code == "over_request_rate_limit":
            raise HTTPException(status_code=429, detail="Too many login attempts from this network. Wait a few minutes, then try again.")
        if e.code == "email_not_confirmed":
            raise HTTPException(status_code=403, detail="Email confirmation required")
        if e.status >= 500:
            raise HTTPException(status_code=503, detail="The login service is not responding. Try again in a moment.")
        raise HTTPException(status_code=401, detail="Invalid credentials")
    except AuthError:
        # Network problem between this server and Supabase Auth (retryable)
        raise HTTPException(status_code=503, detail="The login service is not responding. Try again in a moment.")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))  # temporarily

    user = res.user
    session = res.session

    if not user:
        raise HTTPException(status_code=401, detail="Invalid credentials")

    # Step 2: Check session (e.g. email confirmation may be required)
    if not session:
        raise HTTPException(status_code=403, detail="Email confirmation required")

    # Step 3: Fetch role from users table
    try:
        user_data = supabase.table("users") \
            .select("*") \
            .eq("id", user.id) \
            .execute()
    except Exception as e:
        raise HTTPException(status_code=500, detail="Failed to fetch user profile")

    # Guard against missing profile row
    if not user_data.data:
        raise HTTPException(status_code=404, detail="User profile not found")

    role = user_data.data[0]["role"]

    return {
        "user_id": user.id,
        "email": user.email,
        "role": role,
        "class_code": user_data.data[0].get("class_code"),
        "access_token": session.access_token
    }