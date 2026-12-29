import { afterEach, describe, it, expect, beforeAll, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import {
  LOAD_TEST_SWITCHES,
  assertLoadTestConfigAllowed,
  isLoadTest,
  loadTestDatabaseUrl,
  paystackBaseUrl,
  REAL_PAYSTACK_BASE_URL,
} from '../../src/shared/load-test/load-test.config.js';
import { resolveDatabaseUrl } from '../../src/shared/prisma/resolve-database-url.util.js';

// EG-80: every load-test switch is refused on a deployed server, and none
// works without LOAD_TEST=1. The rule itself first, then each place that
// uses it, loaded for real in a process of its own.

const FAKE: Record<(typeof LOAD_TEST_SWITCHES)[number], string> = {
  PAYSTACK_BASE_URL: 'http://fakes:4010',
  FIREBASE_AUTH_EMULATOR_HOST: 'fakes:9099',
  RESEND_BASE_URL: 'http://fakes:4020',
  DATABASE_URL_LOAD_TEST: 'postgresql://postgres@localhost:6432/evelope',
};
const DEPLOYED: [string, Record<string, string>][] = [
  ['NODE_ENV=production', { NODE_ENV: 'production' }],
  ['STORAGE_ENV=prod', { NODE_ENV: 'development', STORAGE_ENV: 'prod' }],
  ['STORAGE_ENV=staging', { NODE_ENV: 'development', STORAGE_ENV: 'staging' }],
  ['Render (its dev service too)', { NODE_ENV: 'development', STORAGE_ENV: 'dev', RENDER: 'true' }],
];

describe('the load-test switches', () => {
  it('covers exactly these', () => {
    expect([...LOAD_TEST_SWITCHES].sort()).toEqual(Object.keys(FAKE).sort());
  });

  describe.each(DEPLOYED)('on a deployed server: %s', (_label, server) => {
    it('starts with none of them set, or set to nothing', () => {
      expect(() => assertLoadTestConfigAllowed(server)).not.toThrow();
      expect(() => assertLoadTestConfigAllowed({ ...server, LOAD_TEST: '', PAYSTACK_BASE_URL: ' ' })).not.toThrow();
      expect(paystackBaseUrl(server)).toBe(REAL_PAYSTACK_BASE_URL);
    });

    it.each(['1', '0', 'true'])('refuses LOAD_TEST=%s', (value) => {
      expect(() => isLoadTest({ ...server, LOAD_TEST: value })).toThrow(/never be set on a deployed server/);
    });

    it.each(LOAD_TEST_SWITCHES)('refuses %s, with LOAD_TEST=1 or without', (name) => {
      expect(() => assertLoadTestConfigAllowed({ ...server, [name]: FAKE[name] })).toThrow(new RegExp(`${name}.*never be set on a deployed server`));
      expect(() => assertLoadTestConfigAllowed({ ...server, LOAD_TEST: '1', [name]: FAKE[name] })).toThrow(/never be set on a deployed server/);
    });
  });

  it.each(LOAD_TEST_SWITCHES)('%s needs LOAD_TEST=1 even on a laptop', (name) => {
    const laptop = { NODE_ENV: 'development', [name]: FAKE[name] };
    expect(() => assertLoadTestConfigAllowed(laptop)).toThrow(/only be used with LOAD_TEST=1/);
    expect(() => assertLoadTestConfigAllowed({ ...laptop, LOAD_TEST: 'true' })).toThrow(/only be used with LOAD_TEST=1/);
    expect(() => assertLoadTestConfigAllowed({ ...laptop, LOAD_TEST: '1' })).not.toThrow();
  });

  it('never names a value', () => {
    const secret = 'postgresql://user:hunter2@localhost/x';
    expect(() => assertLoadTestConfigAllowed({ NODE_ENV: 'production', DATABASE_URL_LOAD_TEST: secret })).toThrow(expect.not.stringContaining('hunter2') as unknown as string);
  });

  it('in a load test, Paystack is the fake or nothing: never the real one', () => {
    expect(paystackBaseUrl({ LOAD_TEST: '1', PAYSTACK_BASE_URL: 'http://fakes:4010/' })).toBe('http://fakes:4010');
    expect(() => paystackBaseUrl({ LOAD_TEST: '1' })).toThrow(/needs PAYSTACK_BASE_URL/);
  });

  it('in a load test, the database is a local one or nothing', () => {
    expect(loadTestDatabaseUrl({ DATABASE_URL_LOAD_TEST: FAKE.DATABASE_URL_LOAD_TEST })).toBe(FAKE.DATABASE_URL_LOAD_TEST);
    expect(() => loadTestDatabaseUrl({ DATABASE_URL_DEV: 'postgresql://x@localhost/dev' })).toThrow(/needs DATABASE_URL_LOAD_TEST/);
    for (const host of ['ep-made-up-1234-pooler.eu-central-1.aws.neon.tech', 'localhost.example.com', '10.0.0.5']) {
      expect(() => loadTestDatabaseUrl({ DATABASE_URL_LOAD_TEST: `postgresql://x@${host}/evelope` })).toThrow(/must be a local database/);
    }
  });
});

// Both the app and prisma.config.ts (migrations) choose their database here.
describe('the database chosen', () => {
  const choose = (env: Record<string, string>): string => {
    for (const [name, value] of Object.entries({ DATABASE_URL_PROD: 'postgresql://x@localhost/prod', DATABASE_URL_DEV: 'postgresql://x@localhost/dev', ...env })) vi.stubEnv(name, value);
    return resolveDatabaseUrl({ prod: 'DATABASE_URL_PROD', dev: 'DATABASE_URL_DEV' });
  };
  afterEach(() => vi.unstubAllEnvs());

  it('is the load test’s own under LOAD_TEST=1, and never another', () => {
    expect(choose({ NODE_ENV: 'loadtest', LOAD_TEST: '1', DATABASE_URL_LOAD_TEST: FAKE.DATABASE_URL_LOAD_TEST })).toBe(FAKE.DATABASE_URL_LOAD_TEST);
    expect(() => choose({ NODE_ENV: 'development', LOAD_TEST: '1', DATABASE_URL_LOAD_TEST: '' })).toThrow(/needs DATABASE_URL_LOAD_TEST/);
  });
  it('is refused in production with LOAD_TEST=1, and production’s own without it', () => {
    expect(() => choose({ NODE_ENV: 'production', LOAD_TEST: '1', DATABASE_URL_LOAD_TEST: FAKE.DATABASE_URL_LOAD_TEST })).toThrow(/never be set on a deployed server/);
    expect(choose({ NODE_ENV: 'production', LOAD_TEST: '', DATABASE_URL_LOAD_TEST: '' })).toBe('postgresql://x@localhost/prod');
  });
});

// Each module that uses a switch, imported by a real Node process with that
// environment: the refusal is wired in, not only written down.
describe('each place a switch is used refuses it in production', () => {
  const load = (file: string, env: Record<string, string>): Promise<{ code: number; output: string }> =>
    new Promise((resolve) => {
      const url = pathToFileURL(path.resolve(file)).href;
      execFile(
        process.execPath,
        ['--import', 'tsx', '--input-type=module', '-e', `await import(${JSON.stringify(url)}); console.log('LOADED'); process.exit(0);`],
        // Only what is given here and what Windows needs; '' stops dotenv
        // filling a switch in from a developer's .env.
        { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, LOAD_TEST: '', PAYSTACK_BASE_URL: '', FIREBASE_AUTH_EMULATOR_HOST: '', RESEND_BASE_URL: '', DATABASE_URL_LOAD_TEST: '', ...env } as NodeJS.ProcessEnv },
        (err, stdout, stderr) => resolve({ code: err ? 1 : 0, output: stdout + stderr })
      );
    });

  const PRODUCTION = { NODE_ENV: 'production', DATABASE_URL_PROD: 'postgresql://x@localhost:1/none', PAYSTACK_SECRET_KEY: 'sk_test_dummy' };
  const CASES: [string, string, Record<string, string>][] = [
    ['the Paystack client, its base URL', 'src/shared/payments/paystack.client.ts', { PAYSTACK_BASE_URL: FAKE.PAYSTACK_BASE_URL }],
    ['Firebase sign-in, the emulator', 'src/shared/firebase/firebase.admin.ts', { FIREBASE_AUTH_EMULATOR_HOST: FAKE.FIREBASE_AUTH_EMULATOR_HOST }],
    ['the database, the load-test URL', 'src/shared/prisma/prisma.client.ts', { DATABASE_URL_LOAD_TEST: FAKE.DATABASE_URL_LOAD_TEST }],
    ['the whole app, LOAD_TEST', 'src/app.ts', { LOAD_TEST: '1' }],
    ['the whole app, a fake Resend', 'src/app.ts', { RESEND_BASE_URL: FAKE.RESEND_BASE_URL }],
  ];
  let results: { code: number; output: string }[] = [];
  let healthy: { code: number; output: string };
  beforeAll(async () => {
    [healthy, ...results] = await Promise.all([load('src/shared/payments/paystack.client.ts', PRODUCTION), ...CASES.map(([, file, env]) => load(file, { ...PRODUCTION, LOAD_TEST: env['LOAD_TEST'] ?? '1', ...env }))]) as [typeof healthy, ...typeof results];
  }, 120_000);

  it('loads as before without one', () => {
    expect(healthy.output).toContain('LOADED');
  });
  it.each(CASES.map(([label], i) => [label, i] as const))('%s', (_label, i) => {
    expect(results[i]!.code).toBe(1);
    expect(results[i]!.output).toContain('must never be set on a deployed server');
    expect(results[i]!.output).not.toContain('LOADED');
  });
});
