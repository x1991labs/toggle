-- Per-environment Ed25519 ruleset signing keys.
--
-- Rulesets were signed with HMAC under one platform secret, so customers could
-- not verify them. Each environment now gets its own Ed25519 key pair, created
-- lazily the first time the environment's ruleset is compiled.
--
-- * signing_public_key       raw 32-byte public key, base64url. Shown to customers.
-- * signing_key_id           "ed25519-" + first 16 hex chars of SHA-256(public key).
-- * signing_private_key_enc  PKCS#8 private key sealed with AES-256-GCM under a key
--                            derived (HKDF-SHA256) from TOGGLE_SIGNING_SECRET, with
--                            the environment id as additional data. Never stored plain.
-- * signing_key_created_at   epoch ms of the current key (set again on rotation).

alter table toggle.environments add column if not exists signing_public_key text;
alter table toggle.environments add column if not exists signing_key_id text;
alter table toggle.environments add column if not exists signing_private_key_enc text;
alter table toggle.environments add column if not exists signing_key_created_at bigint;

-- Which key signed each stored snapshot (null for HMAC-era snapshots).
alter table toggle.ruleset_snapshots add column if not exists signing_key_id text;

insert into toggle.schema_migrations (name) values ('20261206000500_toggle_ruleset_signing_keys')
on conflict (name) do nothing;
