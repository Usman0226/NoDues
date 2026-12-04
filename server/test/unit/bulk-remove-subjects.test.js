/**
 * bulk-remove-subjects.test.js — Integration & Unit tests for Atomic Bulk Removal of Subject Mappings
 * Ensures write conflict prevention and atomic batch sync.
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
import Class from '../../src/models/Class.js';
import Department from '../../src/models/Department.js';
import Faculty from '../../src/models/Faculty.js';
import Subject from '../../src/models/Subject.js';
import NodueBatch from '../../src/models/NodueBatch.js';
import NodueRequest from '../../src/models/NodueRequest.js';
import NodueApproval from '../../src/models/NodueApproval.js';
import Student from '../../src/models/Student.js';

describe('Bulk Remove Subject Assignments & Write Conflict Prevention', () => {
  let adminToken;
  let hodToken;
  let testDepartment;
  let testClass;
  let subject1;
  let subject2;
  let subject3;
  let faculty1;

  before(async () => {
    await setupTestEnvironment();
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  beforeEach(async () => {
    await clearTestDatabase();

    testDepartment = await Department.create({
      name: 'Computer Science and Design',
      code: 'CSD',
      isActive: true,
    });

    faculty1 = await Faculty.create({
      name: 'Dr. Alan Turing',
      email: 'turing@mits.ac.in',
      employeeId: 'EMP_TURING_01',
      password: 'password123',
      departmentId: testDepartment._id,
      roleTags: ['faculty'],
      isActive: true,
    });

    subject1 = await Subject.create({
      name: 'Artificial Intelligence',
      code: '23CSD301',
      departmentId: testDepartment._id,
      isActive: true,
    });

    subject2 = await Subject.create({
      name: 'Database Systems',
      code: '23CSD302',
      departmentId: testDepartment._id,
      isActive: true,
    });

    subject3 = await Subject.create({
      name: 'Operating Systems',
      code: '23CSD303',
      departmentId: testDepartment._id,
      isActive: true,
    });

    testClass = await Class.create({
      name: 'CSD-A',
      semester: 5,
      academicYear: '2026-27',
      departmentId: testDepartment._id,
      isActive: true,
      subjectAssignments: [
        {
          subjectId: subject1._id,
          facultyId: faculty1._id,
          subjectCode: subject1.code,
          subjectName: subject1.name,
          facultyName: faculty1.name,
          isElective: false,
        },
        {
          subjectId: subject2._id,
          facultyId: faculty1._id,
          subjectCode: subject2.code,
          subjectName: subject2.name,
          facultyName: faculty1.name,
          isElective: false,
        },
        {
          subjectId: subject3._id,
          facultyId: null,
          subjectCode: subject3.code,
          subjectName: subject3.name,
          facultyName: 'Unassigned',
          isElective: false,
        },
      ],
    });

    adminToken = signTestToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'admin',
    });

    hodToken = signTestToken({
      userId: faculty1._id,
      role: 'hod',
      departmentId: testDepartment._id.toString(),
    });
  });

  it('validates assignmentIds array input', async () => {
    const res = await request(app)
      .post(`/api/classes/${testClass._id}/subjects/bulk-remove`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignmentIds: 'invalid' });

    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VAL_001');
  });

  it('atomically removes multiple subject assignments in a single request', async () => {
    const [assign1, assign2] = testClass.subjectAssignments;
    const assignmentIds = [assign1._id.toString(), assign2._id.toString()];

    const res = await request(app)
      .post(`/api/classes/${testClass._id}/subjects/bulk-remove`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignmentIds });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.removedCount, 2);

    const updatedCls = await Class.findById(testClass._id);
    assert.equal(updatedCls.subjectAssignments.length, 1);
    assert.equal(updatedCls.subjectAssignments[0].subjectCode, '23CSD303');
  });

  it('syncs active batch student requests and deletes approvals in bulk', async () => {
    const student = await Student.create({
      name: 'John Doe',
      rollNo: '23CSD001',
      email: 'john@mits.ac.in',
      departmentId: testDepartment._id,
      classId: testClass._id,
      isActive: true,
    });

    const activeBatch = await NodueBatch.create({
      academicYear: '2026-27',
      semester: 5,
      departmentId: testDepartment._id,
      classId: testClass._id,
      status: 'active',
      initiatedBy: faculty1._id,
    });

    const nodueRequest = await NodueRequest.create({
      studentId: student._id,
      batchId: activeBatch._id,
      status: 'pending',
      facultySnapshot: {
        [subject1._id.toString()]: { facultyId: faculty1._id, name: faculty1.name, status: 'pending' },
        [subject2._id.toString()]: { facultyId: faculty1._id, name: faculty1.name, status: 'pending' },
        [subject3._id.toString()]: { facultyId: null, name: 'Unassigned', status: 'pending' },
      },
    });

    await NodueApproval.create([
      {
        requestId: nodueRequest._id,
        batchId: activeBatch._id,
        studentId: student._id,
        facultyId: faculty1._id,
        approvalType: 'subject',
        subjectId: subject1._id,
        action: 'pending',
      },
      {
        requestId: nodueRequest._id,
        batchId: activeBatch._id,
        studentId: student._id,
        facultyId: faculty1._id,
        approvalType: 'subject',
        subjectId: subject2._id,
        action: 'pending',
      },
    ]);

    const [assign1, assign2] = testClass.subjectAssignments;
    const assignmentIds = [assign1._id.toString(), assign2._id.toString()];

    const res = await request(app)
      .post(`/api/classes/${testClass._id}/subjects/bulk-remove`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignmentIds });

    assert.equal(res.status, 200);

    // Verify approvals for removed subjects were deleted
    const remainingApprovals = await NodueApproval.find({ batchId: activeBatch._id });
    assert.equal(remainingApprovals.length, 0);

    // Verify facultySnapshot was cleaned up
    const updatedReq = await NodueRequest.findById(nodueRequest._id);
    assert.equal(updatedReq.facultySnapshot[subject1._id.toString()], undefined);
    assert.equal(updatedReq.facultySnapshot[subject2._id.toString()], undefined);
    assert.notEqual(updatedReq.facultySnapshot[subject3._id.toString()], undefined);
  });

  it('does not re-populate removed subjects on GET /api/classes/:id even when peer or master classes have subjects', async () => {
    // Create a peer class and a master class in the same department & semester with subjects
    await Class.create([
      {
        name: 'CSD-B',
        semester: 5,
        academicYear: '2026-27',
        departmentId: testDepartment._id,
        isActive: true,
        subjectAssignments: [
          {
            subjectId: subject1._id,
            subjectCode: subject1.code,
            subjectName: subject1.name,
            isElective: false,
          },
        ],
      },
      {
        name: 'Semester 5 Curriculum Master',
        semester: 5,
        academicYear: '2026-27',
        departmentId: testDepartment._id,
        isMaster: true,
        isActive: true,
        subjectAssignments: [
          {
            subjectId: subject2._id,
            subjectCode: subject2.code,
            subjectName: subject2.name,
            isElective: false,
          },
        ],
      },
    ]);

    const allAssignmentIds = testClass.subjectAssignments.map((a) => a._id.toString());
    const delRes = await request(app)
      .post(`/api/classes/${testClass._id}/subjects/bulk-remove`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ assignmentIds: allAssignmentIds });

    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.data.removedCount, 3);

    const getRes = await request(app)
      .get(`/api/classes/${testClass._id}`)
      .set('Authorization', `Bearer ${adminToken}`);

    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.data.subjectAssignments.length, 0);

    const dbClass = await Class.findById(testClass._id).lean();
    assert.equal(dbClass.subjectAssignments.length, 0);
  });

  it('handles concurrent single DELETE subject removals without WriteConflict errors', async () => {
    const deletePromises = testClass.subjectAssignments.map((a) =>
      request(app)
        .delete(`/api/classes/${testClass._id}/subjects/${a._id}`)
        .set('Authorization', `Bearer ${adminToken}`)
    );

    const results = await Promise.all(deletePromises);
    for (const res of results) {
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
    }

    const getRes = await request(app)
      .get(`/api/classes/${testClass._id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.body.data.subjectAssignments.length, 0);
  });

  it('supports fallback removal by subjectId, cleans student electives & semesterSubjects, and rejects invalid IDs', async () => {
    const electiveSubj = await Subject.create({
      name: 'Cloud Computing',
      code: '23CSD304E',
      departmentId: testDepartment._id,
      isElective: true,
      isActive: true,
    });

    // Attach elective to class both in legacy subjectAssignments (with raw insert lacking _id) and semesterSubjects
    await Class.collection.updateOne(
      { _id: testClass._id },
      {
        $push: {
          subjectAssignments: {
            subjectId: electiveSubj._id,
            subjectCode: electiveSubj.code,
            subjectName: electiveSubj.name,
            isElective: true,
            facultyId: faculty1._id,
            facultyName: faculty1.name,
          },
        },
        $set: {
          'semesterSubjects.5': {
            subjects: [
              {
                subjectId: electiveSubj._id,
                subjectCode: electiveSubj.code,
                subjectName: electiveSubj.name,
                isElective: true,
                facultyId: faculty1._id,
                facultyName: faculty1.name,
              },
            ],
            status: 'active',
          },
        },
      }
    );

    const student = await Student.create({
      name: 'Jane Doe',
      rollNo: '23CSD002',
      email: 'jane@mits.ac.in',
      departmentId: testDepartment._id,
      classId: testClass._id,
      isActive: true,
      electiveSubjects: [
        {
          subjectId: electiveSubj._id,
          subjectCode: electiveSubj.code,
          subjectName: electiveSubj.name,
          facultyId: faculty1._id,
          facultyName: faculty1.name,
        },
      ],
    });

    // Invalid assignmentId should return 400 cleanly
    const invalidRes = await request(app)
      .delete(`/api/classes/${testClass._id}/subjects/undefined`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(invalidRes.status, 400);
    assert.equal(invalidRes.body.error.code, 'VAL_001');

    // Remove by subjectId fallback
    const removeRes = await request(app)
      .delete(`/api/classes/${testClass._id}/subjects/${electiveSubj._id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(removeRes.status, 200);

    const updatedClass = await Class.findById(testClass._id).lean();
    assert.equal(
      updatedClass.subjectAssignments.some((a) => String(a.subjectId) === String(electiveSubj._id)),
      false
    );
    assert.equal(updatedClass.semesterSubjects['5'].subjects.length, 0);

    const updatedStudent = await Student.findById(student._id).lean();
    assert.equal(updatedStudent.electiveSubjects.length, 0);
  });

  it('rejects cross-department HoD removal and handles idempotent bulk-remove calls', async () => {
    const otherDept = await Department.create({
      name: 'Mechanical Engineering',
      code: 'MECH',
      isActive: true,
    });
    const otherHodToken = signTestToken({
      userId: new mongoose.Types.ObjectId(),
      role: 'hod',
      departmentId: otherDept._id.toString(),
    });

    const assignId = testClass.subjectAssignments[0]._id.toString();

    const forbiddenRes = await request(app)
      .delete(`/api/classes/${testClass._id}/subjects/${assignId}`)
      .set('Authorization', `Bearer ${otherHodToken}`);
    assert.equal(forbiddenRes.status, 403);

    // Valid bulk remove followed by idempotent repeat
    const first = await request(app)
      .post(`/api/classes/${testClass._id}/subjects/bulk-remove`)
      .set('Authorization', `Bearer ${hodToken}`)
      .send({ assignmentIds: [assignId, assignId, null, 'bad-id'] });
    assert.equal(first.status, 200);
    assert.equal(first.body.data.removedCount, 1);

    const second = await request(app)
      .post(`/api/classes/${testClass._id}/subjects/bulk-remove`)
      .set('Authorization', `Bearer ${hodToken}`)
      .send({ assignmentIds: [assignId] });
    assert.equal(second.status, 200);
    assert.equal(second.body.data.removedCount, 0);
  });
});
