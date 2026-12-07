---
title: Feature flags in Python, FastAPI and Django
description: Add feature flags to a Python server with local evaluation: setup for FastAPI, Django and Flask, threads and forking workers, tests and rollouts.
order: 6
---

# Feature flags in Python, FastAPI and Django

Install `toggle-sdk`, create one `Toggle()` client per process (it reads the server key from `TOGGLE_SDK_KEY`), and check flags with `toggle.bool("flag-key", False, {"key": user_id})`. The client downloads your environment's rules on a background thread and evaluates every flag in memory, so a check makes no network call and returns your default if Toggle can't be reached. It has no dependencies and gives the same answers as the JavaScript SDK for the same user, so a 10% rollout covers the same people in your Python API and your JavaScript front end.

## Install and get a key

```bash
pip install toggle-sdk
npx -y @x1991/toggle-cli login
npx -y @x1991/toggle-cli keys create --env development --kind server --write .env
```

The [CLI](/docs/cli) writes `TOGGLE_SDK_KEY=tgl_srv_...` into `.env` without printing it; make sure the file is in `.gitignore`. The SDK reads the variable from the process environment, so load `.env` the way your project already does (your settings library, `python-dotenv`, or your process manager). Python 3.9 or newer.

The core of it:

```python
from toggle_sdk import Toggle

toggle = Toggle()  # reads TOGGLE_SDK_KEY
toggle.ready(timeout=5)  # waits for the first ruleset; never raises

if toggle.bool("new-checkout", False, {"key": "user_123", "attributes": {"plan": "pro"}}):
    ...
```

A context is a dict with a `key` (a stable user or account id), an optional `kind` (`"user"` by default) and optional `attributes` that targeting rules match on. A plain string is short for `{"key": "..."}`. There are also `string()`, `number()` and `json()` for other flag types, and `detail()` when you want to know why a value was served.

## FastAPI

Create the client when the app starts and close it when it stops, so the last usage counts are sent:

```python
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from toggle_sdk import Toggle


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.toggle = Toggle()
    app.state.toggle.ready(timeout=5)
    yield
    app.state.toggle.close()


app = FastAPI(lifespan=lifespan)


def get_toggle(request: Request) -> Toggle:
    return request.app.state.toggle


@app.get("/checkout")
def checkout(user_id: str, toggle: Toggle = Depends(get_toggle)):
    if toggle.bool("new-checkout", False, {"key": user_id}):
        return {"checkout": "new"}
    return {"checkout": "old"}
```

`ready()` blocks for up to the timeout, once, at startup. After that, evaluation reads the ruleset from memory, so calling it from `async def` handlers is fine. Taking the client through `Depends` also lets tests swap in a test client (below).

## Django

Create the client in a module that is imported once per process:

```python
# myapp/flags.py
from toggle_sdk import Toggle

toggle = Toggle()


def flag_context(request):
    if request.user.is_authenticated:
        return {"key": str(request.user.pk), "attributes": {"staff": request.user.is_staff}}
    return {"key": request.COOKIES.get("visitor_id", "anonymous")}
```

```python
# myapp/views.py
from django.shortcuts import render

from .flags import flag_context, toggle


def checkout(request):
    if toggle.bool("new-checkout", False, flag_context(request)):
        return render(request, "checkout/new.html")
    return render(request, "checkout/old.html")
```

To use flags in templates, add a context processor to `TEMPLATES["OPTIONS"]["context_processors"]`:

```python
# myapp/context_processors.py
from .flags import flag_context, toggle


def flags(request):
    return {"new_nav": toggle.bool("new-nav", False, flag_context(request))}
```

Visitors who aren't signed in need a stable key of their own, such as an id in a long-lived cookie. If they all share `"anonymous"`, a percentage rollout is all or nothing for them.

## Flask

```python
from flask import Flask, g
from toggle_sdk import Toggle

app = Flask(__name__)
toggle = Toggle()


@app.get("/checkout")
def checkout():
    if toggle.bool("new-checkout", False, {"key": g.user.id}):
        return render_new_checkout()
    return render_checkout()
```

## Threads, workers and shutdown

- **Threads.** Every method is safe to call from any thread, and evaluation takes no lock.
- **Gunicorn and uWSGI.** A client created before the workers fork is fine: each worker starts its own polling thread on first use and keeps the ruleset it inherited.
- **Updates.** The client polls every 30 seconds (`refresh_interval`), with `If-None-Match`, so an unchanged ruleset costs a `304`. The Python SDK has no streaming; lower `refresh_interval` if you need changes sooner.
- **Shutdown.** `close()` sends the last counts. Clients still open when the interpreter exits are closed by an `atexit` hook.

## Why a user got a value

```python
detail = toggle.detail("new-checkout", False, {"key": "user_123"})
print(detail.value, detail.variation, detail.reason, detail.bucket)
# for example: True on RULE_MATCH 4211
```

`reason` is one of `OFF`, `TARGET_MATCH`, `RULE_MATCH`, `PREREQUISITE_FAILED`, `FALLTHROUGH`, `FLAG_NOT_FOUND`, `TYPE_MISMATCH` or `ERROR`. `FLAG_NOT_FOUND` usually means a typo in the key, or a key for another environment. `toggle eval new-checkout --env production --user user_123` on the CLI answers the same question from your terminal.

## Tests

`TestClient` has the same methods, serves fixed values and never touches the network. FastAPI also has a `TestClient`, so import Toggle's under another name:

```python
from fastapi.testclient import TestClient
from toggle_sdk.testing import TestClient as ToggleTestClient

from myapp.main import app, get_toggle


def test_new_checkout():
    flags = ToggleTestClient(flags={"new-checkout": True})
    app.dependency_overrides[get_toggle] = lambda: flags
    client = TestClient(app)

    assert client.get("/checkout", params={"user_id": "u1"}).json() == {"checkout": "new"}

    flags.set_flag("new-checkout", False)
    assert client.get("/checkout", params={"user_id": "u1"}).json() == {"checkout": "old"}
```

In Django, patch `myapp.flags.toggle` with a `ToggleTestClient` in the same way. Test both values of every flag.

## Mistakes to avoid

- **A client per request.** It downloads the ruleset every time. Create one per process.
- **A client key.** Python code runs on your servers; use a server key (`tgl_srv_...`).
- **Calling `wait_for_initialization()` at startup without handling `ToggleError`.** It raises if Toggle can't be reached. Use `ready()` if you would rather start with defaults.
- **Different user keys in Python and JavaScript** for the same person, which puts them in different rollout buckets.

## When Toggle is the wrong tool

If you need flags in a Python desktop or command-line app shipped to users, don't ship a server key with it: anyone can read it. Toggle's Python SDK is for servers. Toggle also doesn't compute experiment results; it serves variations and counts how often each was served.

## Related

- [Python SDK](/docs/sdk-python): every option and method, signatures and parity with the TypeScript engine.
- [Concepts](/docs/concepts): environments, keys, targeting and the evaluation order.
- [Percentage rollouts](/guides/percentage-rollout): ramping a flag up safely.
- [Kill switches](/guides/kill-switch): turning a risky path off fast.
- [How Toggle compares](/compare) with LaunchDarkly, Unleash, Flagsmith and PostHog.
