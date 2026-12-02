/**
 * feedback.test.js — Unit & Integration Tests for the Feedback System
 *
 * Covers:
 *   1. Submission validation (rating bounds, integer enforcement, trimmed description, max length, missing page)
 *   2. Role-to-collection refPath mapping (Student, Faculty/HoD/AO, Admin)
 *   3. Admin-only RBAC enforcement on GET / PATCH / DELETE
 *   4. Pagination clamping, rating/status/role filters, ReDoS-safe search, and global KPI stats
 *   5. Status transitions, ObjectId validation (400 vs 404), and deletion
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../src/app.js';
import Feedback from '../../src/models/Feedback.js';
import Admin from '../../src/models/Admin.js';
import Faculty from '../../src/models/Faculty.js';
import Student from '../../src/models/Student.js';
import Department from '../../src/models/Department.js';
import Class from '../../src/models/Class.js';
import {
  setupTestEnvironment,
  teardownTestEnvironment,
  clearTestDatabase,
  signTestToken,
} from '../harness/testHarness.js';

describe('Feedback System Production Hardening', () => {
  let adminUser;
  let facultyUser;
  let aoUser;
  let studentUser;
  let adminToken;
  let facultyToken;
  let aoToken;
  let studentToken;

  before(async () => {
    await setupTestEnvironment();
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  beforeEach(async () => {
    await clearTestDatabase();

    const dept = await Department.create({
      name: 'Computer Science & Design',
      code: 'CSD',
      isActive: true,
    });

    const cls = await Class.create({
      name: 'CSD-A',
      departmentId: dept._id,
      academicYear: '2025-26',
      semester: 5,
      isActive: true,
    });

    adminUser = await Admin.create({
      name: 'System Admin',
      email: 'admin@mits.ac.in',
      password: 'TestPassword123!',
      role: 'admin',
      isActive: true,
    });

    facultyUser = await Faculty.create({
      name: 'Dr. Faculty',
      email: 'faculty@mits.ac.in',
      employeeId: 'EMP-001',
      password: 'TestPassword123!',
      departmentId: dept._id,
      roleTags: ['faculty'],
      isActive: true,
    });

    aoUser = await Faculty.create({
      name: 'Office Officer',
      email: 'ao@mits.ac.in',
      employeeId: 'EMP-AO-001',
      password: 'TestPassword123!',
      departmentId: dept._id,
      roleTags: ['ao'],
      isActive: true,
    });

    studentUser = await Student.create({
      name: 'Test Student',
      rollNo: '23CSD001',
      email: 'student@mits.ac.in',
      departmentId: dept._id,
      classId: cls._id,
      semester: 5,
      academicYear: '2025-26',
      isActive: true,
    });

    adminToken = signTestToken({
      userId: adminUser._id.toString(),
      name: adminUser.name,
      email: adminUser.email,
      role: 'admin',
    });

    facultyToken = signTestToken({
      userId: facultyUser._id.toString(),
      name: facultyUser.name,
      email: facultyUser.email,
      role: 'faculty',
      departmentId: dept._id.toString(),
    });

    aoToken = signTestToken({
      userId: aoUser._id.toString(),
      name: aoUser.name,
      email: aoUser.email,
      role: 'ao',
      departmentId: dept._id.toString(),
    });

    studentToken = signTestToken({
      userId: studentUser._id.toString(),
      name: studentUser.name,
      rollNo: studentUser.rollNo,
      role: 'student',
      departmentId: dept._id.toString(),
    });
  });

  describe('POST /api/feedback — Submission & Validation', () => {
    it('rejects unauthenticated requests with 401', async () => {
      const res = await request(app)
        .post('/api/feedback')
        .send({ rating: 5, description: 'Great portal', page: '/student' });

      assert.equal(res.status, 401);
    });

    it('creates student feedback with trimmed description and Student refPath', async () => {
      const res = await request(app)
        .post('/api/feedback')
        .set('Authorization', `Bearer ${studentToken}`)
        .send({
          rating: 5,
          description: '   Smooth clearance workflow!   ',
          page: '/student',
          userAgent: 'TestBrowser/1.0',
        });

      assert.equal(res.status, 201);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.description, 'Smooth clearance workflow!');
      assert.equal(res.body.data.submittedBy.roleModel, 'Student');
      assert.equal(res.body.data.submittedBy.identifier, '23CSD001');
      assert.equal(res.body.data.status, 'open');
    });

    it('maps AO and Faculty roles to Faculty refPath and Admin to Admin refPath (including compact JWTs)', async () => {
      const aoRes = await request(app)
        .post('/api/feedback')
        .set('Authorization', `Bearer ${aoToken}`)
        .send({ rating: '4', description: 'AO dashboard works well', page: '/faculty/pending' });

      assert.equal(aoRes.status, 201);
      assert.equal(aoRes.body.data.rating, 4);
      assert.equal(aoRes.body.data.submittedBy.roleModel, 'Faculty');
      assert.equal(aoRes.body.data.submittedBy.role, 'ao');
      assert.equal(aoRes.body.data.submittedBy.name, 'Office Officer');
      assert.equal(aoRes.body.data.submittedBy.identifier, 'ao@mits.ac.in');

      const adminRes = await request(app)
        .post('/api/feedback')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ rating: 5, description: 'Admin check', page: '/admin' });

      assert.equal(adminRes.status, 201);
      assert.equal(adminRes.body.data.submittedBy.roleModel, 'Admin');
      assert.equal(adminRes.body.data.submittedBy.name, 'System Admin');
      assert.equal(adminRes.body.data.submittedBy.identifier, 'admin@mits.ac.in');
    });

    it('rejects whitespace-only descriptions, invalid ratings, and >1000 char payloads with 400', async () => {
      const blankRes = await request(app)
        .post('/api/feedback')
        .set('Authorization', `Bearer ${studentToken}`)
        .send({ rating: 4, description: '    ', page: '/student' });
      assert.equal(blankRes.status, 400);

      const floatRating = await request(app)
        .post('/api/feedback')
        .set('Authorization', `Bearer ${studentToken}`)
        .send({ rating: 3.5, description: 'Half star', page: '/student' });
      assert.equal(floatRating.status, 400);

      const outOfBounds = await request(app)
        .post('/api/feedback')
        .set('Authorization', `Bearer ${studentToken}`)
        .send({ rating: 6, description: 'Too high', page: '/student' });
      assert.equal(outOfBounds.status, 400);

      const tooLong = await request(app)
        .post('/api/feedback')
        .set('Authorization', `Bearer ${studentToken}`)
        .send({ rating: 4, description: 'a'.repeat(1001), page: '/student' });
      assert.equal(tooLong.status, 400);

      const missingPage = await request(app)
        .post('/api/feedback')
        .set('Authorization', `Bearer ${studentToken}`)
        .send({ rating: 4, description: 'Missing page path' });
      assert.equal(missingPage.status, 400);
    });
  });

  describe('GET /api/feedback — RBAC, Filtering, Search & Stats', () => {
    beforeEach(async () => {
      await Feedback.create([
        {
          rating: 5,
          description: 'Fast clearance UI [test+1]',
          page: '/student',
          status: 'open',
          submittedBy: {
            user: studentUser._id,
            roleModel: 'Student',
            name: studentUser.name,
            role: 'student',
            identifier: studentUser.rollNo,
          },
        },
        {
          rating: 2,
          description: 'Filter took a moment to update',
          page: '/faculty/pending',
          status: 'in-review',
          submittedBy: {
            user: facultyUser._id,
            roleModel: 'Faculty',
            name: facultyUser.name,
            role: 'faculty',
            identifier: facultyUser.email,
          },
        },
        {
          rating: 4,
          description: 'Export CSV helped NAAC audit',
          page: '/faculty/mentoring',
          status: 'closed',
          submittedBy: {
            user: aoUser._id,
            roleModel: 'Faculty',
            name: aoUser.name,
            role: 'ao',
            identifier: aoUser.email,
          },
        },
      ]);
    });

    it('denies non-admin roles with 403', async () => {
      const stuRes = await request(app).get('/api/feedback').set('Authorization', `Bearer ${studentToken}`);
      assert.equal(stuRes.status, 403);

      const facRes = await request(app).get('/api/feedback').set('Authorization', `Bearer ${facultyToken}`);
      assert.equal(facRes.status, 403);

      const aoRes = await request(app).get('/api/feedback').set('Authorization', `Bearer ${aoToken}`);
      assert.equal(aoRes.status, 403);
    });

    it('returns paginated records, global KPI stats, and supports status/role/rating/ReDoS-safe search', async () => {
      const allRes = await request(app)
        .get('/api/feedback?page=0&limit=2')
        .set('Authorization', `Bearer ${adminToken}`);

      assert.equal(allRes.status, 200);
      assert.equal(allRes.body.data.length, 2);
      assert.equal(allRes.body.pagination.page, 1);
      assert.equal(allRes.body.pagination.total, 3);
      assert.equal(allRes.body.pagination.pages, 2);
      assert.deepEqual(allRes.body.stats, {
        totalAll: 3,
        avgRating: 3.7,
        openCount: 1,
        inReviewCount: 1,
        closedCount: 1,
      });

      const statusRes = await request(app)
        .get('/api/feedback?status=closed')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.body.data.length, 1);
      assert.equal(statusRes.body.data[0].submittedBy.role, 'ao');
      assert.equal(statusRes.body.stats.totalAll, 3);

      const searchRes = await request(app)
        .get(`/api/feedback?search=${encodeURIComponent('[test+1]')}`)
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(searchRes.status, 200);
      assert.equal(searchRes.body.data.length, 1);
      assert.equal(searchRes.body.data[0].rating, 5);
    });

    it('rejects invalid rating or status query parameters with 400 instead of 500 CastError', async () => {
      const badRating = await request(app)
        .get('/api/feedback?rating=abc')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(badRating.status, 400);

      const badStatus = await request(app)
        .get('/api/feedback?status=unknown')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(badStatus.status, 400);
    });
  });

  describe('PATCH & DELETE /api/feedback/:id — Lifecycle & Edge Cases', () => {
    let feedbackDoc;

    beforeEach(async () => {
      feedbackDoc = await Feedback.create({
        rating: 4,
        description: 'Needs status transition verification',
        page: '/student',
        submittedBy: {
          user: studentUser._id,
          roleModel: 'Student',
          name: studentUser.name,
          role: 'student',
          identifier: studentUser.rollNo,
        },
      });
    });

    it('validates ObjectId and status transitions and rejects non-admin mutations', async () => {
      const forbidden = await request(app)
        .patch(`/api/feedback/${feedbackDoc._id}`)
        .set('Authorization', `Bearer ${studentToken}`)
        .send({ status: 'closed' });
      assert.equal(forbidden.status, 403);

      const badId = await request(app)
        .patch('/api/feedback/not-a-valid-id')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'closed' });
      assert.equal(badId.status, 400);

      const badStatus = await request(app)
        .patch(`/api/feedback/${feedbackDoc._id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'archived' });
      assert.equal(badStatus.status, 400);

      const notFound = await request(app)
        .patch(`/api/feedback/${new mongoose.Types.ObjectId()}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'closed' });
      assert.equal(notFound.status, 404);

      const okRes = await request(app)
        .patch(`/api/feedback/${feedbackDoc._id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'in-review' });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.body.data.status, 'in-review');

      const reopenRes = await request(app)
        .patch(`/api/feedback/${feedbackDoc._id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: 'open' });
      assert.equal(reopenRes.status, 200);
      assert.equal(reopenRes.body.data.status, 'open');
    });

    it('deletes feedback safely and handles repeat delete / invalid id', async () => {
      const badDelete = await request(app)
        .delete('/api/feedback/invalid-id')
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(badDelete.status, 400);

      const delRes = await request(app)
        .delete(`/api/feedback/${feedbackDoc._id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(delRes.status, 200);

      const repeatDel = await request(app)
        .delete(`/api/feedback/${feedbackDoc._id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      assert.equal(repeatDel.status, 404);
    });
  });
});
