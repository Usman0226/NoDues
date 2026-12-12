import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../../src/app.js';
import Admin from '../../src/models/Admin.js';
import Faculty from '../../src/models/Faculty.js';
import Department from '../../src/models/Department.js';
import EmailLog from '../../src/models/EmailLog.js';
import EmailQuota from '../../src/models/EmailQuota.js';
import EmailOutbox from '../../src/models/EmailOutbox.js';
import EmailProviderState from '../../src/models/EmailProviderState.js';
import cache from '../../src/config/cache.js';
import { sendMail } from '../../src/services/emailService.js';
import { processPendingEmailJobs } from '../../src/services/emailOutbox.js';
import {
  setupTestEnvironment,
  teardownTestEnvironment,
  clearTestDatabase,
  signTestToken,
} from '../harness/testHarness.js';

const ENV_KEYS = [
  'BREVO_API_KEY',
  'BREVO_SENDER_EMAIL',
  'BREVO_SENDER_NAME',
  'BREVO_API_KEY_2',
  'BREVO_SENDER_EMAIL_2',
  'BREVO_SENDER_NAME_2',
  'BREVO_API_KEY_3',
  'BREVO_SENDER_EMAIL_3',
  'BREVO_SENDER_NAME_3',
  'BREVO_DAILY_LIMIT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER_2',
  'SMTP_PASS_2',
  'SMTP_HOST_2',
  'SMTP_PORT_2',
  'SMTP_USER_3',
  'SMTP_PASS_3',
  'SMTP_HOST_3',
  'SMTP_PORT_3',
  'SMTP_DAILY_LIMIT',
];

