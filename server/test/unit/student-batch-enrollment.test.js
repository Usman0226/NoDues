/**
 * student-batch-enrollment.test.js — Integration tests verifying that active
 * students always have a NodueRequest when their class has an active batch:
 *  - Reactivating a deactivated student (single + bulk) restores enrollment
 *  - Importing students into a class with an active batch enrolls them
 *  - syncAllActiveBatches() heals missing student requests idempotently
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import mongoose from 'mongoose';

import {
  setupTestEnvironment,
  teardownTestEnvironment,
  clearTestDatabase,
  signTestToken,
} from '../harness/testHarness.js';

import app from '../../src/app.js';
import Department from '../../src/models/Department.js';
import Faculty from '../../src/models/Faculty.js';
import Subject from '../../src/models/Subject.js';
import Class from '../../src/models/Class.js';
import Student from '../../src/models/Student.js';
import NodueBatch from '../../src/models/NodueBatch.js';
import NodueRequest from '../../src/models/NodueRequest.js';
import NodueApproval from '../../src/models/NodueApproval.js';
import CoCurricularType from '../../src/models/CoCurricularType.js';
import { syncAllActiveBatches } from '../../src/utils/batchSync.js';

describe('Student Active Batch Enrollment Recovery & Lifecycle', () => {
  let adminToken;
  let dept;
  let cls;
  let ctFaculty;
  let mentorFaculty;
  let subject;
  let coCurricular;
  let student1;
  let student2;
  let student1Token;
  let batch;

  before(async () => {
    await setupTestEnvironment();
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  beforeEach(async () => {
    await clearTestDatabase();

    const adminId = new mongoose.Types.ObjectId();
    adminToken = signTestToken({ userId: adminId.toString(), role: 'admin', roleTags: ['admin'] });

    dept = await Department.create({ name: 'CSD', code: 'CSD', isActive: true });

    [ctFaculty, mentorFaculty] = await Faculty.create([
      {
        name: 'Prof. Class Teacher',
        employeeId: 'FAC_CT_1',
        email: 'ct1@mits.ac.in',
        password: 'Password@123',
        departmentId: dept._id,
        roleTags: ['faculty', 'classTeacher'],
        isActive: true,
      },
      {
        name: 'Prof. Mentor',
        employeeId: 'FAC_M_1',
        email: 'm1@mits.ac.in',
        password: 'Password@123',
        departmentId: dept._id,
        roleTags: ['faculty', 'mentor'],
        isActive: true,
      },
    ]);

    subject = await Subject.create({
      name: 'Cloud Architecture',
      code: '23CSD701',
      semester: 7,
      isElective: false,
      isActive: true,
    });

    coCurricular = await CoCurricularType.create({
      name: 'Naipunyam',
      code: 'NP',
      departmentId: dept._id,
      applicableYears: [4],
      coordinatorId: mentorFaculty._id,
      isActive: true,
    });

    cls = await Class.create({
      name: 'CSD-B',
      semester: 7,
      academicYear: '2026-2027',
      departmentId: dept._id,
      classTeacherId: ctFaculty._id,
      isActive: true,
      subjectAssignments: [
        {
          subjectId: subject._id,
          subjectName: subject.name,
          subjectCode: subject.code,
          isElective: false,
          facultyId: ctFaculty._id,
          facultyName: ctFaculty.name,
        },
      ],
    });

    [student1, student2] = await Student.create([
      {
        rollNo: '23691A32A1',
        name: 'Neighbor Student',
        email: 'a1@mits.ac.in',
        classId: cls._id,
        departmentId: dept._id,
        mentorId: mentorFaculty._id,
        semester: 7,
        currentSemester: 7,
        yearOfStudy: 4,
        academicYear: '2026-2027',
        isActive: true,
      },
      {
        rollNo: '23691A32A2',
        name: 'Reactivated Student',
        email: 'a2@mits.ac.in',
        classId: cls._id,
        departmentId: dept._id,
        mentorId: mentorFaculty._id,
        semester: 7,
        currentSemester: 7,
        yearOfStudy: null,
        academicYear: '2026-2027',
        isActive: true,
      },
    ]);

    await Class.findByIdAndUpdate(cls._id, { studentIds: [student1._id, student2._id] });

    student1Token = signTestToken({
      userId: student1._id.toString(),
      role: 'student',
      roleTags: ['student'],
      departmentId: dept._id.toString(),
      classId: cls._id.toString(),
    });

    const initRes = await request(app)
      .post(`/api/classes/${cls._id}/initiate-batch`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    assert.equal(initRes.status, 201);

    batch = await NodueBatch.findOne({ classId: cls._id, status: 'active' }).lean();
    assert.ok(batch);
    assert.equal(batch.totalStudents, 2);
  });

  it('re-enrolls student into active batch upon deactivation and reactivation', async () => {
    // 1. Deactivate student2 -> active request removed & totalStudents decremented to 1
    const delRes = await request(app)
      .delete(`/api/students/${student2._id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(delRes.status, 200);

    const afterDeactivateReq = await NodueRequest.findOne({ batchId: batch._id, studentId: student2._id });
    assert.equal(afterDeactivateReq, null);
    const batchAfterDeact = await NodueBatch.findById(batch._id).lean();
    assert.equal(batchAfterDeact.totalStudents, 1);

    // 2. Reactivate student2 -> NodueRequest + approvals + yearOfStudy restored & totalStudents = 2
    const actRes = await request(app)
      .post(`/api/students/${student2._id}/activate`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(actRes.status, 200);

    const restoredReq = await NodueRequest.findOne({ batchId: batch._id, studentId: student2._id }).lean();
    assert.ok(restoredReq, 'Reactivated student must receive a NodueRequest in the active batch');
    const restoredApprovals = await NodueApproval.find({ requestId: restoredReq._id }).lean();
    assert.ok(restoredApprovals.some((a) => a.approvalType === 'subject' && a.subjectName === 'Cloud Architecture'));
    assert.ok(restoredApprovals.some((a) => a.approvalType === 'coCurricular' && a.itemTypeId.toString() === coCurricular._id.toString()));

    const batchAfterAct = await NodueBatch.findById(batch._id).lean();
    assert.equal(batchAfterAct.totalStudents, 2);
    const refreshedS2 = await Student.findById(student2._id).lean();
    assert.equal(refreshedS2.yearOfStudy, 4);
  });

  it('re-enrolls bulk-activated and newly imported students into an already active batch', async () => {
    // Bulk deactivate student1, then bulk activate
    const bulkDeact = await request(app)
      .post('/api/students/bulk-deactivate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ids: [student1._id.toString()] });
    assert.equal(bulkDeact.status, 200);

    const bulkAct = await request(app)
      .post('/api/students/bulk-activate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ids: [student1._id.toString()] });
    assert.equal(bulkAct.status, 200);

    const student1Status = await request(app)
      .get('/api/student/status')
      .set('Authorization', `Bearer ${student1Token}`);
    assert.equal(student1Status.status, 200);
    assert.equal(student1Status.body.data.status, 'pending');
    assert.ok(student1Status.body.data.approvals.length > 0);

    // Import brand new student into class while batch is active
    const importRes = await request(app)
      .post('/api/import/students/commit')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        classId: cls._id.toString(),
        students: [{ rollNo: '23691A32A9', name: 'Late Import Student' }],
      });
    assert.equal(importRes.status, 201);

    const importedStudent = await Student.findOne({ rollNo: '23691A32A9' }).lean();
    assert.ok(importedStudent);
    const importedReq = await NodueRequest.findOne({ batchId: batch._id, studentId: importedStudent._id }).lean();
    assert.ok(importedReq, 'Newly imported student should be enrolled into active batch');
  });

  it('syncAllActiveBatches heals any missing student request without duplicating existing ones', async () => {
    // Simulate orphan missing request in DB
    await NodueApproval.deleteMany({ batchId: batch._id, studentId: student2._id });
    await NodueRequest.deleteMany({ batchId: batch._id, studentId: student2._id });
    await NodueBatch.findByIdAndUpdate(batch._id, { totalStudents: 2 });

    await syncAllActiveBatches();

    const reqCount = await NodueRequest.countDocuments({ batchId: batch._id });
    assert.equal(reqCount, 2);

    const healedReq = await NodueRequest.findOne({ batchId: batch._id, studentId: student2._id }).lean();
    assert.ok(healedReq);
    const healedApps = await NodueApproval.countDocuments({ requestId: healedReq._id });
    assert.ok(healedApps >= 4); // subject, CT, mentor, Naipunyam
  });
});
