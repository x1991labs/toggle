---
title: Python SDK
description: Local flag evaluation for Python servers, identical to the TypeScript engine, with signed rulesets, counts-only telemetry and a test client.
order: 3.5
---

# Python SDK

`toggle-sdk` downloads your environment's ruleset and evaluates flags in memory, so a flag check makes
no network call. It is a port of the TypeScript engine and gives the same results for the same ruleset
and context: same hashing, same rollout buckets, same reasons and error codes. It is for servers: use a
server key (`tgl_srv_...`).

Python 3.9 or newer. It has no dependencies: HTTP uses `urllib`, and Ed25519 signature checks are pure
Python.

```bash
pip install toggle-sdk
```

## Quick start

```python
from toggle_sdk import Toggle

toggle = Toggle()  # reads the server key from TOGGLE_SDK_KEY
toggle.wait_for_initialization(timeout=5)  # raises ToggleError if nothing loaded

enabled = toggle.bool("new-checkout", False, {"key": user.id, "attributes": {"plan": user.plan}})
```

Evaluation never raises. If the ruleset is not loaded, the flag is missing, or its type does not match
the default, you get the default back and `detail()` tells you why. If you would rather start with
defaults than fail, use `toggle.ready(timeout=5)`, which returns `ReadyResult(status, error)` and never
raises.

A context is a dict with a `key`, an optional `kind` (default `"user"`) and optional `attributes`. A
plain string is shorthand for `{"key": "..."}`. [Feature flags in Python, FastAPI and Django](/guides/feature-flags-python) has fuller examples, including tests.

### Flask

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

### FastAPI

```python
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from toggle_sdk import Toggle

@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.toggle = Toggle()
    app.state.toggle.ready(timeout=5)
    yield
    app.state.toggle.close()

app = FastAPI(lifespan=lifespan)

@app.get("/checkout")
def checkout(request: Request, user_id: str):
    return {"new": request.app.state.toggle.bool("new-checkout", False, {"key": user_id})}
```

Evaluation is in memory and fast, so calling it from `async def` handlers is fine. `ready()` and
`wait_for_initialization()` block; call them once at startup.

### Django

```python
# myapp/flags.py
from toggle_sdk import Toggle

toggle = Toggle()

# myapp/views.py
from .flags import toggle

def checkout(request):
    if toggle.bool("new-checkout", False, {"key": str(request.user.pk)}):
        ...
```

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `sdk_key` | `TOGGLE_SDK_KEY` | Server key. Read from the environment when not passed. |
| `base_url` | `https://toggle.x1991labs.com` | Where to fetch rulesets from. |
| `context` | `{"key": "anonymous"}` | Context used when a call passes none. |
| `bootstrap` | none | A ruleset (dict or JSON string) to start with. Usable immediately. |
| `offline` | `False` | Never use the network. Flags come from `bootstrap` only. |
| `refresh_interval` | `30.0` | Seconds between polls. `0` fetches once and stops. |
| `telemetry` | `True` with a key | Send evaluation counts. |
| `telemetry_flush_interval` | `15.0` | Seconds between telemetry sends. `0` turns the timer off; call `flush_telemetry()` yourself. |
| `signing_public_key` | none | The environment's Ed25519 public key. Rulesets not signed by it are rejected. |
| `on_error` | none | Called with every `ToggleError` (network, key, signature, telemetry), from the background thread. |
| `request_timeout` | `10.0` | Seconds before an HTTP request gives up. |

## Methods

| Method | What it does |
| --- | --- |
| `bool` / `string` / `number` / `json(key, default, context=None)` | The flag's value, or `default`. |
| `detail(key, default, context=None)` | `EvaluationDetail` with `value`, `variation`, `reason`, `rule_id`, `bucket`, `flag_version`, `error_code`. `to_dict()` gives the TypeScript shape. |
| `all_flags(context=None, record_exposure=False)` | Evaluates every flag. Not counted in telemetry unless `record_exposure=True`. |
| `ready(timeout=5.0)` | Starts the client and waits for the first ruleset. Returns `ReadyResult`; never raises. `None` waits forever. |
| `wait_for_initialization(timeout=5.0)` | Same, but raises `ToggleError` unless ready. |
| `refresh()` | Fetches the ruleset now (conditional on the ETag). `True` if it changed. |
| `flush_telemetry()` | Sends buffered counts now. |
| `close()` | Stops polling and sends the remaining counts. Also works as a context manager (`with Toggle() as toggle:`). |
| `is_ready()`, `ruleset`, `etag`, `apply_bootstrap(ruleset)` | Current state, and applying a newer trusted ruleset. |

`reason` is one of `OFF`, `TARGET_MATCH`, `RULE_MATCH`, `PREREQUISITE_FAILED`, `FALLTHROUGH`,
`FLAG_NOT_FOUND`, `TYPE_MISMATCH` or `ERROR`.

## How it runs

- **Start.** Creating a client does no network work. It starts on the first evaluation, `ready()`,
  `wait_for_initialization()` or `start()`. Until a ruleset loads, flags return their defaults.
