/**
 * co-curricular-year-assignment.test.js
 *
 * Integration tests verifying Co-Curricular item assignment, sync, and student
 * submission for Year 2 (and multi-year) students across all edge cases:
 * - Missing or stale student.yearOfStudy (null / undefined / stale Year 1)
 * - Creating and updating co-curricular types while batches are active
 * - Student creation, student import, class transfer, and addStudentToBatch
 * - Mentor / Class Teacher / Coordinator routing and mode switches
 * - Deactivation / reactivation sync and cross-department guards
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
import Class from '../../src/models/Class.js';
import Student from '../../src/models/Student.js';
import CoCurricularType from '../../src/models/CoCurricularType.js';
import NodueBatch from '../../src/models/NodueBatch.js';
import NodueRequest from '../../src/models/NodueRequest.js';
import NodueApproval from '../../src/models/NodueApproval.js';

describe('Co-Curricular Assignment for Year 2 Students & Edge Cases', () => {
  let adminToken;
  let hodToken;
  let dept;
  let otherDept;
  let coordinator;
  let mentor;
  let classTeacher;
  let year1Class;
  let year2Sem3Class;
  let year2Sem4Class;
  let year3Class;

  before(async () => {
    await setupTestEnvironment();
  });

  after(async () => {
    await teardownTestEnvironment();
  });

  beforeEach(async () => {
    await clearTestDatabase();

    dept = await Department.create({
      name: 'Computer Science & Engineering',
      code: 'CSE',
      isActive: true,
    });
    otherDept = await Department.create({
      name: 'Electronics',
      code: 'ECE',
      isActive: true,
    });

    coordinator = await Faculty.create({
      name: 'Dr. Coordinator',
      employeeId: 'EMP_CC_1',
      email: 'coord@mits.ac.in',
      password: 'Password@123',
      departmentId: dept._id,
      roleTags: ['faculty'],
      isActive: true,
    });

    mentor = await Faculty.create({
      name: 'Prof. Mentor',
      employeeId: 'EMP_MNT_1',
      email: 'mentor@mits.ac.in',
      password: 'Password@123',
      departmentId: dept._id,
      roleTags: ['faculty', 'mentor'],
      isActive: true,
    });

    classTeacher = await Faculty.create({
      name: 'Prof. Class Teacher',
      employeeId: 'EMP_CT_1',
      email: 'ct@mits.ac.in',
      password: 'Password@123',
      departmentId: dept._id,
      roleTags: ['faculty', 'hod'],
      isActive: true,
    });

    adminToken = signTestToken({
      userId: new mongoose.Types.ObjectId().toString(),
      role: 'admin',
      roleTags: ['admin'],
    });

    hodToken = signTestToken({
      userId: classTeacher._id.toString(),
      role: 'hod',
      roleTags: ['faculty', 'hod'],
      departmentId: dept._id.toString(),
    });

    [year1Class, year2Sem3Class, year2Sem4Class, year3Class] = await Class.create([
      {
        name: 'CSE-A',
        semester: 1,
        academicYear: '2026-27',
        departmentId: dept._id,
        classTeacherId: classTeacher._id,
        isActive: true,
      },
      {
        name: 'CSE-A Sem 3',
        semester: 3,
        academicYear: '2026-27',
        departmentId: dept._id,
        classTeacherId: classTeacher._id,
        isActive: true,
      },
      {
        name: 'CSE-B Sem 4',
        semester: 4,
        academicYear: '2026-27',
        departmentId: dept._id,
        classTeacherId: classTeacher._id,
        isActive: true,
      },
      {
        name: 'CSE-A Sem 5',
        semester: 5,
        academicYear: '2026-27',
        departmentId: dept._id,
        classTeacherId: classTeacher._id,
        isActive: true,
      },
    ]);
  });

  async function seedActiveBatchForClass(cls, students) {
    const batch = await NodueBatch.create({
      classId: cls._id,
      className: cls.name,
      departmentId: cls.departmentId,
      semester: cls.semester,
      academicYear: cls.academicYear,
      status: 'active',
      initiatedBy: classTeacher._id,
      totalStudents: students.length,
    });

    const requests = [];
    for (const s of students) {
      const req = await NodueRequest.create({
        batchId: batch._id,
        studentId: s._id,
        studentSnapshot: { rollNo: s.rollNo, name: s.name },
        facultySnapshot: {},
        status: 'pending',
      });
      requests.push(req);
    }
    return { batch, requests };
  }

  it('assigns newly created Year 2 co-curricular item to Sem 3 & Sem 4 students even when yearOfStudy is null or stale', async () => {
    const [y1Student, y2NullStudent, y2StaleStudent, y3Student] = await Student.create([
      {
        rollNo: '26CSE001',
        name: 'Year 1 Student',
        email: 'y1@mits.ac.in',
        classId: year1Class._id,
        departmentId: dept._id,
        semester: 1,
        yearOfStudy: 1,
        mentorId: mentor._id,
      },
      {
        rollNo: '25CSE001',
        name: 'Year 2 Null Year',
        email: 'y2null@mits.ac.in',
        classId: year2Sem3Class._id,
        departmentId: dept._id,
        semester: 3,
        yearOfStudy: null,
        mentorId: mentor._id,
      },
      {
        rollNo: '25CSE002',
        name: 'Year 2 Stale Year 1',
        email: 'y2stale@mits.ac.in',
        classId: year2Sem4Class._id,
        departmentId: dept._id,
        semester: 4,
        yearOfStudy: 1, // stale value from earlier year
        mentorId: mentor._id,
      },
      {
        rollNo: '24CSE001',
        name: 'Year 3 Student',
        email: 'y3@mits.ac.in',
        classId: year3Class._id,
        departmentId: dept._id,
        semester: 5,
        yearOfStudy: 3,
        mentorId: mentor._id,
      },
    ]);

    await seedActiveBatchForClass(year1Class, [y1Student]);
    await seedActiveBatchForClass(year2Sem3Class, [y2NullStudent]);
    await seedActiveBatchForClass(year2Sem4Class, [y2StaleStudent]);
    await seedActiveBatchForClass(year3Class, [y3Student]);

    const res = await request(app)
      .post('/api/co-curricular')
      .set('Authorization', `Bearer ${hodToken}`)
      .send({
        name: 'NPTEL Certification',
        code: 'NPTEL-Y2',
        applicableYears: [2],
        coordinatorId: coordinator._id.toString(),
        isOptional: false,
      });

    assert.equal(res.status, 201);
    const typeId = res.body.data._id;

    const approvals = await NodueApproval.find({ itemTypeId: typeId }).lean();
    const approvedStudentIds = approvals.map((a) => a.studentId.toString()).sort();
    assert.deepEqual(
      approvedStudentIds,
      [y2NullStudent._id.toString(), y2StaleStudent._id.toString()].sort()
    );

    // Check snapshots for Year 2 students have the entry, while Year 1 and Year 3 do not
    const y2Req = await NodueRequest.findOne({ studentId: y2NullStudent._id }).lean();
    assert.ok(y2Req.facultySnapshot?.[typeId], 'Year 2 Sem 3 request should include co-curricular snapshot');
    const y1Req = await NodueRequest.findOne({ studentId: y1Student._id }).lean();
    assert.equal(y1Req.facultySnapshot?.[typeId], undefined);
    const y3Req = await NodueRequest.findOne({ studentId: y3Student._id }).lean();
    assert.equal(y3Req.facultySnapshot?.[typeId], undefined);
  });

  it('syncs Year 2 selection on PATCH update: adds to Year 2 students and removes when unchecked', async () => {
    const [y2Student, y3Student] = await Student.create([
      {
        rollNo: '25CSE010',
        name: 'Year 2 Imported',
        email: 'y2imp@mits.ac.in',
        classId: year2Sem3Class._id,
        departmentId: dept._id,
        semester: 3,
        yearOfStudy: null,
        mentorId: mentor._id,
      },
      {
        rollNo: '24CSE010',
        name: 'Year 3 Student',
        email: 'y3s@mits.ac.in',
        classId: year3Class._id,
        departmentId: dept._id,
        semester: 5,
        yearOfStudy: null,
        mentorId: mentor._id,
      },
    ]);

    await seedActiveBatchForClass(year2Sem3Class, [y2Student]);
    await seedActiveBatchForClass(year3Class, [y3Student]);

    // Initially create for Year 3 only
    const createRes = await request(app)
      .post('/api/co-curricular')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'DigiLocker Verification',
        code: 'DIGI-01',
        departmentId: dept._id.toString(),
        applicableYears: [3],
        requiresMentorApproval: true,
        isOptional: false,
      });

    assert.equal(createRes.status, 201);
    const typeId = createRes.body.data._id;

    let approvals = await NodueApproval.find({ itemTypeId: typeId }).lean();
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].studentId.toString(), y3Student._id.toString());

    // Now edit and select Year 2 as well ([2, 3])
    const patchRes1 = await request(app)
      .patch(`/api/co-curricular/${typeId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        applicableYears: [2, 3],
        requiresMentorApproval: true,
      });

    assert.equal(patchRes1.status, 200);

    approvals = await NodueApproval.find({ itemTypeId: typeId }).lean();
    assert.equal(approvals.length, 2);
    assert.ok(approvals.some((a) => a.studentId.toString() === y2Student._id.toString()));
    assert.ok(approvals.some((a) => a.studentId.toString() === y3Student._id.toString()));

    // Now uncheck Year 3 and keep only Year 2 ([2])
    const patchRes2 = await request(app)
      .patch(`/api/co-curricular/${typeId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        applicableYears: [2],
        requiresMentorApproval: true,
      });

    assert.equal(patchRes2.status, 200);

    approvals = await NodueApproval.find({ itemTypeId: typeId }).lean();
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0].studentId.toString(), y2Student._id.toString());

    const y3Req = await NodueRequest.findOne({ studentId: y3Student._id }).lean();
    assert.equal(y3Req.facultySnapshot[typeId], undefined);
  });

  it('allows Year 2 student with stale yearOfStudy to submit co-curricular proof and handles batch initiation & addStudentToBatch', async () => {
    const ccType = await CoCurricularType.create({
      name: 'Internship Report',
      code: 'INT-Y2',
      departmentId: dept._id,
      applicableYears: [2],
      coordinatorId: coordinator._id,
      fields: [{ key: 'link', label: 'Drive Link', type: 'url', required: true }],
      isOptional: false,
      isActive: true,
    });

    const y2Student = await Student.create({
      rollNo: '25CSE020',
      name: 'Year 2 Batch Student',
      email: 'y2batch@mits.ac.in',
      classId: year2Sem3Class._id,
      departmentId: dept._id,
      semester: 3,
      yearOfStudy: 1, // stale
      mentorId: mentor._id,
    });

    // Initiate batch for Sem 3 class
    const initRes = await request(app)
      .post('/api/batch/initiate')
      .set('Authorization', `Bearer ${hodToken}`)
      .send({ classId: year2Sem3Class._id.toString() });

    assert.equal(initRes.status, 201);
    const batchId = initRes.body.data.batchId;

    const approval = await NodueApproval.findOne({
      batchId,
      studentId: y2Student._id,
      itemTypeId: ccType._id,
    }).lean();
    assert.ok(approval, 'Year 2 student with stale yearOfStudy should still receive Year 2 co-curricular on initiation');

    // Also create a new student manually without yearOfStudy (should auto-derive yearOfStudy = 2 and join active batch with CC)
    const createStudentRes = await request(app)
      .post('/api/students')
      .set('Authorization', `Bearer ${hodToken}`)
      .send({
        rollNo: '25CSE021',
        name: 'Late Joiner Year 2',
        email: 'latey2@mits.ac.in',
        classId: year2Sem3Class._id.toString(),
      });
    assert.equal(createStudentRes.status, 201);

    const lateStudent = await Student.findById(createStudentRes.body.data._id).lean();
    assert.equal(lateStudent.yearOfStudy, 2);
    assert.equal(lateStudent.currentSemester, 3);

    const lateApproval = await NodueApproval.findOne({
      batchId,
      studentId: lateStudent._id,
      itemTypeId: ccType._id,
    }).lean();
    assert.ok(lateApproval, 'Student created into active Year 2 batch should receive Year 2 co-curricular');

    // Also test addStudentToBatch endpoint directly
    const lateAddStudent = await Student.create({
      rollNo: '25CSE022',
      name: 'Manual Batch Add Y2',
      email: 'manualadd@mits.ac.in',
      classId: year2Sem3Class._id,
      departmentId: dept._id,
      semester: 3,
      yearOfStudy: null,
    });

    const addBatchRes = await request(app)
      .post(`/api/batch/${batchId}/students`)
      .set('Authorization', `Bearer ${hodToken}`)
      .send({ studentId: lateAddStudent._id.toString() });
    assert.equal(addBatchRes.status, 201);

    const addApproval = await NodueApproval.findOne({
      batchId,
      studentId: lateAddStudent._id,
      itemTypeId: ccType._id,
    }).lean();
    assert.ok(addApproval, 'addStudentToBatch should assign applicable Year 2 co-curricular items');

    // Year 2 student with stale yearOfStudy can submit proof
    const studentToken = signTestToken({
      userId: y2Student._id.toString(),
      role: 'student',
      rollNo: y2Student.rollNo,
    });
    const submitRes = await request(app)
      .post(`/api/co-curricular/${ccType._id}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ submittedData: { link: 'https://example.com/cert' } });

    assert.equal(submitRes.status, 200);
  });

  it('populates yearOfStudy when importing new students or transferring existing Year 1 students into Year 2', async () => {
    const existingY1 = await Student.create({
      rollNo: '25CSE099',
      name: 'Existing Transfer Student',
      email: 'transfer@mits.ac.in',
      classId: year1Class._id,
      departmentId: dept._id,
      semester: 1,
      yearOfStudy: 1,
    });

    const importRes = await request(app)
      .post('/api/import/students/commit')
      .set('Authorization', `Bearer ${hodToken}`)
      .send({
        batch: [
          {
            classId: year2Sem3Class._id.toString(),
            students: [
              { rollNo: '25CSE099', name: 'Existing Transfer Student', email: 'transfer@mits.ac.in' },
              { rollNo: '25CSE100', name: 'Brand New Y2 Import', email: 'newy2@mits.ac.in' },
            ],
          },
        ],
      });

    assert.equal(importRes.status, 201);

    const updatedTransfer = await Student.findById(existingY1._id).lean();
    assert.equal(updatedTransfer.semester, 3);
    assert.equal(updatedTransfer.currentSemester, 3);
    assert.equal(updatedTransfer.yearOfStudy, 2);

    const brandNew = await Student.findOne({ rollNo: '25CSE100' }).lean();
    assert.equal(brandNew.semester, 3);
    assert.equal(brandNew.currentSemester, 3);
    assert.equal(brandNew.yearOfStudy, 2);
  });

  it('enforces department scoping for AO/HoD and syncs deactivate/reactivate for Year 2', async () => {
    const y2Student = await Student.create({
      rollNo: '25CSE050',
      name: 'Scope Test Y2',
      email: 'scopey2@mits.ac.in',
      classId: year2Sem3Class._id,
      departmentId: dept._id,
      semester: 3,
      yearOfStudy: null,
      mentorId: mentor._id,
    });
    await seedActiveBatchForClass(year2Sem3Class, [y2Student]);

    const createRes = await request(app)
      .post('/api/co-curricular')
      .set('Authorization', `Bearer ${hodToken}`)
      .send({
        name: 'Hackathon Participation',
        code: 'HACK-Y2',
        applicableYears: [2],
        requiresClassTeacherApproval: true,
      });
    assert.equal(createRes.status, 201);
    const typeId = createRes.body.data._id;

    // Cross-department AO cannot modify
    const otherAoToken = signTestToken({
      userId: new mongoose.Types.ObjectId().toString(),
      role: 'ao',
      departmentId: otherDept._id.toString(),
    });
    const forbiddenRes = await request(app)
      .patch(`/api/co-curricular/${typeId}`)
      .set('Authorization', `Bearer ${otherAoToken}`)
      .send({ applicableYears: [1, 2] });
    assert.equal(forbiddenRes.status, 403);

    // Deactivate removes approval, reactivate restores it
    const delRes = await request(app)
      .delete(`/api/co-curricular/${typeId}`)
      .set('Authorization', `Bearer ${hodToken}`);
    assert.equal(delRes.status, 200);
    assert.equal(await NodueApproval.countDocuments({ itemTypeId: typeId }), 0);

    const actRes = await request(app)
      .post(`/api/co-curricular/${typeId}/activate`)
      .set('Authorization', `Bearer ${hodToken}`);
    assert.equal(actRes.status, 200);
    assert.equal(await NodueApproval.countDocuments({ itemTypeId: typeId }), 1);
  });
});
