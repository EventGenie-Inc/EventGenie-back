// ─────────────────────────────────────────
//  LOAD-TEST SWITCHES (EG-80) — refused on every deployed server
//
//  Running a stadium-sized load test needs the backend pointed at fakes: a
//  fake Paystack, a fake Resend, Firebase's own emulator switch, and a plain
//  local Postgres. Each of those is a hole in production (a fake Paystack
//  confirms payments nobody made; with FIREBASE_AUTH_EMULATOR_HOST set, the
//  Firebase SDK accepts unsigned ID tokens), so they are decided here, once:
//
//   - every switch needs LOAD_TEST=1 beside it, and
//   - LOAD_TEST or any switch on a deployed server stops it from starting.
//
//  "Deployed" is any one of: NODE_ENV=production, STORAGE_ENV staging or
//  prod, or Render's own RENDER variable (which covers the dev service).
//  Under LOAD_TEST the database is DATABASE_URL_LOAD_TEST and nothing else,
//  and it must be on this machine (resolve-database-url.util.ts).
//
//  Every module that reads a switch calls this as it loads (the Paystack
//  client, Firebase, the Prisma client), so app.ts cannot load past one,
//  whatever it imports first. An empty value counts as unset. See
//  load-test/README.md.
// ─────────────────────────────────────────

export type Env = Record<string, string | undefined>;

export const LOAD_TEST_ENV = 'LOAD_TEST';

// Two of these are read by an SDK straight from the environment, never by
// our code: Firebase Admin's and Resend's.
export const LOAD_TEST_SWITCHES = [
  'PAYSTACK_BASE_URL',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'RESEND_BASE_URL',
  'DATABASE_URL_LOAD_TEST',
] as const;

const isSet = (value: string | undefined): boolean => !!value?.trim();

const deployedBecause = (env: Env): string | null => {
  if (env['NODE_ENV'] === 'production') return 'NODE_ENV=production';
  if (env['STORAGE_ENV'] === 'staging' || env['STORAGE_ENV'] === 'prod') return `STORAGE_ENV=${env['STORAGE_ENV']}`;
  if (isSet(env['RENDER'])) return 'running on Render';
  return null;
};

// Throws unless the load-test settings are all absent, or are all allowed.
// Names variables only, never a value.
export const assertLoadTestConfigAllowed = (env: Env = process.env): void => {
  const switches = LOAD_TEST_SWITCHES.filter((name) => isSet(env[name]));
  const present = [...(isSet(env[LOAD_TEST_ENV]) ? [LOAD_TEST_ENV] : []), ...switches];
  if (present.length === 0) return;

  const deployed = deployedBecause(env);
  if (deployed) {
    throw new Error(`${present.join(', ')} must never be set on a deployed server (${deployed}): load-test settings only.`);
  }
  if (env[LOAD_TEST_ENV] !== '1') {
    throw new Error(`${present.join(', ')} can only be used with ${LOAD_TEST_ENV}=1 (load-test/README.md).`);
  }
};

export const isLoadTest = (env: Env = process.env): boolean => {
  assertLoadTestConfigAllowed(env);
  return env[LOAD_TEST_ENV] === '1';
};

// Where Paystack is: the real one, unless a load test names its fake.
export const REAL_PAYSTACK_BASE_URL = 'https://api.paystack.co';

export const paystackBaseUrl = (env: Env = process.env): string => {
  if (!isLoadTest(env)) return REAL_PAYSTACK_BASE_URL;
  const fake = env['PAYSTACK_BASE_URL']?.trim();
  // A load test never falls through to the real Paystack.
  if (!fake) throw new Error('LOAD_TEST=1 needs PAYSTACK_BASE_URL: the fake Paystack.');
  return fake.replace(/\/+$/, '');
};

// The load test's database: this machine's, or a container's in
// load-test/docker-compose.yml. Never a remote host.
const LOCAL_DATABASE_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'postgres', 'pgbouncer']);

export const loadTestDatabaseUrl = (env: Env = process.env): string => {
  const url = env['DATABASE_URL_LOAD_TEST']?.trim();
  if (!url) throw new Error('LOAD_TEST=1 needs DATABASE_URL_LOAD_TEST: there is no fallback to another database.');
  if (!LOCAL_DATABASE_HOSTS.has(new URL(url).hostname.toLowerCase())) {
    throw new Error('DATABASE_URL_LOAD_TEST must be a local database (load-test/docker-compose.yml). Refusing to load-test a remote one.');
  }
  return url;
};
