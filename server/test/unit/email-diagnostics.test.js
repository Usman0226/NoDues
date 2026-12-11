import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../../src/app.js';
import Admin from '../../src/models/Admin.js';
import Faculty from '../../src/models/Faculty.js';
import Department from '../../src/models/Department.js';
import EmailLog from '../../src/models/EmailLog.js';
import EmailQuota from '../../src/models/EmailQuota.js';
import cache from '../../src/config/cache.js';
import { sendMail } from '../../src/services/emailService.js';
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
  'BREVO_DAILY_LIMIT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_HOST',
  'SMTP_PORT',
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
});