describe('Email System Diagnostics & Delivery Hardening', () => {
  let adminToken;
  let facultyToken;
  let originalEnv = {};
  let originalFetch;

  before(async () => {
    await setupTestEnvironment();
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  beforeEach(async () => {
    await clearTestDatabase();
    cache.flushAll();

    originalFetch = globalThis.fetch;
    originalEnv = {};
    for (const k of ENV_KEYS) {
      originalEnv[k] = process.env[k];
      delete process.env[k];
    }

    const dept = await Department.create({
      name: 'Computer Science',
      code: 'CSE',
      isActive: true,
    });

    const admin = await Admin.create({
      name: 'Portal Admin',
      email: 'admin@mits.ac.in',
      password: 'TestPassword123!',
      role: 'admin',
      isActive: true,
    });

    const faculty = await Faculty.create({
      name: 'Faculty Member',
      email: 'faculty@mits.ac.in',
      employeeId: 'EMP-900',
      password: 'TestPassword123!',
      departmentId: dept._id,
      roleTags: ['faculty'],
      isActive: true,
    });

    adminToken = signTestToken({
      userId: admin._id.toString(),
      name: admin.name,
      email: admin.email,
      role: 'admin',
    });

    facultyToken = signTestToken({
      userId: faculty._id.toString(),
      name: faculty.name,
      email: faculty.email,
      role: 'faculty',
      departmentId: dept._id.toString(),
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const k of ENV_KEYS) {
      if (originalEnv[k] === undefined) delete process.env[k];
      else process.env[k] = originalEnv[k];
    }
  });

  describe('RBAC Enforcement', () => {
    it('rejects unauthenticated and non-admin callers across all /diag/* endpoints', async () => {
      const unauthRes = await request(app).get('/api/auth/diag/status');
      assert.equal(unauthRes.status, 401);

      const endpoints = [
        ['get', '/api/auth/diag/status'],
        ['get', '/api/auth/diag/logs'],
        ['post', '/api/auth/diag/test'],
        ['post', '/api/auth/diag/send-test'],
      ];

      for (const [method, url] of endpoints) {
        const res = await request(app)
          [method](url)
          .set('Authorization', `Bearer ${facultyToken}`)
          .send({ recipient: 'admin@mits.ac.in' });
        assert.equal(res.status, 403, `${method.toUpperCase()} ${url} should reject non-admin`);
      }
    });
  });

  describe('GET /api/auth/diag/status', () => {
    it('discovers both Brevo API and SMTP accounts and reads negative/non-negative quota usage accurately', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-primary';
      process.env.BREVO_SENDER_EMAIL = 'noreply@nodues.edu';
      process.env.BREVO_API_KEY_2 = 'xkeysib-backup';
      process.env.BREVO_SENDER_EMAIL_2 = 'backup@nodues.edu';
      process.env.BREVO_DAILY_LIMIT = '100';
      process.env.SMTP_USER = 'smtp-relay@nodues.edu';
      process.env.SMTP_PASS = 'secret-pass';
      process.env.SMTP_DAILY_LIMIT = '50';

      const today = new Date().toISOString().split('T')[0];
      await EmailQuota.create({
        date: today,
        usage: { '-1': 12, '-2': 100, '0': 5 },
      });

      await EmailLog.create([
        {
          recipient: 'a@mits.ac.in',
          subject: 'Welcome',
          role: 'faculty',
          status: 'success',
          accountIndex: -1,
          provider: 'BREVO_API',
          timestamp: new Date(),
        },
        {
          recipient: 'b@mits.ac.in',
          subject: 'Reset',
          role: 'faculty',
          status: 'failure',
          accountIndex: -1,
          provider: 'BREVO_API',
          error: { message: 'Temporary error', code: 'HTTP_500' },
          timestamp: new Date(),
        },
      ]);

      const res = await request(app)
        .get('/api/auth/diag/status')
        .set('Authorization', `Bearer ${adminToken}`);

      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);

      const { accounts, summary } = res.body.data;
      assert.equal(accounts.length, 3);

      const brevo1 = accounts.find((a) => a.id === 'brevo_1');
      const brevo2 = accounts.find((a) => a.id === 'brevo_2');
      const smtp1 = accounts.find((a) => a.id === 'smtp_1');

      assert.equal(brevo1.provider, 'BREVO_API');
      assert.equal(brevo1.sent, 12);
      assert.equal(brevo1.limit, 100);
      assert.equal(brevo1.exhausted, false);
      assert.match(brevo1.user, /\*\*\*/);

      assert.equal(brevo2.sent, 100);
      assert.equal(brevo2.exhausted, true);

      assert.equal(smtp1.provider, 'SMTP');
      assert.equal(smtp1.sent, 5);
      assert.equal(smtp1.limit, 50);

      assert.equal(summary.totalAccounts, 3);
      assert.equal(summary.activeAccounts, 2);
      assert.equal(summary.exhaustedAccounts, 1);
      assert.equal(summary.brevoAccounts, 2);
      assert.equal(summary.smtpAccounts, 1);
      assert.equal(summary.sentTodaySuccess, 1);
      assert.equal(summary.sentTodayFailed, 1);
      assert.equal(summary.failureRate24h, 50);
    });
  });

  describe('POST /api/auth/diag/test', () => {
    it('runs connectivity checks with bounded error handling and caches the latest snapshot', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-good';
      process.env.BREVO_SENDER_EMAIL = 'primary@nodues.edu';
      process.env.BREVO_API_KEY_2 = 'xkeysib-bad';
      process.env.BREVO_SENDER_EMAIL_2 = 'secondary@nodues.edu';

      globalThis.fetch = async (_url, opts) => {
        const key = opts?.headers?.['api-key'];
        if (key === 'xkeysib-good') {
          return new Response(
            JSON.stringify({ email: 'primary@nodues.edu', plan: [{ type: 'free', credits: 280 }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('<html>Bad Gateway</html>', { status: 502 });
      };

      const res = await request(app)
        .post('/api/auth/diag/test')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});

      assert.equal(res.status, 200);
      assert.equal(res.body.data.summary.total, 2);
      assert.equal(res.body.data.summary.connected, 1);
      assert.equal(res.body.data.summary.failed, 1);

      const good = res.body.data.results.find((r) => r.id === 'brevo_1');
      const bad = res.body.data.results.find((r) => r.id === 'brevo_2');

      assert.equal(good.status, 'connected');
      assert.equal(good.plan, 'free');
      assert.equal(good.credits, 280);
      assert.equal(typeof good.latencyMs, 'number');

      assert.equal(bad.status, 'error');
      assert.equal(bad.code, 'HTTP_502');

      const statusRes = await request(app)
        .get('/api/auth/diag/status')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.ok(statusRes.body.data.lastConnectivityCheck);
      assert.equal(statusRes.body.data.lastConnectivityCheck.results.length, 2);
    });

    it('supports single-account diagnostics and validates unknown/malformed accountId', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-good';
      process.env.BREVO_SENDER_EMAIL = 'primary@nodues.edu';

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ email: 'primary@nodues.edu', plan: [] }), { status: 200 });

      const singleRes = await request(app)
        .post('/api/auth/diag/test')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ accountId: 'brevo_1' });
      assert.equal(singleRes.status, 200);
      assert.equal(singleRes.body.data.results.length, 1);

      const missingRes = await request(app)
        .post('/api/auth/diag/test')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ accountId: 'brevo_9' });
      assert.equal(missingRes.status, 404);

      const invalidRes = await request(app)
        .post('/api/auth/diag/test')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ accountId: 'invalid-id!' });
      assert.equal(invalidRes.status, 400);
      assert.equal(invalidRes.body.error.code, 'VAL_001');
    });
  });

  describe('POST /api/auth/diag/send-test & Failover Logging', () => {
    it('fails over from failed Brevo Account 1 to Account 2 and records both logs cleanly', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-failing';
      process.env.BREVO_SENDER_EMAIL = 'primary@nodues.edu';
      process.env.BREVO_API_KEY_2 = 'xkeysib-working';
      process.env.BREVO_SENDER_EMAIL_2 = 'backup@nodues.edu';

      globalThis.fetch = async (_url, opts) => {
        const key = opts?.headers?.['api-key'];
        if (key === 'xkeysib-failing') {
          return new Response(JSON.stringify({ message: 'Key disabled', code: 'unauthorized' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ messageId: '<msg-123@brevo>' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });
      };

      const res = await request(app)
        .post('/api/auth/diag/send-test')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ recipient: 'verify@mits.ac.in' });

      assert.equal(res.status, 200);
      assert.equal(res.body.data.delivered, true);
      assert.equal(res.body.data.accountId, 'brevo_2');
      assert.equal(res.body.data.provider, 'BREVO_API');

      const logs = await EmailLog.find().sort({ accountIndex: -1 }).lean();
      assert.equal(logs.length, 2);

      const failedLog = logs.find((l) => l.status === 'failure');
      const successLog = logs.find((l) => l.status === 'success');
      assert.equal(failedLog.accountIndex, -1);
      assert.equal(failedLog.provider, 'BREVO_API');
      assert.equal(failedLog.error.code, 'unauthorized');

      assert.equal(successLog.accountIndex, -2);
      assert.equal(successLog.accountLabel, 'Brevo API 2');
    });

    it('logs EMAIL_NO_ACCOUNTS failure when no providers are configured', async () => {
      const ok = await sendMail({
        to: 'nobody@mits.ac.in',
        subject: 'Unroutable Test',
        html: '<p>Test</p>',
        role: 'system',
        triggeredBy: 'TEST_SUITE',
      });

      assert.equal(ok, false);
      const log = await EmailLog.findOne({ recipient: 'nobody@mits.ac.in' }).lean();
      assert.ok(log);
      assert.equal(log.status, 'failure');
      assert.equal(log.provider, 'NONE');
      assert.equal(log.error.code, 'EMAIL_NO_ACCOUNTS');
    });

    it('validates recipient email on /diag/send-test', async () => {
      const res = await request(app)
        .post('/api/auth/diag/send-test')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ recipient: 'not-an-email' });

      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'VAL_001');
    });
  });

  describe('GET /api/auth/diag/logs', () => {
    it('supports status/provider/role filters, ReDoS-safe search, pagination clamping, and legacy labels', async () => {
      await EmailLog.create([
        {
          recipient: 'faculty+1@mits.ac.in',
          subject: 'Credentials',
          role: 'faculty',
          status: 'success',
          accountIndex: -1,
          timestamp: new Date(Date.now() - 1000),
        },
        {
          recipient: 'student@mits.ac.in',
          subject: 'Notice',
          role: 'student',
          status: 'failure',
          accountIndex: 0,
          error: { message: 'Timeout' },
          timestamp: new Date(),
        },
      ]);

      const invalidLimit = await request(app)
        .get('/api/auth/diag/logs?limit=500')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(invalidLimit.status, 400);

      const brevoLogs = await request(app)
        .get('/api/auth/diag/logs?provider=BREVO_API&search=faculty%2B1%40mits.*')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(brevoLogs.status, 200);
      assert.equal(brevoLogs.body.data.length, 0);

      const exactSearch = await request(app)
        .get('/api/auth/diag/logs?provider=BREVO_API&search=faculty%2B1')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(exactSearch.status, 200);
      assert.equal(exactSearch.body.data.length, 1);
      assert.equal(exactSearch.body.data[0].accountLabel, 'Brevo API 1');

      const smtpLogs = await request(app)
        .get('/api/auth/diag/logs?provider=SMTP&status=failure')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(smtpLogs.status, 200);
      assert.equal(smtpLogs.body.data.length, 1);
      assert.equal(smtpLogs.body.data[0].accountLabel, 'SMTP Account 1');
    });
  });

  describe('Dynamic Discovery, Placeholder Filtering & Deduplication', () => {
    it('excludes placeholder templates, deduplicates identical keys/SMTP hosts, discovers sparse slots, and adjusts availability on failure', async () => {
      // Valid Brevo slot 1 + duplicate Brevo slot 2 + valid sparse Brevo slot 3
      process.env.BREVO_API_KEY = 'xkeysib-real-primary-key';
      process.env.BREVO_SENDER_EMAIL = 'primary@nodues.edu';
      process.env.BREVO_API_KEY_2 = 'xkeysib-real-primary-key'; // Duplicate key should be ignored
      process.env.BREVO_SENDER_EMAIL_2 = 'dup@nodues.edu';
      process.env.BREVO_API_KEY_3 = 'xkeysib-real-sparse-slot-3';
      process.env.BREVO_SENDER_EMAIL_3 = 'sparse@nodues.edu';

      // Placeholder slot 4 should be ignored
      process.env.BREVO_API_KEY_4 = 'xkeysib-xxxxxxxxxxxx';
      process.env.BREVO_SENDER_EMAIL_4 = 'secondary@example.com';

      // Valid SMTP slot 1 + duplicate SMTP slot 2 + sparse valid SMTP slot 3
      process.env.SMTP_HOST = 'smtp-relay.nodues.edu';
      process.env.SMTP_PORT = '587';
      process.env.SMTP_USER = 'relay@nodues.edu';
      process.env.SMTP_PASS = 'real-pass-1';

      process.env.SMTP_HOST_2 = 'smtp-relay.nodues.edu';
      process.env.SMTP_PORT_2 = '587';
      process.env.SMTP_USER_2 = 'relay@nodues.edu'; // Duplicate host:port:user should be skipped
      process.env.SMTP_PASS_2 = 'real-pass-2';

      process.env.SMTP_HOST_3 = 'smtp2.nodues.edu';
      process.env.SMTP_PORT_3 = '587';
      process.env.SMTP_USER_3 = 'backup-relay@nodues.edu';
      process.env.SMTP_PASS_3 = 'real-pass-3';

      process.env.BREVO_DAILY_LIMIT = '100';
      process.env.SMTP_DAILY_LIMIT = '50';

      try {
        const res = await request(app)
          .get('/api/auth/diag/status')
          .set('Authorization', `Bearer ${adminToken}`);

        assert.equal(res.status, 200);
        const ids = res.body.data.accounts.map((a) => a.id);
        assert.deepEqual(ids, ['brevo_1', 'brevo_3', 'smtp_1', 'smtp_3']);
        assert.equal(res.body.data.summary.totalAccounts, 4);
        assert.equal(res.body.data.summary.totalRemaining, 300);

        // Simulate connectivity test where brevo_1 fails auth and brevo_3 succeeds
        globalThis.fetch = async (_url, opts) => {
          const key = opts?.headers?.['api-key'];
          if (key === 'xkeysib-real-primary-key') {
            return new Response(JSON.stringify({ message: 'API Key disabled', code: 'unauthorized' }), {
              status: 401,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ email: 'sparse@nodues.edu', plan: [{ type: 'free', credits: 100 }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        };

        await request(app)
          .post('/api/auth/diag/test')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ accountId: 'brevo_1' });

        await request(app)
          .post('/api/auth/diag/test')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ accountId: 'brevo_3' });

        const afterDiag = await request(app)
          .get('/api/auth/diag/status')
          .set('Authorization', `Bearer ${adminToken}`);

        assert.equal(afterDiag.status, 200);
        assert.equal(afterDiag.body.data.summary.totalAccounts, 4);
        assert.equal(afterDiag.body.data.summary.activeAccounts, 3); // brevo_1 excluded due to error
        assert.equal(afterDiag.body.data.summary.connectedAccounts, 1);
        assert.equal(afterDiag.body.data.summary.failedAccounts, 1);
        assert.equal(afterDiag.body.data.summary.totalRemaining, 200); // 100 from brevo_3 + 50 + 50 from SMTP
      } finally {
        delete process.env.BREVO_API_KEY_4;
        delete process.env.BREVO_SENDER_EMAIL_4;
      }
    });
  });

  describe('Circuit Breaker, Atomic Quota Reservation & Durable EmailOutbox', () => {
    it('trips persistent OPEN circuit on 401 auth failure, bypasses broken provider on next send, and resets on diag test recovery', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-broken-key';
      process.env.BREVO_SENDER_EMAIL = 'broken@nodues.edu';
      process.env.BREVO_API_KEY_2 = 'xkeysib-healthy-key';
      process.env.BREVO_SENDER_EMAIL_2 = 'healthy@nodues.edu';

      const calledKeys = [];
      let allowPrimary = false;
      globalThis.fetch = async (_url, opts) => {
        const key = opts?.headers?.['api-key'];
        calledKeys.push(key);
        if (key === 'xkeysib-broken-key' && !allowPrimary) {
          return new Response(JSON.stringify({ message: 'API Key is not enabled', code: 'unauthorized' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ messageId: '<ok@brevo>', email: 'healthy@nodues.edu', plan: [{ type: 'free', credits: 300 }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };

      // First send hits broken brevo_1 -> trips circuit OPEN -> falls back to brevo_2
      const firstOk = await sendMail({
        to: 'user1@mits.ac.in',
        subject: 'First Send',
        html: '<p>Hello 1</p>',
        role: 'faculty',
      });
      assert.equal(firstOk, true);
      assert.deepEqual(calledKeys, ['xkeysib-broken-key', 'xkeysib-healthy-key']);

      const stateAfterFail = await EmailProviderState.findOne({ accountId: 'brevo_1' }).lean();
      assert.equal(stateAfterFail.circuitState, 'OPEN');

      // Second send must skip brevo_1 completely and go straight to brevo_2
      calledKeys.length = 0;
      const secondOk = await sendMail({
        to: 'user2@mits.ac.in',
        subject: 'Second Send',
        html: '<p>Hello 2</p>',
        role: 'faculty',
      });
      assert.equal(secondOk, true);
      assert.deepEqual(calledKeys, ['xkeysib-healthy-key']);

      // Recover brevo_1 and run targeted diag test -> circuit resets to CLOSED
      allowPrimary = true;
      const diagRes = await request(app)
        .post('/api/auth/diag/test')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ accountId: 'brevo_1' });
      assert.equal(diagRes.status, 200);
      assert.equal(diagRes.body.data.results[0].status, 'connected');

      const stateAfterRecovery = await EmailProviderState.findOne({ accountId: 'brevo_1' }).lean();
      assert.equal(stateAfterRecovery.circuitState, 'CLOSED');
      assert.equal(stateAfterRecovery.consecutiveFailures, 0);
    });

    it('enforces atomic daily quota under concurrent dispatches and refunds quota slots on send failure', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-quota-key';
      process.env.BREVO_SENDER_EMAIL = 'quota@nodues.edu';
      process.env.BREVO_DAILY_LIMIT = '3';

      // First simulate a delivery failure -> reserved slot must be refunded
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ message: 'Transient 503' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });

      const failedAttempt = await sendMail({
        to: 'refund@mits.ac.in',
        subject: 'Refund Check',
        html: '<p>Refund</p>',
      });
      assert.equal(failedAttempt, false);

      const todayKey = new Date().toISOString().split('T')[0];
      const quotaAfterRefund = await EmailQuota.findOne({ date: todayKey }).lean();
      assert.equal(quotaAfterRefund?.usage?.['-1'] || 0, 0);

      // Now reset outbox & provider state, enable fetch, and fire 6 concurrent sends with cap = 3
      await EmailOutbox.deleteMany({});
      await EmailProviderState.deleteMany({});

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ messageId: '<burst@brevo>' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });

      const outcomes = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          sendMail({
            to: `concurrent${i}@mits.ac.in`,
            subject: `Burst ${i}`,
            html: `<p>Msg ${i}</p>`,
          })
        )
      );

      const successCount = outcomes.filter(Boolean).length;
      const failCount = outcomes.filter((x) => !x).length;
      assert.equal(successCount, 3);
      assert.equal(failCount, 3);

      const quotaFinal = await EmailQuota.findOne({ date: todayKey }).lean();
      assert.equal(quotaFinal.usage['-1'], 3);
    });

    it('queues transiently failed emails into EmailOutbox, retries with worker, moves exhausted to dead_letter, hides HTML from admin API, and supports retry controls', async () => {
      process.env.BREVO_API_KEY = 'xkeysib-outbox-key';
      process.env.BREVO_SENDER_EMAIL = 'outbox@nodues.edu';

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ message: 'Gateway timeout' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });

      // Inline attempt fails -> queued as pending retry #1 with sensitive HTML stored internally only
      const initialOk = await sendMail({
        to: 'faculty.outbox@mits.ac.in',
        subject: 'Faculty Temp Credentials',
        html: '<p>Temporary Password: secret-temp-password</p>',
        role: 'faculty',
        mailType: 'credential',
      });
      assert.equal(initialOk, false);

      let job = await EmailOutbox.findOne({ to: 'faculty.outbox@mits.ac.in' }).lean();
      assert.ok(job);
      assert.equal(job.status, 'pending');
      assert.equal(job.attempts, 1);

      // Fast-forward remaining attempts under failing provider until dead_letter (maxAttempts = 4)
      for (let i = 0; i < 3; i++) {
        await EmailOutbox.findByIdAndUpdate(job._id, { $set: { nextRunAt: new Date(Date.now() - 1000) } });
        await processPendingEmailJobs({ limit: 5 });
      }

      job = await EmailOutbox.findById(job._id).lean();
      assert.equal(job.status, 'dead_letter');
      assert.equal(job.attempts, 4);

      // Admin GET /diag/outbox must return job metadata WITHOUT sensitive HTML body
      const listRes = await request(app)
        .get('/api/auth/diag/outbox?status=dead_letter')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(listRes.status, 200);
      assert.equal(listRes.body.data.counts.dead_letter, 1);
      assert.equal(listRes.body.data.items.length, 1);
      assert.equal(listRes.body.data.items[0].html, undefined);

      // Recover provider and rescue dead-letter job via POST /diag/outbox/:id/retry
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ messageId: '<rescued@brevo>' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        });

      const retryRes = await request(app)
        .post(`/api/auth/diag/outbox/${job._id}/retry`)
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(retryRes.status, 200);
      assert.equal(retryRes.body.data.delivered, true);
      assert.equal(retryRes.body.data.job.status, 'sent');
      assert.equal(retryRes.body.data.job.html, undefined);

      // Verify retry-all rescues multiple dead-letter jobs cleanly
      await EmailOutbox.create([
        {
          to: 'bulk1@mits.ac.in',
          subject: 'Bulk 1',
          html: '<p>Bulk 1</p>',
          role: 'faculty',
          mailType: 'credential',
          status: 'dead_letter',
          attempts: 4,
        },
        {
          to: 'bulk2@mits.ac.in',
          subject: 'Bulk 2',
          html: '<p>Bulk 2</p>',
          role: 'faculty',
          mailType: 'credential',
          status: 'pending',
          attempts: 2,
          nextRunAt: new Date(Date.now() + 60_000),
        },
      ]);

      const retryAllRes = await request(app)
        .post('/api/auth/diag/outbox/retry-all')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(retryAllRes.status, 200);
      assert.equal(retryAllRes.body.data.resetCount, 2);
      assert.equal(retryAllRes.body.data.sent, 2);
    });
  });
});
