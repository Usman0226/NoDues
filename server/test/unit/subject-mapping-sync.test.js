/**
 * subject-mapping-sync.test.js — Integration tests verifying that mapping or
 * synchronizing subjects across classes with active No-Dues batches updates
 * NodueRequest.facultySnapshot, NodueApproval records, student portal status,
 * and faculty pending queues cleanly without resetting unrelated approvals.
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

describe('Subject Mapping Sync to Active Batches & Student Portal', () => {
  let adminToken;
  let dept;
  let masterClass;
  let sectionA;
  let sectionB;
  let faculty1;
  let faculty2;
  let softSkillSubject;
  let coreSubject;
  let studentA;
  let studentB;
  let studentAToken;
  let studentBToken;
  let faculty1Token;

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

    [faculty1, faculty2] = await Faculty.create([
      {
        name: 'Mr. V. Anand Kumar',
        employeeId: 'FAC_ANAND',
        email: 'anand@mits.ac.in',
        password: 'Password@123',
        departmentId: dept._id,
        roleTags: ['faculty'],
        isActive: true,
      },
      {
        name: 'Dr. Existing Faculty',
        employeeId: 'FAC_EXISTING',
        email: 'existing@mits.ac.in',
        password: 'Password@123',
        departmentId: dept._id,
        roleTags: ['faculty'],
        isActive: true,
      },
    ]);
    faculty1Token = signTestToken({
      userId: faculty1._id.toString(),
      role: 'faculty',
      roleTags: ['faculty'],
      departmentId: dept._id.toString(),
    });

    [softSkillSubject, coreSubject] = await Subject.create([
      { name: 'Soft Skill', code: 'SS', semester: 5, isElective: false, isActive: true },
      { name: 'Software Engineering', code: '23CSD109', semester: 5, isElective: false, isActive: true },
    ]);

    masterClass = await Class.create({
      name: 'Semester 5 Curriculum Master',
      semester: 5,
      academicYear: '2026-27',
      departmentId: dept._id,
      isMaster: true,
      isActive: true,
      subjectAssignments: [],
    });

    [sectionA, sectionB] = await Class.create([
      {
        name: 'CSD-A',
        semester: 5,
        academicYear: '2026-27',
        departmentId: dept._id,
        isMaster: false,
        isActive: true,
        subjectAssignments: [
          {
            subjectId: coreSubject._id,
            subjectName: coreSubject.name,
            subjectCode: coreSubject.code,
            isElective: false,
            facultyId: faculty2._id,
            facultyName: faculty2.name,
          },
        ],
      },
      {
        name: 'CSD-B',
        semester: 5,
        academicYear: '2026-27',
        departmentId: dept._id,
        isMaster: false,
        isActive: true,
        subjectAssignments: [],
      },
    ]);

    [studentA, studentB] = await Student.create([
      {
        rollNo: '24691A3201',
        name: 'Student Alpha',
        email: 'alpha@mits.ac.in',
        classId: sectionA._id,
        departmentId: dept._id,
        semester: 5,
        currentSemester: 5,
        yearOfStudy: 3,
        isActive: true,
      },
      {
        rollNo: '24691A3202',
        name: 'Student Beta',
        email: 'beta@mits.ac.in',
        classId: sectionB._id,
        departmentId: dept._id,
        semester: 5,
        currentSemester: 5,
        yearOfStudy: 3,
        isActive: true,
      },
    ]);

    await Class.findByIdAndUpdate(sectionA._id, { studentIds: [studentA._id] });
    await Class.findByIdAndUpdate(sectionB._id, { studentIds: [studentB._id] });

    studentAToken = signTestToken({
      userId: studentA._id.toString(),
      role: 'student',
      roleTags: ['student'],
      departmentId: dept._id.toString(),
      classId: sectionA._id.toString(),
    });
    studentBToken = signTestToken({
      userId: studentB._id.toString(),
      role: 'student',
      roleTags: ['student'],
      departmentId: dept._id.toString(),
      classId: sectionB._id.toString(),
    });

    const [batchA, batchB] = await NodueBatch.create([
      {
        classId: sectionA._id,
        className: 'CSD-A',
        departmentId: dept._id,
        semester: 5,
        academicYear: '2026-27',
        initiatedBy: faculty2._id,
        status: 'active',
        totalStudents: 1,
      },
      {
        classId: sectionB._id,
        className: 'CSD-B',
        departmentId: dept._id,
        semester: 5,
        academicYear: '2026-27',
        initiatedBy: faculty2._id,
        status: 'active',
        totalStudents: 1,
      },
    ]);

    const [reqA, reqB] = await NodueRequest.create([
      {
        batchId: batchA._id,
        studentId: studentA._id,
        studentSnapshot: { rollNo: studentA.rollNo, name: studentA.name, departmentName: 'CSD' },
        facultySnapshot: {
          [coreSubject._id.toString()]: {
            facultyId: faculty2._id,
            facultyName: faculty2.name,
            subjectId: coreSubject._id,
            subjectName: coreSubject.name,
            subjectCode: coreSubject.code,
            roleTag: 'faculty',
            approvalType: 'subject',
          },
        },
        status: 'cleared',
      },
      {
        batchId: batchB._id,
        studentId: studentB._id,
        studentSnapshot: { rollNo: studentB.rollNo, name: studentB.name, departmentName: 'CSD' },
        facultySnapshot: {},
        status: 'cleared',
      },
    ]);

    await NodueApproval.create({
      requestId: reqA._id,
      batchId: batchA._id,
      studentId: studentA._id,
      studentRollNo: studentA.rollNo,
      studentName: studentA.name,
      facultyId: faculty2._id,
      facultyName: faculty2.name,
      subjectId: coreSubject._id,
      subjectName: coreSubject.name,
      approvalType: 'subject',
      roleTag: 'faculty',
      action: 'approved',
      actionedAt: new Date(),
    });
  });

  it('syncs Master Curriculum -> sections -> faculty assignment into active batches and shows in Student Portal', async () => {
    // Prime Student B's status cache before mapping Soft Skill (tests cache invalidation too)
    const preStatus = await request(app)
      .get('/api/student/status')
      .set('Authorization', `Bearer ${studentBToken}`);
    assert.equal(preStatus.status, 200);
    assert.equal(preStatus.body.data.approvals.length, 0);

    // 1. Add both subjects to Curriculum Master (unassigned faculty)
    const addCore = await request(app)
      .post(`/api/classes/${masterClass._id}/subjects`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectId: coreSubject._id.toString(), subjectCode: coreSubject.code });
    assert.equal(addCore.status, 201);

    const addSoft = await request(app)
      .post(`/api/classes/${masterClass._id}/subjects`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectId: softSkillSubject._id.toString(), subjectCode: softSkillSubject.code });
    assert.equal(addSoft.status, 201);

    // 2. Sync Master Curriculum to all Semester 5 sections
    const syncRes = await request(app)
      .post('/api/classes/master-curriculum/sync')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ departmentId: dept._id.toString(), semester: 5 });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.body.data.updatedSectionsCount, 2);

    // Confirm Section A kept its existing core subject approval intact (NOT reset!)
    const existingAppA = await NodueApproval.findOne({
      studentId: studentA._id,
      subjectId: coreSubject._id,
    }).lean();
    assert.equal(existingAppA.action, 'approved');

    // 3. Map faculty to Soft Skill on Section B via PATCH
    const updatedB = await Class.findById(sectionB._id).lean();
    const softAssignB = updatedB.subjectAssignments.find(
      (a) => a.subjectId.toString() === softSkillSubject._id.toString()
    );
    assert.ok(softAssignB);

    const patchB = await request(app)
      .patch(`/api/classes/${sectionB._id}/subjects/${softAssignB._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ facultyId: faculty1._id.toString(), subjectCode: 'SS' });
    assert.equal(patchB.status, 200);

    // 4. Verify Student Portal immediately reflects Soft Skill
    const postStatusB = await request(app)
      .get('/api/student/status')
      .set('Authorization', `Bearer ${studentBToken}`);
    assert.equal(postStatusB.status, 200);
    assert.equal(postStatusB.body.data.status, 'pending');
    const softCard = postStatusB.body.data.approvals.find(
      (a) => a.subjectName === 'Soft Skill'
    );
    assert.ok(softCard, 'Soft Skill must appear in Student B portal');
    assert.equal(softCard.facultyName, 'Mr. V. Anand Kumar');
    assert.equal(softCard.action, 'pending');

    // 5. Verify Faculty Pending queue includes Student B
    const facPending = await request(app)
      .get('/api/approvals/pending')
      .set('Authorization', `Bearer ${faculty1Token}`);
    assert.equal(facPending.status, 200);
    assert.ok(
      facPending.body.data.some(
        (item) => item.studentRollNo === '24691A3202' && item.subjectName === 'Soft Skill'
      ),
      'Soft Skill approval must appear in mapped faculty queue'
    );
  });

  it('syncs Master Curriculum with syncFaculty=true directly into active batches across all sections', async () => {
    await request(app)
      .post(`/api/classes/${masterClass._id}/subjects`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subjectId: softSkillSubject._id.toString(),
        facultyId: faculty1._id.toString(),
        subjectCode: 'SS',
      });

    await request(app)
      .post(`/api/classes/${masterClass._id}/subjects`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subjectId: coreSubject._id.toString(),
        facultyId: faculty2._id.toString(),
        subjectCode: coreSubject.code,
      });

    const syncRes = await request(app)
      .post('/api/classes/master-curriculum/sync')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ departmentId: dept._id.toString(), semester: 5, syncFaculty: true });
    assert.equal(syncRes.status, 200);

    // Both Student A and Student B portals should now include Soft Skill
    const [statusA, statusB] = await Promise.all([
      request(app).get('/api/student/status').set('Authorization', `Bearer ${studentAToken}`),
      request(app).get('/api/student/status').set('Authorization', `Bearer ${studentBToken}`),
    ]);

    assert.ok(statusA.body.data.approvals.some((a) => a.subjectName === 'Soft Skill' && a.facultyName === 'Mr. V. Anand Kumar'));
    assert.ok(statusB.body.data.approvals.some((a) => a.subjectName === 'Soft Skill' && a.facultyName === 'Mr. V. Anand Kumar'));

    // Section A's previously approved core subject stays approved (faculty stayed faculty2)
    const coreCardA = statusA.body.data.approvals.find((a) => a.subjectName === 'Software Engineering');
    assert.equal(coreCardA.action, 'approved');
    assert.equal(statusA.body.data.status, 'pending');
  });

  it('handles adding a subject without faculty then assigning faculty via propagateCohortSubjects', async () => {
    // Assign Soft Skill + Faculty on Section A directly
    const addA = await request(app)
      .post(`/api/classes/${sectionA._id}/subjects`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subjectId: softSkillSubject._id.toString(),
        facultyId: faculty1._id.toString(),
        subjectCode: 'SS',
      });
    assert.equal(addA.status, 201);

    // Propagate from Section A to Section B with overwrite + syncFaculty
    const propRes = await request(app)
      .post(`/api/classes/${sectionA._id}/propagate-cohort-subjects`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ overwrite: true, syncFaculty: true });
    assert.equal(propRes.status, 200);

    const statusB = await request(app)
      .get('/api/student/status')
      .set('Authorization', `Bearer ${studentBToken}`);
    assert.equal(statusB.status, 200);
    assert.ok(statusB.body.data.approvals.some((a) => a.subjectName === 'Soft Skill'));
    assert.ok(statusB.body.data.approvals.some((a) => a.subjectName === 'Software Engineering'));
  });

  it('allows adding unassigned subject cleanly without crash and activates when faculty is mapped later', async () => {
    // 1. Add Soft Skill to Section B with facultyId: null
    const addUnassigned = await request(app)
      .post(`/api/classes/${sectionB._id}/subjects`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ subjectId: softSkillSubject._id.toString(), facultyId: null });
    assert.equal(addUnassigned.status, 201);

    const countBefore = await NodueApproval.countDocuments({ studentId: studentB._id });
    assert.equal(countBefore, 0);

    // 2. Later map faculty1
    const assignmentId = addUnassigned.body.data.assignmentId;
    const patchRes = await request(app)
      .patch(`/api/classes/${sectionB._id}/subjects/${assignmentId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ facultyId: faculty1._id.toString() });
    assert.equal(patchRes.status, 200);

    const statusB = await request(app)
      .get('/api/student/status')
      .set('Authorization', `Bearer ${studentBToken}`);
    assert.equal(statusB.status, 200);
    assert.equal(statusB.body.data.approvals.length, 1);
    assert.equal(statusB.body.data.approvals[0].subjectName, 'Soft Skill');
    assert.equal(statusB.body.data.approvals[0].facultyName, 'Mr. V. Anand Kumar');
  });
});
