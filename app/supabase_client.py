# supabase_client.py
#
# No shared, logged-in Supabase client: a client that signs in switches its
# Authorization header to that user's token, so one global client made every
# request act as whoever logged in last.
#  - new_client(): a throwaway client for one signup/login call.
#  - user_db(token): a PostgREST client for one request, acting as that user.
import os

import httpx
from dotenv import load_dotenv
from postgrest import SyncPostgrestClient
from supabase import ClientOptions, create_client

load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_KEY")
if not SUPABASE_URL or not SUPABASE_KEY:
    raise ValueError("Supabase environment variables missing")

SUPABASE_URL = SUPABASE_URL.rstrip("/")


def new_client():
    """Fresh client for a single auth call; its session is never shared."""
    return create_client(
        SUPABASE_URL,
        SUPABASE_KEY,
        ClientOptions(persist_session=False, auto_refresh_token=False),
    )


# One connection pool for all database requests, so each request doesn't pay
# for a new TLS connection. It holds no headers: the user's token is sent per
# request by that request's own PostgREST client (below).
_http = httpx.Client(timeout=30)


def user_db(access_token: str) -> SyncPostgrestClient:
    """Database client for one request, authenticated as the token's user."""
    return SyncPostgrestClient(
        f"{SUPABASE_URL}/rest/v1",
        headers={
            "Accept": "application/json",
            "Content-Type": "application/json",
            "apikey": SUPABASE_KEY,
            "Authorization": f"Bearer {access_token}",
        },
        http_client=_http,
    )
