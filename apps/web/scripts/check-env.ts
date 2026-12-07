const target = process.argv[2] || 'staging';
const required = ['DATABASE_URL', 'CLERK_SECRET_KEY', 'TOGGLE_SIGNING_SECRET'];
const missing = required.filter((k) => !process.env[k]?.trim());
if (missing.length > 0) {
  console.error(`[toggle] ${target} env check failed; missing: ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`[toggle] ${target} env check passed`);
