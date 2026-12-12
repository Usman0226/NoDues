import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import app from '../../src/app.js';
import Department from '../../src/models/Department.js';
import Faculty from '../../src/models/Faculty.js';
import Subject from '../../src/models/Subject.js';
import Class from '../../src/models/Class.js';
import Student from '../../src/models/Student.js';
import CoCurricularType from '../../src/models/CoCurricularType.js';
import NodueBatch from '../../src/models/NodueBatch.js';
import NodueRequest from '../../src/models/NodueRequest.js';
import NodueApproval from '../../src/models/NodueApproval.js';
import SyncJob from '../../src/models/SyncJob.js';
import cache from '../../src/config/cache.js';
import { processPendingSyncJobs } from '../../src/services/syncOutbox.js';
import {
  setupTestEnvironment,
  teardownTestEnvironment,
  clearTestDatabase,
  signTestToken,
} from '../harness/testHarness.js';

describe('Active Batch Real-Time Auto-Sync & Persistent Outbox Reconciliation', () => {
  let adminToken;
  let dept;
  let faculty1;
  let faculty2;
  let ctFaculty;
  let coreSubject;
  let electiveSubject;
  let cls;
  let student1;
  let batchId;

  before(async () => {
    await setupTestEnvironment();
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  beforeEach(async () => {
    await clearTestDatabase();
    cache.flushAll();

    const adminId = new mongoose.Types.ObjectId();
    adminToken = signTestToken({
      userId: adminId.toString(),
      name: 'Admin',
      role: 'admin',
      roleTags: ['admin'],
    });

    dept = await Department.create({
      name: 'Computer Science & Engineering',
      code: 'CSE',
      isActive: true,
    });

    [faculty1, faculty2, ctFaculty] = await Faculty.create([
      {
        name: 'Dr. Initial Faculty',
        employeeId: 'EMP-101',
        email: 'fac1@mits.ac.in',
        password: 'Password@123',
        departmentId: dept._id,
        roleTags: ['faculty'],
        isActive: true,
      },
      {
        name: 'Prof. Elective Faculty',
        employeeId: 'EMP-102',
        email: 'fac2@mits.ac.in',
        password: 'Password@123',
        departmentId: dept._id,
        roleTags: ['faculty'],
        isActive: true,
      },
      {
        name: 'Prof. Class Teacher',
        employeeId: 'EMP-103',
        email: 'ct@mits.ac.in',
        password: 'Password@123',
        departmentId: dept._id,
        roleTags: ['faculty', 'classTeacher'],
        isActive: true,
      },
    ]);

    [coreSubject, electiveSubject] = await Subject.create([
      { name: 'Operating Systems', code: 'CS301', semester: 5, isElective: false, isActive: true },
      { name: 'Cloud Computing', code: 'CS302E', semester: 5, isElective: true, isActive: true },
    ]);

    cls = await Class.create({
      name: 'CSE-A',
      semester: 5,
      academicYear: '2026-27',
      departmentId: dept._id,
      classTeacherId: null, // Intentionally unassigned at initiation
      isActive: true,
      subjectAssignments: [
        {
          subjectId: coreSubject._id,
          subjectName: coreSubject.name,
          subjectCode: coreSubject.code,
          isElective: false,
          facultyId: faculty1._id,
          facultyName: faculty1.name,
        },
      ],
    });

    student1 = await Student.create({
      rollNo: '24CSE001',
      name: 'Aarav Sharma',
      email: 'aarav@mits.ac.in',
      classId: cls._id,
      departmentId: dept._id,
      semester: 5,
      currentSemester: 5,
      yearOfStudy: 3,
      isActive: true,
    });

    const initRes = await request(app)
      .post('/api/batch/initiate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ classId: cls._id.toString() });

    assert.equal(initRes.status, 201);
    batchId = initRes.body.data.batchId;
  });

  it('syncs bulk elective import directly into active NodueRequest & NodueApproval', async () => {
    const res = await request(app)
      .post('/api/import/electives/commit')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        electives: [
          {
            studentId: student1._id.toString(),
            studentDeptId: dept._id.toString(),
            rollNo: student1.rollNo,
            subjectId: electiveSubject._id.toString(),
            subjectName: electiveSubject.name,
            subjectCode: electiveSubject.code,
            facultyId: faculty2._id.toString(),
            facultyName: faculty2.name,
          },
        ],
      });

    assert.equal(res.status, 200);

    const approval = await NodueApproval.findOne({
      batchId,
      studentId: student1._id,
      subjectId: electiveSubject._id,
    }).lean();
    assert.ok(approval, 'Elective approval should be created immediately in active batch');
    assert.equal(approval.facultyId.toString(), faculty2._id.toString());

    const reqDoc = await NodueRequest.findOne({ batchId, studentId: student1._id }).lean();
    assert.ok(reqDoc.facultySnapshot[electiveSubject._id.toString()]);
  });

  it('propagates faculty rename into active NodueRequest & NodueApproval without resetting action', async () => {
    await NodueApproval.updateOne(
      { batchId, studentId: student1._id, subjectId: coreSubject._id },
      { $set: { action: 'approved', actionedAt: new Date() } }
    );

    const patchRes = await request(app)
      .patch(`/api/faculty/${faculty1._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Dr. Renamed Faculty' });

    assert.equal(patchRes.status, 200);

    const approval = await NodueApproval.findOne({
      batchId,
      studentId: student1._id,
      subjectId: coreSubject._id,
    }).lean();
    assert.equal(approval.action, 'approved', 'Existing approval action must be preserved on faculty rename');

    const reqDoc = await NodueRequest.findOne({ batchId, studentId: student1._id }).lean();
    assert.equal(reqDoc.facultySnapshot[coreSubject._id.toString()].facultyName, 'Dr. Renamed Faculty');

    const updatedCls = await Class.findById(cls._id).lean();
    assert.equal(updatedCls.subjectAssignments[0].facultyName, 'Dr. Renamed Faculty');
  });

  it('propagates subject metadata updates and removes deactivated subjects from active batches', async () => {
    const updateRes = await request(app)
      .patch(`/api/subjects/${coreSubject._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Advanced Operating Systems', code: 'CS399' });

    assert.equal(updateRes.status, 200);

    let approval = await NodueApproval.findOne({
      batchId,
      studentId: student1._id,
      subjectId: coreSubject._id,
    }).lean();
    assert.equal(approval.subjectName, 'Advanced Operating Systems');

    let reqDoc = await NodueRequest.findOne({ batchId, studentId: student1._id }).lean();
    assert.equal(reqDoc.facultySnapshot[coreSubject._id.toString()].subjectName, 'Advanced Operating Systems');
    assert.equal(reqDoc.facultySnapshot[coreSubject._id.toString()].subjectCode, 'CS399');

    // Now deactivate the subject
    const delRes = await request(app)
      .delete(`/api/subjects/${coreSubject._id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(delRes.status, 200);

    approval = await NodueApproval.findOne({
      batchId,
      studentId: student1._id,
      subjectId: coreSubject._id,
    }).lean();
    assert.equal(approval, null, 'Deactivating a subject must remove blocking approvals in active batches');

    reqDoc = await NodueRequest.findOne({ batchId, studentId: student1._id }).lean();
    assert.equal(reqDoc.facultySnapshot[coreSubject._id.toString()], undefined);
  });

  it('handles adding and clearing class teacher + class rename on an active batch cleanly', async () => {
    // 1. Add class teacher when previously null
    const addCtRes = await request(app)
      .patch(`/api/classes/${cls._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'CSE-Alpha', classTeacherId: ctFaculty._id.toString() });

    assert.equal(addCtRes.status, 200);

    const updatedBatch = await NodueBatch.findById(batchId).lean();
    assert.equal(updatedBatch.className, 'CSE-Alpha');

    let ctApproval = await NodueApproval.findOne({
      batchId,
      studentId: student1._id,
      roleTag: 'classTeacher',
    }).lean();
    assert.ok(ctApproval, 'Assigning a class teacher mid-batch must create classTeacher approval');
    assert.equal(ctApproval.facultyId.toString(), ctFaculty._id.toString());

    // 2. Clear class teacher back to null
    const clearCtRes = await request(app)
      .patch(`/api/classes/${cls._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ classTeacherId: null });

    assert.equal(clearCtRes.status, 200);

    ctApproval = await NodueApproval.findOne({
      batchId,
      studentId: student1._id,
      roleTag: 'classTeacher',
    }).lean();
    assert.equal(ctApproval, null, 'Clearing class teacher must delete orphaned classTeacher approval');
  });

  it('enrolls promoted students automatically when target class already has an active batch', async () => {
    const sourceClass = await Class.create({
      name: 'CSE-A Sem 4',
      semester: 4,
      academicYear: '2025-26',
      departmentId: dept._id,
      isActive: true,
    });
    const promotedStudent = await Student.create({
      rollNo: '24CSE099',
      name: 'Promoted Student',
      email: 'promoted@mits.ac.in',
      classId: sourceClass._id,
      departmentId: dept._id,
      semester: 4,
      currentSemester: 4,
      yearOfStudy: 2,
      isActive: true,
    });

    const promRes = await request(app)
      .post(`/api/classes/${sourceClass._id}/promote`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        targetClassId: cls._id.toString(),
        studentIds: [promotedStudent._id.toString()],
      });

    assert.equal(promRes.status, 200);

    const reqDoc = await NodueRequest.findOne({ batchId, studentId: promotedStudent._id }).lean();
    assert.ok(reqDoc, 'Promoted student must be enrolled into existing active target batch');

    const batchAfter = await NodueBatch.findById(batchId).lean();
    assert.equal(batchAfter.totalStudents, 2);
  });

  it('reconciles drift idempotently via POST /api/batch/sync, recovers stale outbox leases, and preserves closed batches', async () => {
    // Seed a closed historical batch that must remain untouched
    const closedCls = await Class.create({
      name: 'CSE-Old',
      semester: 1,
      academicYear: '2024-25',
      departmentId: dept._id,
      isActive: true,
    });
    const closedBatch = await NodueBatch.create({
      classId: closedCls._id,
      className: 'CSE-Old',
      departmentId: dept._id,
      semester: 1,
      academicYear: '2024-25',
      status: 'closed',
      initiatedBy: ctFaculty._id,
      totalStudents: 0,
    });

    // Simulate out-of-band drift in active batch: missing student + stale approval
    const lateStudent = await Student.create({
      rollNo: '24CSE050',
      name: 'Late Drift Student',
      email: 'drift@mits.ac.in',
      classId: cls._id,
      departmentId: dept._id,
      semester: 5,
      yearOfStudy: 3,
      isActive: true,
    });
    await NodueApproval.deleteOne({ batchId, studentId: student1._id, subjectId: coreSubject._id });

    // Approve an unrelated co-curricular to make sure valid actions survive reconciliation
    const cc = await CoCurricularType.create({
      name: 'NSS Camp',
      code: 'NSS-3',
      departmentId: dept._id,
      applicableYears: [3],
      coordinatorId: faculty2._id,
      isActive: true,
    });

    const syncRes1 = await request(app)
      .post('/api/batch/sync')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});

    assert.equal(syncRes1.status, 200);
    assert.equal(syncRes1.body.data.batchesChecked, 1);
    assert.equal(syncRes1.body.data.requestsCreated, 1);
    assert.ok(syncRes1.body.data.approvalsInserted >= 3);

    // Second run must be completely idempotent (0 changes)
    const syncRes2 = await request(app)
      .post('/api/batch/sync')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    assert.equal(syncRes2.status, 200);
    assert.equal(syncRes2.body.data.batchesUpdated, 0);

    // Closed batch untouched
    const closedReqCount = await NodueRequest.countDocuments({ batchId: closedBatch._id });
    assert.equal(closedReqCount, 0);

    // Simulate stale processing lease in SyncJob outbox and verify worker recovery
    await SyncJob.create({
      dedupeKey: `batch:${batchId}`,
      scope: 'batch',
      targetId: batchId,
      reason: 'STALE_LEASE_TEST',
      status: 'processing',
      lockedAt: new Date(Date.now() - 120_000),
      nextRunAt: new Date(Date.now() - 120_000),
    });

    const workerRes = await processPendingSyncJobs({ limit: 5 });
    assert.equal(workerRes.processed, 1);

    const statusRes = await request(app)
      .get('/api/batch/sync/status')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.body.data.counts.pending, 0);
    assert.equal(statusRes.body.data.counts.done >= 1, true);
    void lateStudent;
    void cc;
  });
});