- **Polling.** One daemon thread per client fetches `/api/v1/sdk/ruleset` with `If-None-Match`, so an
  unchanged ruleset costs a `304`. After a failure it backs off exponentially with jitter, and waits at
  least as long as `Retry-After` on a `429` or `503`. If the first fetch fails it is retried 3 times.
- **Ordering.** A ruleset older than the one already loaded is ignored.
- **Threads.** Every method is safe to call from any thread. Evaluation reads the current ruleset without
  taking a lock.
- **Forking servers.** Gunicorn and uWSGI workers can share a client created before the fork: each worker
  starts its own polling thread on first use and keeps the ruleset it inherited.
- **Shutdown.** Call `close()` to send the last telemetry counts. Clients still open at interpreter exit
  are closed by an `atexit` hook.
- **Redirects** are not followed, so the SDK key is never sent to another URL. Set `base_url` to the
  final address.
- **Streaming** (server-sent events) is not supported in the Python SDK. Polling every 30 seconds is the
  update path; lower `refresh_interval` if you need changes sooner.

Log messages go to the `toggle_sdk` logger, which is silent unless your application configures logging.

## Verifying rulesets

Every ruleset Toggle serves is signed with the environment's Ed25519 key (`X-Toggle-Signature:
ed25519=<signature>` and `X-Toggle-Key-Id`). Copy the public key from the Environments page, or read
`signingPublicKey` from `GET /api/v1/sdk/verify`, and pass it in:

```python
toggle = Toggle(signing_public_key=os.environ["TOGGLE_SIGNING_PUBLIC_KEY"])
```

With a key set, a ruleset that is unsigned or signed by another key is rejected with `SIGNATURE_INVALID`,
and the client keeps serving the last ruleset it verified. If the environment's key was rotated, the
error names both key ids. `bootstrap` rulesets come from your code and are not checked.

Verification is pure Python (RFC 8032 Ed25519, checked against the RFC test vectors and against
signatures made by the TypeScript engine). It runs only when a new ruleset arrives and takes a few
milliseconds. To check a ruleset by hand:

```python
from toggle_sdk import verify_ruleset

ok = verify_ruleset(ruleset_dict, response.headers["X-Toggle-Signature"], public_key)
```

## Testing

`TestClient` has the same API, serves fixed values, and never touches the network:

```python
from toggle_sdk.testing import TestClient

toggle = TestClient(flags={"new-checkout": True, "rate-limit": 60})
toggle.bool("new-checkout", False)  # True
toggle.set_flag("new-checkout", False)
toggle.remove_flag("rate-limit")  # now returns the default with FLAG_NOT_FOUND

# Pin details for code that reads reasons or variations:
TestClient(
    flags={"checkout": "treatment"},
    details={"checkout": {"variation": "b", "reason": "RULE_MATCH", "rule_id": "beta"}},
)
```

Missing flags and defaults of the wrong type behave exactly as in production. To test against a real
ruleset without the network, use `Toggle(offline=True, bootstrap=ruleset_dict)`.

## Telemetry

Telemetry sends only counts: flag key, variation key and how many times it was served, to
`/api/v1/sdk/telemetry`, in batches of at most 500 entries. Context keys and attributes never leave your
process. On `429`, `5xx` or a network error the counts are kept for the next send (the buffer is capped);
a batch the server rejects with another `4xx` is dropped and reported once.

## Errors

`on_error` receives `ToggleError` objects, and `wait_for_initialization()` raises them. `error.code` is one
of `UNAUTHORIZED`, `HTTP_ERROR`, `NETWORK_ERROR`, `INVALID_RULESET`, `SIGNATURE_INVALID`,
`SIGNING_KEY_INVALID`, `NOT_CONFIGURED`, `TIMEOUT`, `CLOSED` or `TELEMETRY_REJECTED`, and `error.status`
holds the HTTP status when there was one.

On `401` or `403` the client stops all network activity and reports `UNAUTHORIZED`: check
`TOGGLE_SDK_KEY` (it must be a server key for the right environment), then create a new client.

Evaluation details can carry `error_code="BUCKET_BY_MISSING"` without being an error: the flag's default
rollout buckets by an attribute (for example `orgId`) the context does not have, so the off variation was
served. Add the attribute to the context to put it in the rollout.

## How parity is guaranteed

The Python engine is a line-by-line port of `@x1991/toggle-engine` that reproduces JavaScript behaviour
where Python differs: numbers compare and print as JavaScript numbers (so `42` and `42.0` bucket the same),
`True` is never equal to `1`, object keys iterate in JavaScript order, and strings hash as the UTF-8 bytes
JavaScript would produce.

The repository has a script that runs the built TypeScript engine over more than 2,500 generated cases (every
operator, segments, prerequisites, rollouts with and without `bucketBy`, context kinds, off flags,
malformed flags, every value type) and records its answers, plus MurmurHash3, semver, canonical JSON and
signature vectors. The Python test suite must reproduce every recorded answer exactly, and the vectors are
regenerated whenever the engine changes.
