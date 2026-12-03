import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../src/app.js';
import { setupTestEnvironment, teardownTestEnvironment } from '../harness/testHarness.js';

describe('Health Check Endpoint', () => {
  before(async () => {
    await setupTestEnvironment();
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  it('returns 200 and db=ok on /api/health and /health when MongoDB is connected', async () => {
    for (const path of ['/api/health', '/health']) {
      const res = await request(app).get(path);
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.status, 'ok');
      assert.equal(res.body.checks.db, 'ok');
      assert.equal(res.body.data.status, 'healthy');
      assert.equal(typeof res.body.data.provider, 'string');
    }
  });

  it('returns 503 and db=error when MongoDB is disconnected', async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    Object.defineProperty(mongoose.connection, 'readyState', {
      configurable: true,
      get: () => 0,
    });

    try {
      const res = await request(app).get('/api/health');
      assert.equal(res.status, 503);
      assert.equal(res.body.success, false);
      assert.equal(res.body.status, 'down');
      assert.equal(res.body.checks.db, 'error');
      assert.equal(res.body.data.status, 'unhealthy');
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(mongoose.connection, 'readyState', originalDescriptor);
      } else {
        delete mongoose.connection.readyState;
      }
    }
  });
});
