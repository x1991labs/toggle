# @x1991/toggle-cli

The `toggle` command for [Toggle](https://toggle.x1991labs.com) feature flags. Sign in, create and roll out flags, schedule changes and gradual rollouts, find where a flag is used in your code, write SDK keys straight into your env file without printing them, and generate TypeScript types for your flags. Every command takes `--json`, so coding agents can drive it too.

Requires Node.js 20 or later.

```bash
npm install -g @x1991/toggle-cli
```

```bash
toggle login
toggle flags create new-checkout --name "New checkout"
toggle keys create --env development --write .env.local
toggle verify --file .env.local
toggle flags on new-checkout --env development
toggle types --out src/toggle-flags.d.ts
```

Roll out over time, change many flags at once, and clean up:

```bash
toggle flags ramp new-checkout --env production --preset week --yes      # 1%, 10%, 50%, 100% over a week
toggle flags schedule new-checkout --env production --at "fri 09:00" --on --yes
toggle flags bulk off checkout-v2 search-v2 --env production
toggle flags refs new-checkout --removal-plan --env production          # where it is used, and how to remove it
```

Turning a flag on, rolling it out, scheduling either, or copying targeting into a protected environment asks for `--yes`. Turning a flag off never does, so it always works as a kill switch.

`verify` reads `--file`. The old `--env-file` name was removed in 0.2.0.

Full reference: [toggle.x1991labs.com/docs/cli](https://toggle.x1991labs.com/docs/cli)

MIT licensed.
