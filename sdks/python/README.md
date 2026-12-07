# toggle-sdk

Toggle feature flags for Python servers. The SDK downloads your environment's ruleset and evaluates
flags in memory, so a flag check makes no network call. Results are bit-for-bit identical to the
TypeScript engine (`@x1991/toggle-engine`): same hashing, same rollout buckets, same reasons.

Python 3.9 or newer. No dependencies.

```bash
pip install toggle-sdk
```

## Quick start

```python
from toggle_sdk import Toggle

toggle = Toggle()  # reads the server key (tgl_srv_...) from TOGGLE_SDK_KEY
toggle.wait_for_initialization(timeout=5)

if toggle.bool("new-checkout", False, {"key": user.id, "attributes": {"plan": user.plan}}):
    ...

toggle.close()  # on shutdown: stops polling and sends the last telemetry counts
```

Evaluation never raises. Until the ruleset loads, or if a flag is missing or has a different type,
you get your default back; `toggle.detail(...)` tells you why.

```python
d = toggle.detail("new-checkout", False, {"key": "user_42"})
d.value, d.variation, d.reason, d.error_code
```

For unit tests:

```python
from toggle_sdk.testing import TestClient

toggle = TestClient(flags={"new-checkout": True})
```

Full documentation: https://toggle.x1991labs.com/docs/sdk-python

## Development

```bash
python -m pytest                          # or: python -m unittest discover tests
node scripts/generate_vectors.mjs         # regenerate tests/vectors.json from the TypeScript engine
```

`tests/vectors.json` holds over 2,500 evaluation cases produced by the TypeScript engine. The Python
engine must reproduce every one of them.
