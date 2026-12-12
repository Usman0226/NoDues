/**
 * batchSync.js
 *
 * Keeps NodueRequest / NodueApproval data in sync whenever class or student
 * data changes while a batch is active.
 *
 * Key design principles:
 *  1. Every function uses startSafeTransaction — works on M0 and replica sets.
 *  2. Cache invalidation is OUTSIDE the try/catch — it only runs on success,
 *     but is never skipped by a thrown error inside the transaction.
 *  3. Errors are logged but NOT re-thrown so callers can complete gracefully.
 */
import mongoose from 'mongoose';
import NodueBatch from '../models/NodueBatch.js';
import NodueRequest from '../models/NodueRequest.js';
import NodueApproval from '../models/NodueApproval.js';
import Class from '../models/Class.js';
import Student from '../models/Student.js';
import Faculty from '../models/Faculty.js';
import '../models/Department.js'; // Ensure Department schema is registered for standalone scripts
import Subject from '../models/Subject.js';
import CoCurricularType from '../models/CoCurricularType.js';
import logger from './logger.js';
import { invalidateEntityCache } from './cacheHooks.js';
import { pushEvent } from '../Controllers/sseController.js';
import {
  startSafeTransaction,
  commitSafeTransaction,
  abortSafeTransaction,
  getSessionOptions,
} from './safeTransaction.js';
import { recalcRequestStatus, bulkRecalcRequestStatus } from '../Controllers/approvalController.js';

/**
 * Resolves a student's authoritative academic year (1..4).
 * Class/batch semester takes precedence over student.yearOfStudy so students
 * imported without yearOfStudy or moved between classes with a stale yearOfStudy
 * always match the curriculum for their current class semester.
 */
export const resolveStudentAcademicYear = (student, clsOrBatch = null) => {
  const rawSemester =
    clsOrBatch?.semester ??
    student?.semesterOverride ??
    student?.currentSemester ??
    student?.semester;

  const semNum = Number(rawSemester);
  if (Number.isFinite(semNum) && semNum >= 1 && semNum <= 8) {
    return Math.ceil(semNum / 2);
  }

  const yrNum = Number(student?.yearOfStudy);
  if (Number.isFinite(yrNum) && yrNum >= 1 && yrNum <= 4) {
    return Math.trunc(yrNum);
  }

  return 1;
};

/**
 * Normalizes applicableYears into unique sorted integers in 1..4.
 */
export const normalizeApplicableYears = (years) => {
  if (!Array.isArray(years)) return [];
  return [...new Set(
    years.map(Number).filter((y) => Number.isInteger(y) && y >= 1 && y <= 4)
  )].sort((a, b) => a - b);
};

const resolveCoCurricularAssignee = (item, { student, cls, mentorMap, ctInfo, facultyMap }) => {
  const isMentorMode = Boolean(item.requiresMentorApproval);
  const isCTMode = Boolean(item.requiresClassTeacherApproval);

  let assignedFacultyId = null;
  let roleTag = 'coCurricular_coordinator';

  if (isMentorMode) {
    assignedFacultyId = student?.mentorId || null;
    roleTag = 'coCurricular_mentor';
  } else if (isCTMode) {
    assignedFacultyId = cls?.classTeacherId || null;
    roleTag = 'coCurricular_classTeacher';
  } else {
    assignedFacultyId = item.coordinatorId?._id || item.coordinatorId || null;
    roleTag = 'coCurricular_coordinator';
  }

  // Fallback: if mentor/CT mode is selected but student/class has none assigned, use coordinator if present
  if ((isMentorMode || isCTMode) && !assignedFacultyId && item.coordinatorId) {
    assignedFacultyId = item.coordinatorId?._id || item.coordinatorId;
    roleTag = 'coCurricular_coordinator';
  }

  if (!assignedFacultyId) return null;

  const idStr = assignedFacultyId.toString();
  let facultyName = null;
  if (facultyMap instanceof Map && facultyMap.has(idStr)) {
    facultyName = facultyMap.get(idStr);
  } else if (roleTag === 'coCurricular_mentor') {
    facultyName = mentorMap instanceof Map
      ? mentorMap.get(student?.mentorId?.toString())
      : (mentorMap?.[student?.mentorId?.toString()] || "Student's Mentor");
  } else if (roleTag === 'coCurricular_classTeacher') {
    facultyName = ctInfo?.name || 'Class Teacher';
  } else {
    facultyName = item.coordinatorId?.name || null;
  }

  return { assignedFacultyId, roleTag, facultyName: facultyName || null };
};

const runWithWriteConflictRetry = async (fn, maxRetries = 3) => {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const isWriteConflict =
        err?.code === 112 ||
        err?.codeName === 'WriteConflict' ||
        err?.message?.includes('Write conflict');
      if (isWriteConflict && attempt < maxRetries) {
        const delay = 50 * Math.pow(2, attempt - 1) + Math.random() * 50;
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      throw err;
    }
  }
};

// ── syncSubjectRemoval ────────────────────────────────────────────────────────
export const syncSubjectRemoval = async (classId, subjectId) => {
  let succeeded = false;
  let activeBatchId = null;
  let activeBatchDeptId = null;
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);

    const activeBatch = await NodueBatch.findOne({ classId, status: 'active' }).session(session).lean();
    if (!activeBatch) {
      await commitSafeTransaction(session);
      return; 
    }
    activeBatchId = activeBatch._id.toString();
    activeBatchDeptId = activeBatch.departmentId?.toString() || null;

    logger.info('sync_subject_removal_started', { batchId: activeBatch._id, subjectId });

    // 1. Bulk Update Requests: Remove subject from snapshots
    // Note: We use dot notation to unset a dynamic key in the Mixed object
    await NodueRequest.updateMany(
      { batchId: activeBatch._id },
      { $unset: { [`facultySnapshot.${subjectId}`]: "" } },
      getSessionOptions(session)
    );

    // 2. Bulk Delete Approvals
    const deleteResult = await NodueApproval.deleteMany(
      { batchId: activeBatch._id, subjectId, approvalType: 'subject' }, 
      getSessionOptions(session)
    );

    // 3. Bulk Recalculate Status for all affected students
    const affectedRequests = await NodueRequest.find({ batchId: activeBatch._id }).session(session).select('_id').lean();
    const requestIds = affectedRequests.map(r => r._id);
    await bulkRecalcRequestStatus(requestIds, session);

    await commitSafeTransaction(session);
    succeeded = true;

    logger.audit('SYNC_SUBJECT_REMOVED', {
      batchId: activeBatch._id.toString(),
      subjectId: subjectId.toString(),
      approvalsDeleted: deleteResult.deletedCount,
    });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('sync_subject_removal_failed', { classId, subjectId, error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', 'all');
    invalidateEntityCache('class', classId);
    if (activeBatchId) {
      invalidateEntityCache('batch', activeBatchId, activeBatchDeptId);
    }
  }
};

// ── bulkSyncSubjectRemoval ──────────────────────────────────────────────────
export const bulkSyncSubjectRemoval = async (classId, subjectIds) => {
  if (!subjectIds || !subjectIds.length) return;
  let succeeded = false;
  let activeBatchId = null;
  let activeBatchDeptId = null;
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);

    const activeBatch = await NodueBatch.findOne({ classId, status: 'active' }).session(session).lean();
    if (!activeBatch) {
      await commitSafeTransaction(session);
      return;
    }
    activeBatchId = activeBatch._id.toString();
    activeBatchDeptId = activeBatch.departmentId?.toString() || null;

    logger.info('bulk_sync_subject_removal_started', { batchId: activeBatch._id, subjectIds });

    // 1. Bulk Update Requests: Unset all removed subjects from facultySnapshot
    const unsetFields = {};
    for (const sid of subjectIds) {
      unsetFields[`facultySnapshot.${sid}`] = "";
    }

    await NodueRequest.updateMany(
      { batchId: activeBatch._id },
      { $unset: unsetFields },
      getSessionOptions(session)
    );

    // 2. Bulk Delete Approvals for all removed subjects
    const deleteResult = await NodueApproval.deleteMany(
      { batchId: activeBatch._id, subjectId: { $in: subjectIds }, approvalType: 'subject' },
      getSessionOptions(session)
    );

    // 3. Bulk Recalculate Status for all affected students
    const affectedRequests = await NodueRequest.find({ batchId: activeBatch._id }).session(session).select('_id').lean();
    const requestIds = affectedRequests.map((r) => r._id);
    await bulkRecalcRequestStatus(requestIds, session);

    await commitSafeTransaction(session);
    succeeded = true;

    logger.audit('BULK_SYNC_SUBJECT_REMOVED', {
      batchId: activeBatch._id.toString(),
      subjectCount: subjectIds.length,
      approvalsDeleted: deleteResult.deletedCount,
    });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('bulk_sync_subject_removal_failed', { classId, subjectIds, error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', 'all');
    invalidateEntityCache('class', classId);
    if (activeBatchId) {
      invalidateEntityCache('batch', activeBatchId, activeBatchDeptId);
    }
  }
};

const invalidateSubjectBatchCaches = ({
  classId,
  departmentId = null,
  batchId = null,
  facultyIds = [],
  studentIds = [],
}) => {
  if (classId) {
    invalidateEntityCache('class', classId.toString(), departmentId);
  }
  if (batchId) {
    invalidateEntityCache('batch', batchId.toString(), departmentId);
  }
  for (const fid of new Set(facultyIds.filter(Boolean).map((id) => id.toString()))) {
    invalidateEntityCache('faculty', fid, departmentId);
  }
  for (const sid of new Set(studentIds.filter(Boolean).map((id) => id.toString()))) {
    invalidateEntityCache('student', sid);
  }
};

// ── syncSubjectUpdate ─────────────────────────────────────────────────────────
export const syncSubjectUpdate = async (classId, subjectId, facultyData = {}) => {
  if (!classId || !subjectId) return;

  const { facultyId = null, facultyName = null, subjectCode } = facultyData;
  let effectiveSubjectName = facultyData.subjectName || null;
  let effectiveSubjectCode = subjectCode || null;
  let isElective = facultyData.isElective;

  if (isElective === undefined || !effectiveSubjectName || !effectiveSubjectCode) {
    const [clsDoc, subjectDoc] = await Promise.all([
      Class.findById(classId).select('subjectAssignments').lean(),
      Subject.findById(subjectId).select('name code isElective').lean(),
    ]);
    const assigned = clsDoc?.subjectAssignments?.find(
      (a) => a.subjectId?.toString() === subjectId.toString()
    );
    effectiveSubjectName = effectiveSubjectName || assigned?.subjectName || subjectDoc?.name || 'Subject';
    effectiveSubjectCode = effectiveSubjectCode || assigned?.subjectCode || subjectDoc?.code || null;
    if (isElective === undefined) {
      isElective = Boolean(assigned?.isElective ?? subjectDoc?.isElective);
    }
  }

  // Elective approvals belong only to students who selected the elective, never class-wide.
  if (isElective) return;

  // Clearing faculty removes orphaned class-wide approvals so students aren't blocked on null faculty.
  if (!facultyId) {
    await syncSubjectRemoval(classId, subjectId);
    return;
  }

  let succeeded = false;
  let cachePayload = null;

  try {
    await runWithWriteConflictRetry(async () => {
      const session = await mongoose.startSession();
      try {
        await startSafeTransaction(session);
        const opt = getSessionOptions(session);

        const activeBatch = await NodueBatch.findOne({ classId, status: 'active' }).session(session).lean();
        if (!activeBatch) {
          await commitSafeTransaction(session);
          return;
        }

        const affectedRequests = await NodueRequest.find({ batchId: activeBatch._id })
          .session(session)
          .select('_id studentId studentSnapshot facultySnapshot')
          .lean();

        if (affectedRequests.length === 0) {
          await commitSafeTransaction(session);
          return;
        }

        const existingApprovals = await NodueApproval.find({
          batchId: activeBatch._id,
          subjectId,
          approvalType: 'subject',
        })
          .session(session)
          .select('_id requestId facultyId facultyName subjectName')
          .lean();

        const targetFacultyStr = facultyId.toString();
        const existingByReqId = new Map();
        const changedApprovalIds = [];
        const metadataOnlyApprovalIds = [];
        const touchedFacultyIds = [facultyId];

        for (const app of existingApprovals) {
          const reqIdStr = app.requestId.toString();
          existingByReqId.set(reqIdStr, app);
          if (app.facultyId?.toString() !== targetFacultyStr) {
            changedApprovalIds.push(app._id);
            if (app.facultyId) touchedFacultyIds.push(app.facultyId);
          } else if (
            app.facultyName !== facultyName ||
            app.subjectName !== effectiveSubjectName
          ) {
            metadataOnlyApprovalIds.push(app._id);
          }
        }

        const missingApprovalOps = [];
        const snapshotEntry = {
          facultyId,
          facultyName,
          subjectId,
          subjectName: effectiveSubjectName,
          subjectCode: effectiveSubjectCode,
          roleTag: 'faculty',
          approvalType: 'subject',
        };

        const snapshotBulkOps = [];
        const sidKey = subjectId.toString();

        for (const req of affectedRequests) {
          const reqIdStr = req._id.toString();
          if (!existingByReqId.has(reqIdStr)) {
            missingApprovalOps.push({
              updateOne: {
                filter: {
                  requestId: req._id,
                  subjectId,
                  approvalType: 'subject',
                },
                update: {
                  $setOnInsert: {
                    requestId: req._id,
                    batchId: activeBatch._id,
                    studentId: req.studentId,
                    studentRollNo: req.studentSnapshot?.rollNo,
                    studentName: req.studentSnapshot?.name,
                    facultyId,
                    facultyName,
                    subjectId,
                    subjectName: effectiveSubjectName,
                    approvalType: 'subject',
                    roleTag: 'faculty',
                    action: 'pending',
                  },
                },
                upsert: true,
              },
            });
          }

          const existingSnap = Array.isArray(req.facultySnapshot)
            ? req.facultySnapshot.find((f) => f.subjectId?.toString() === sidKey)
            : req.facultySnapshot?.[sidKey];

          const snapUnchanged =
            existingSnap &&
            existingSnap.facultyId?.toString() === targetFacultyStr &&
            existingSnap.facultyName === facultyName &&
            existingSnap.subjectName === effectiveSubjectName &&
            existingSnap.subjectCode === effectiveSubjectCode;

          if (!snapUnchanged) {
            snapshotBulkOps.push({
              updateOne: {
                filter: { _id: req._id },
                update: { $set: { [`facultySnapshot.${sidKey}`]: snapshotEntry } },
              },
            });
          }
        }

        const hasMutations =
          snapshotBulkOps.length > 0 ||
          changedApprovalIds.length > 0 ||
          metadataOnlyApprovalIds.length > 0 ||
          missingApprovalOps.length > 0;

        if (!hasMutations) {
          await commitSafeTransaction(session);
          return;
        }

        if (snapshotBulkOps.length > 0) {
          await NodueRequest.bulkWrite(snapshotBulkOps, { ordered: false, ...opt });
        }

        if (changedApprovalIds.length > 0) {
          await NodueApproval.updateMany(
            { _id: { $in: changedApprovalIds } },
            {
              facultyId,
              facultyName,
              subjectName: effectiveSubjectName,
              action: 'pending',
              actionedAt: null,
              dueType: null,
              remarks: null,
            },
            opt
          );
        }

        if (metadataOnlyApprovalIds.length > 0) {
          await NodueApproval.updateMany(
            { _id: { $in: metadataOnlyApprovalIds } },
            { facultyName, subjectName: effectiveSubjectName },
            opt
          );
        }

        if (missingApprovalOps.length > 0) {
          await NodueApproval.bulkWrite(missingApprovalOps, { ordered: false, ...opt });
        }

        if (changedApprovalIds.length > 0 || missingApprovalOps.length > 0) {
          await bulkRecalcRequestStatus(
            affectedRequests.map((r) => r._id),
            session
          );
        }

        await commitSafeTransaction(session);
        succeeded = true;
        cachePayload = {
          classId,
          departmentId: activeBatch.departmentId?.toString() || null,
          batchId: activeBatch._id.toString(),
          facultyIds: touchedFacultyIds,
          studentIds: affectedRequests.map((r) => r.studentId),
        };

        logger.audit('SYNC_SUBJECT_UPDATED', {
          batchId: activeBatch._id.toString(),
          subjectId: sidKey,
          newFacultyId: targetFacultyStr,
          approvalsInserted: missingApprovalOps.length,
          approvalsReassigned: changedApprovalIds.length,
        });
      } catch (err) {
        await abortSafeTransaction(session);
        throw err;
      } finally {
        session.endSession();
      }
    });
  } catch (err) {
    logger.error('sync_subject_update_failed', { classId, subjectId, error: err.message });
  }

  if (succeeded && cachePayload) {
    invalidateSubjectBatchCaches(cachePayload);
  }
};

// ── syncStudentUpdate ─────────────────────────────────────────────────────────
/**
 * Propagate changes to a student's basic details (Name, RollNo) to all
 * active batch requests and approvals.
 */
export const syncStudentUpdate = async (studentId, { name, rollNo }) => {
  let succeeded = false;
  const affectedBatches = [];
  const affectedClassIds = [];
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);

    // 1. Identify active batches for this student
    const activeRequests = await NodueRequest.find({ studentId }).session(session).select('batchId').lean();
    if (!activeRequests.length) {
      await commitSafeTransaction(session);
      return;
    }

    const batchIds = activeRequests.map(r => r.batchId);
    const activeBatches = await NodueBatch.find({ _id: { $in: batchIds }, status: 'active' })
      .session(session).select('_id classId departmentId').lean();
    const activeBatchIds = activeBatches.map(b => b._id);

    if (activeBatchIds.length === 0) {
      await commitSafeTransaction(session);
      return;
    }

    activeBatches.forEach((b) => {
      affectedBatches.push({ id: b._id.toString(), deptId: b.departmentId?.toString() || null });
      if (b.classId) affectedClassIds.push(b.classId.toString());
    });

    // 2. Bulk Update Requests: Update student snapshot
    const requestUpdate = {};
    if (name) requestUpdate["studentSnapshot.name"] = name;
    if (rollNo) requestUpdate["studentSnapshot.rollNo"] = rollNo;

    const requestResult = await NodueRequest.updateMany(
      { studentId, batchId: { $in: activeBatchIds } },
      { $set: requestUpdate },
      getSessionOptions(session)
    );

    // 3. Bulk Update Approvals
    const approvalUpdate = {};
    if (name) approvalUpdate.studentName = name;
    if (rollNo) approvalUpdate.studentRollNo = rollNo;

    await NodueApproval.updateMany(
      { studentId, batchId: { $in: activeBatchIds } },
      { $set: approvalUpdate },
      getSessionOptions(session)
    );

    await commitSafeTransaction(session);
    succeeded = true;
    logger.audit('SYNC_STUDENT_UPDATED', { studentId, requestsModified: requestResult.modifiedCount, name, rollNo });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('sync_student_update_failed', { studentId, error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', studentId.toString());
    for (const cid of [...new Set(affectedClassIds)]) {
      invalidateEntityCache('class', cid);
    }
    for (const b of affectedBatches) {
      invalidateEntityCache('batch', b.id, b.deptId);
    }
    pushEvent([studentId.toString()], 'APPROVAL_UPDATED', { reason: 'STUDENT_UPDATED' });
  }
};

// ── syncMentorUpdate ──────────────────────────────────────────────────────────
export const syncMentorUpdate = async (studentId, mentorId, mentorName) => {
  let succeeded = false;
  let activeBatchClassId = null;
  let activeBatchId = null;
  let activeBatchDeptId = null;
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);
    const opt = getSessionOptions(session);

    const request = await NodueRequest.findOne({ studentId }).sort({ createdAt: -1 }).session(session);
    if (!request) {
      await commitSafeTransaction(session);
      return;
    }

    const activeBatch = await NodueBatch.findOne({ _id: request.batchId, status: 'active' })
      .session(session).lean();
    if (!activeBatch) {
      await commitSafeTransaction(session);
      return;
    }
    activeBatchClassId = activeBatch.classId;
    activeBatchId = activeBatch._id.toString();
    activeBatchDeptId = activeBatch.departmentId?.toString() || null;

    if (!mentorId) {
      // Mentor cleared: remove orphaned mentor approval so student isn't blocked on null facultyId
      if (Array.isArray(request.facultySnapshot)) {
        request.facultySnapshot = request.facultySnapshot.filter((f) => f.roleTag !== 'mentor');
      } else if (request.facultySnapshot) {
        delete request.facultySnapshot['mentor'];
        request.markModified('facultySnapshot');
      }
      await NodueApproval.deleteMany({ requestId: request._id, roleTag: 'mentor' }, opt);
      await request.save(opt);
      await recalcRequestStatus(request._id, session);
      await commitSafeTransaction(session);
      succeeded = true;
    } else {
      // 1. Update facultySnapshot (both 'mentor' and 'coCurricular_mentor' entries)
      if (Array.isArray(request.facultySnapshot)) {
        const idx = request.facultySnapshot.findIndex(f => f.roleTag === 'mentor');
        if (idx !== -1) {
          request.facultySnapshot[idx] = { ...request.facultySnapshot[idx], facultyId: mentorId, facultyName: mentorName };
        } else {
          request.facultySnapshot.push({
            facultyId: mentorId, facultyName: mentorName, roleTag: 'mentor',
            approvalType: 'mentor', subjectName: 'Mentor',
          });
        }

        request.facultySnapshot.forEach((f, idx) => {
          if (f.roleTag === 'coCurricular_mentor') {
            request.facultySnapshot[idx].facultyId = mentorId;
            request.facultySnapshot[idx].facultyName = mentorName;
          }
        });
      } else if (request.facultySnapshot) {
        request.facultySnapshot['mentor'] = {
          facultyId: mentorId, facultyName: mentorName, roleTag: 'mentor',
          approvalType: 'mentor', subjectId: null, subjectName: 'Mentor',
        };
        
        Object.keys(request.facultySnapshot).forEach(key => {
          if (request.facultySnapshot[key].roleTag === 'coCurricular_mentor') {
            request.facultySnapshot[key].facultyId = mentorId;
            request.facultySnapshot[key].facultyName = mentorName;
          }
        });
        request.markModified('facultySnapshot');
      }

      // 2. Perform database updates for approvals
      await NodueApproval.findOneAndUpdate(
        { requestId: request._id, roleTag: 'mentor' },
        { 
          studentId: request.studentId,
          batchId: request.batchId,
          studentRollNo: request.studentSnapshot?.rollNo,
          studentName: request.studentSnapshot?.name,
          facultyId: mentorId, 
          facultyName: mentorName, 
          subjectName: 'Mentor',
          approvalType: 'mentor',
          action: 'pending', 
          actionedAt: null, 
          dueType: null, 
          remarks: null 
        },
        { upsert: true, ...opt }
      );

      await NodueApproval.updateMany(
        { requestId: request._id, roleTag: 'coCurricular_mentor' },
        { facultyId: mentorId, facultyName: mentorName, action: 'pending', actionedAt: null },
        opt
      );

      await request.save(opt);
      await recalcRequestStatus(request._id, session);
      await commitSafeTransaction(session);
      succeeded = true;
    }

    logger.audit('SYNC_MENTOR_UPDATED', {
      studentId: studentId.toString(),
      newMentorId: mentorId ? mentorId.toString() : null,
    });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('sync_mentor_update_failed', { studentId, error: err.message });
  } finally {
    session.endSession();
  }

  // Cache invalidation outside try — runs only on success
  if (succeeded) {
    invalidateEntityCache('student', studentId.toString());
    if (activeBatchClassId) {
      invalidateEntityCache('class', activeBatchClassId.toString());
    }
    if (activeBatchId) {
      invalidateEntityCache('batch', activeBatchId, activeBatchDeptId);
    }
    const pushTargets = [studentId.toString(), ...(mentorId ? [mentorId.toString()] : [])];
    pushEvent([studentId.toString()], 'APPROVAL_UPDATED', { batchId: activeBatchId });
    if (mentorId) pushEvent([mentorId.toString()], 'PENDING_LIST_UPDATE', { batchId: activeBatchId });
    void pushTargets;
  }
};

// ── syncElectiveAddition ──────────────────────────────────────────────────────
export const syncElectiveAddition = async (studentId, electiveData) => {
  let succeeded = false;
  let activeBatchId = null;
  let activeBatchDeptId = null;
  let activeClassId = null;
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);

    const request = await NodueRequest.findOne({ studentId }).sort({ createdAt: -1 }).session(session);
    if (!request) {
      await commitSafeTransaction(session);
      return;
    }

    const activeBatch = await NodueBatch.findOne({ _id: request.batchId, status: 'active' })
      .session(session).lean();
    if (!activeBatch) {
      await commitSafeTransaction(session);
      return;
    }
    activeBatchId = activeBatch._id.toString();
    activeBatchDeptId = activeBatch.departmentId?.toString() || null;
    activeClassId = activeBatch.classId?.toString() || null;

    const { subjectId, subjectName, subjectCode, facultyId, facultyName } = electiveData;

    // Add to facultySnapshot
    if (Array.isArray(request.facultySnapshot)) {
      request.facultySnapshot.push({
        facultyId, facultyName, subjectId, subjectName, subjectCode,
        roleTag: 'faculty', approvalType: 'subject',
      });
    } else if (request.facultySnapshot) {
      request.facultySnapshot[subjectId.toString()] = {
        facultyId, facultyName, subjectId, subjectName, subjectCode,
        roleTag: 'faculty', approvalType: 'subject',
      };
      request.markModified('facultySnapshot');
    }
    await request.save(getSessionOptions(session));

    // Create approval record (upsert avoids duplicate key errors if retried)
    await NodueApproval.findOneAndUpdate(
      { requestId: request._id, subjectId, approvalType: 'subject' },
      {
        $setOnInsert: {
          requestId: request._id,
          batchId: activeBatch._id,
          studentId,
          studentRollNo: request.studentSnapshot?.rollNo,
          studentName: request.studentSnapshot?.name,
          facultyId, subjectId, subjectName,
          facultyName,
          approvalType: 'subject',
          roleTag: 'faculty',
          action: 'pending',
        },
      },
      { upsert: true, ...getSessionOptions(session) }
    );

    // Recalculate status
    await recalcRequestStatus(request._id, session);

    await commitSafeTransaction(session);
    succeeded = true;
    logger.audit('SYNC_ELECTIVE_ADDED', { studentId, subjectId });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('sync_elective_addition_failed', { studentId, error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', studentId.toString());
    if (activeClassId) invalidateEntityCache('class', activeClassId);
    if (activeBatchId) invalidateEntityCache('batch', activeBatchId, activeBatchDeptId);
    pushEvent([studentId.toString()], 'APPROVAL_UPDATED', { batchId: activeBatchId });
    if (electiveData?.facultyId) {
      pushEvent([electiveData.facultyId.toString()], 'PENDING_LIST_UPDATE', { batchId: activeBatchId });
    }
  }
};

// ── syncElectiveRemoval ───────────────────────────────────────────────────────
export const syncElectiveRemoval = async (studentId, subjectId) => {
  let succeeded = false;
  let activeBatchId = null;
  let activeBatchDeptId = null;
  let activeClassId = null;
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);

    const request = await NodueRequest.findOne({ studentId }).sort({ createdAt: -1 }).session(session);
    if (!request) {
      await commitSafeTransaction(session);
      return;
    }

    const activeBatch = await NodueBatch.findOne({ _id: request.batchId, status: 'active' })
      .session(session).lean();
    if (!activeBatch) {
      await commitSafeTransaction(session);
      return;
    }
    activeBatchId = activeBatch._id.toString();
    activeBatchDeptId = activeBatch.departmentId?.toString() || null;
    activeClassId = activeBatch.classId?.toString() || null;

    // Remove from facultySnapshot
    if (Array.isArray(request.facultySnapshot)) {
      request.facultySnapshot = request.facultySnapshot.filter(
        f => f.subjectId?.toString() !== subjectId.toString()
      );
    } else if (request.facultySnapshot) {
      delete request.facultySnapshot[subjectId.toString()];
      request.markModified('facultySnapshot');
    }
    await request.save(getSessionOptions(session));

    await NodueApproval.deleteOne(
      { requestId: request._id, subjectId, approvalType: 'subject' },
      getSessionOptions(session)
    );

    // Recalculate status
    await recalcRequestStatus(request._id, session);

    await commitSafeTransaction(session);
    succeeded = true;
    logger.audit('SYNC_ELECTIVE_REMOVED', { studentId, subjectId });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('sync_elective_removal_failed', { studentId, error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', studentId.toString());
    if (activeClassId) invalidateEntityCache('class', activeClassId);
    if (activeBatchId) invalidateEntityCache('batch', activeBatchId, activeBatchDeptId);
    pushEvent([studentId.toString()], 'APPROVAL_UPDATED', { batchId: activeBatchId });
  }
};

// ── syncElectiveUpdate ────────────────────────────────────────────────────────
/**
 * When a student's elective faculty is changed while a batch is active, update
 * the existing NodueApproval record and the facultySnapshot on the request.
 * This ensures the old faculty no longer sees a pending approval and the new
 * faculty immediately sees it.
 */
export const syncElectiveUpdate = async (studentId, subjectId, { facultyId, facultyName }) => {
  let succeeded = false;
  let activeBatchId = null;
  let activeBatchDeptId = null;
  let activeClassId = null;
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);

    const request = await NodueRequest.findOne({ studentId }).sort({ createdAt: -1 }).session(session);
    if (!request) {
      await commitSafeTransaction(session);
      return;
    }

    const activeBatch = await NodueBatch.findOne({ _id: request.batchId, status: 'active' })
      .session(session).lean();
    if (!activeBatch) {
      await commitSafeTransaction(session);
      return;
    }
    activeBatchId = activeBatch._id.toString();
    activeBatchDeptId = activeBatch.departmentId?.toString() || null;
    activeClassId = activeBatch.classId?.toString() || null;

    // Update the approval record to point to the new faculty
    await NodueApproval.findOneAndUpdate(
      { requestId: request._id, subjectId, approvalType: 'subject' },
      {
        $set: {
          facultyId,
          facultyName,
          // Reset to pending so the new faculty sees it as actionable
          action: 'pending',
          actionedAt: null,
          dueType: null,
          remarks: null,
        }
      },
      getSessionOptions(session)
    );

    // Update the facultySnapshot on the request
    if (Array.isArray(request.facultySnapshot)) {
      const entry = request.facultySnapshot.find(
        f => f.subjectId?.toString() === subjectId.toString()
      );
      if (entry) {
        entry.facultyId   = facultyId;
        entry.facultyName = facultyName;
        request.markModified('facultySnapshot');
      }
    } else if (request.facultySnapshot?.[subjectId.toString()]) {
      request.facultySnapshot[subjectId.toString()].facultyId   = facultyId;
      request.facultySnapshot[subjectId.toString()].facultyName = facultyName;
      request.markModified('facultySnapshot');
    }
    await request.save(getSessionOptions(session));
    await recalcRequestStatus(request._id, session);

    await commitSafeTransaction(session);
    succeeded = true;
    logger.audit('SYNC_ELECTIVE_UPDATED', { studentId, subjectId, newFacultyId: facultyId });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('sync_elective_update_failed', { studentId, error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', studentId.toString());
    if (activeClassId) invalidateEntityCache('class', activeClassId);
    if (activeBatchId) invalidateEntityCache('batch', activeBatchId, activeBatchDeptId);
    pushEvent([studentId.toString()], 'APPROVAL_UPDATED', { batchId: activeBatchId });
    if (facultyId) pushEvent([facultyId.toString()], 'PENDING_LIST_UPDATE', { batchId: activeBatchId });
  }
};

// ── syncStudentDeactivation ───────────────────────────────────────────────────
export const syncStudentDeactivation = async (studentId) => {
  let succeeded = false;
  const affectedClassIds = [];
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);

    // Fetch ALL requests for this student, not just the latest.
    // Only remove requests from active batches; historical (closed-batch) records are preserved.
    const allRequests = await NodueRequest.find({ studentId }).session(session).lean();
    if (!allRequests.length) {
      await commitSafeTransaction(session);
      return;
    }

    const batchIds = [...new Set(allRequests.map(r => r.batchId.toString()))];
    const activeBatches = await NodueBatch.find({ _id: { $in: batchIds }, status: 'active' })
      .session(session).select('_id classId').lean();
    const activeBatchMap = new Map(activeBatches.map(b => [b._id.toString(), b]));

    if (!activeBatches.length) {
      // No active batches — nothing to clean up in live data
      await commitSafeTransaction(session);
      return;
    }

    activeBatches.forEach(b => { if (b.classId) affectedClassIds.push(b.classId.toString()); });

    const activeRequestIds = allRequests
      .filter(r => activeBatchMap.has(r.batchId.toString()))
      .map(r => r._id);

    if (activeRequestIds.length > 0) {
      const opt = getSessionOptions(session);
      await NodueApproval.deleteMany({ requestId: { $in: activeRequestIds } }, opt);
      await NodueRequest.deleteMany({ _id: { $in: activeRequestIds } }, opt);
      for (const b of activeBatches) {
        const remainingCount = await NodueRequest.countDocuments({ batchId: b._id }).session(session);
        await NodueBatch.findByIdAndUpdate(b._id, { totalStudents: remainingCount }, opt);
      }
    }

    await commitSafeTransaction(session);
    succeeded = true;
    logger.audit('SYNC_STUDENT_DEACTIVATED', {
      studentId,
      removedRequests: activeRequestIds.length,
      preservedHistorical: allRequests.length - activeRequestIds.length,
    });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('sync_student_deactivation_failed', { studentId, error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', 'all');
    [...new Set(affectedClassIds)].forEach(cid => invalidateEntityCache('class', cid));
  }
};

// ── bulkSyncMentorUpdate ──────────────────────────────────────────────────────
/**
 * Synchronizes mentor changes for a list of students across all active batches.
 */
export const bulkSyncMentorUpdate = async (studentIds, mentorId, mentorName) => {
  if (!Array.isArray(studentIds) || studentIds.length === 0) return;

  const activeRequests = await NodueRequest.find({ studentId: { $in: studentIds } })
    .select('batchId')
    .lean();
  if (!activeRequests.length) return;

  const batchIds = [...new Set(activeRequests.map((r) => r.batchId.toString()))];
  const activeBatches = await NodueBatch.find({ _id: { $in: batchIds }, status: 'active' })
    .select('_id')
    .lean();

  for (const b of activeBatches) {
    await reconcileBatch(b._id, {
      studentFilterIds: studentIds,
      reason: 'BULK_MENTOR_UPDATE',
    });
  }

  void mentorId;
  void mentorName;
  logger.audit('BULK_SYNC_MENTOR_UPDATED', { count: studentIds.length, batches: activeBatches.length });
};

// ── bulkSyncStudentDeactivation ───────────────────────────────────────────────
export const bulkSyncStudentDeactivation = async (studentIds) => {
  let succeeded = false;
  const affectedClassIds = [];
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);

    const requests = await NodueRequest.find({ studentId: { $in: studentIds } })
      .populate('batchId').session(session);
    const requestIds = requests.map(r => r._id);

    requests.forEach(r => {
      const cid = r.batchId?.classId?.toString();
      if (cid) affectedClassIds.push(cid);
    });

    if (requestIds.length > 0) {
      const opt = getSessionOptions(session);
      const activeReqBatchIds = [
        ...new Set(
          requests
            .filter((r) => r.batchId?.status === 'active')
            .map((r) => r.batchId._id.toString())
        ),
      ];
      await NodueApproval.deleteMany({ requestId: { $in: requestIds } }, opt);
      await NodueRequest.deleteMany({ _id: { $in: requestIds } }, opt);
      for (const bid of activeReqBatchIds) {
        const remainingCount = await NodueRequest.countDocuments({ batchId: bid }).session(session);
        await NodueBatch.findByIdAndUpdate(bid, { totalStudents: remainingCount }, opt);
      }
    }

    await commitSafeTransaction(session);
    succeeded = true;
    logger.audit('BULK_SYNC_STUDENT_DEACTIVATED', { count: requestIds.length });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('bulk_sync_student_deactivation_failed', { error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', 'all');
    const uniqueClassIds = [...new Set(affectedClassIds)];
    for (const cid of uniqueClassIds) {
      invalidateEntityCache('class', cid);
    }
  }
};

/**
 * Generates faculty snapshot and approval records for a single student.
 * Used during batch initiation, student creation, and class changes.
 */
export const generateStudentSnapshotData = (student, cls, {
  hodAccount,
  ctInfo,
  mentorMap, // Map<facultyId, name>
  coCurricularItems
}) => {
  const snapshot = {};

  // 1. HOD/AO
  // HoD/AO clearance removed per user request (2026-04-29)

  // 2. Class Subjects
  for (const s of cls.subjectAssignments ?? []) {
    if (!s.facultyId || s.isElective) continue;
    snapshot[s.subjectId.toString()] = {
      facultyId: s.facultyId,
      facultyName: s.facultyName,
      subjectId: s.subjectId,
      subjectName: s.subjectName,
      subjectCode: s.subjectCode,
      roleTag: 'faculty',
      approvalType: 'subject',
    };
  }

  // 3. Class Teacher
  if (cls.classTeacherId) {
    snapshot['classTeacher'] = {
      facultyId: cls.classTeacherId,
      facultyName: ctInfo?.name ?? null,
      roleTag: 'classTeacher',
      approvalType: 'classTeacher',
      subjectId: null,
      subjectName: 'Class Teacher',
    };
  }

  // 4. Mentor
  if (student.mentorId) {
    snapshot['mentor'] = {
      facultyId: student.mentorId,
      facultyName: mentorMap instanceof Map 
        ? mentorMap.get(student.mentorId.toString()) 
        : (mentorMap?.[student.mentorId.toString()] || null),
      roleTag: 'mentor',
      approvalType: 'mentor',
      subjectId: null,
      subjectName: 'Mentor',
    };
  }

  // 5. Electives
  for (const e of student.electiveSubjects ?? []) {
    if (!e.facultyId) continue;
    snapshot[e.subjectId.toString()] = {
      facultyId: e.facultyId,
      facultyName: e.facultyName,
      subjectId: e.subjectId,
      subjectName: e.subjectName,
      subjectCode: e.subjectCode,
      roleTag: 'faculty',
      approvalType: 'subject',
    };
  }

  // 6. Co-Curricular
  const activeStudentYear = resolveStudentAcademicYear(student, cls);
  const applicableItems = (coCurricularItems ?? []).filter((item) =>
    normalizeApplicableYears(item.applicableYears).includes(activeStudentYear)
  );

  for (const item of applicableItems) {
    const resolved = resolveCoCurricularAssignee(item, { student, cls, mentorMap, ctInfo });
    if (!resolved) continue;

    snapshot[item._id.toString()] = {
      facultyId: resolved.assignedFacultyId,
      facultyName: resolved.facultyName,
      subjectId: null,
      subjectName: item.name,
      subjectCode: item.code,
      roleTag: resolved.roleTag,
      approvalType: 'coCurricular',
      itemTypeId: item._id,
      itemTypeName: item.name,
      itemCode: item.code,
      isOptional: item.isOptional || false
    };
  }

  return snapshot;
};

// ── syncClassChange ───────────────────────────────────────────────────────────
export const syncClassChange = async (studentId, oldClassId, newClassId) => {

  let succeeded = false;
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);

    const opt = getSessionOptions(session);

    // 1. Deactivate old request and its approvals ONLY if it belongs to an ACTIVE in-flight batch.
    // Immutable academic history: Completed/closed clearance requests from previous semesters are permanent records and must NEVER be deleted.
    const oldRequest = await NodueRequest.findOne({ studentId }).sort({ createdAt: -1 }).session(session);
    if (oldRequest) {
      const oldBatch = await NodueBatch.findById(oldRequest.batchId).session(session).lean();
      if (oldBatch && oldBatch.status === 'active') {
        await NodueApproval.deleteMany({ requestId: oldRequest._id }, opt);
        await NodueRequest.deleteOne({ _id: oldRequest._id }, opt);
        const remainingOld = await NodueRequest.countDocuments({ batchId: oldBatch._id }).session(session);
        await NodueBatch.findByIdAndUpdate(oldBatch._id, { totalStudents: remainingOld }, opt);
      }
    }

    // 2. Check if new class has an active batch
    const activeBatch = await NodueBatch.findOne({ classId: newClassId, status: 'active' })
      .session(session).lean();
    if (!activeBatch) {
      await commitSafeTransaction(session);
      succeeded = true;
      return;
    }

    // 3. Create new request for the new class batch
    const student = await Student.findOne({ _id: studentId, isActive: true }).session(session).lean();
    if (!student) {
      await commitSafeTransaction(session);
      succeeded = true;
      return;
    }

    const existingInNewBatch = await NodueRequest.findOne({
      batchId: activeBatch._id,
      studentId,
    }).session(session).lean();
    if (existingInNewBatch) {
      await commitSafeTransaction(session);
      succeeded = true;
      return;
    }

    const cls = await Class.findById(newClassId)
      .session(session)
      .select('name departmentId semester academicYear classTeacherId subjectAssignments')
      .populate('departmentId', 'name')
      .lean();
    if (!cls) {
      await commitSafeTransaction(session);
      return;
    }

    // Execute serially on transactional session to prevent parallel txnNumber collisions on replica sets
    const hodAccount = await Faculty.findOne({
      departmentId: cls.departmentId._id,
      roleTags: { $in: ['hod', 'ao'] },
      isActive: true,
    }).session(session).select('name roleTags').lean();
    const ctInfo = cls.classTeacherId
      ? await Faculty.findById(cls.classTeacherId).session(session).select('name').lean()
      : null;
    const mentor = student.mentorId
      ? await Faculty.findById(student.mentorId).session(session).select('name').lean()
      : null;
    const coCurricularItems = await CoCurricularType.find({
      departmentId: cls.departmentId._id,
      isActive: true,
    }).populate('coordinatorId', 'name').session(session).lean();

    const mentorMap = new Map();
    if (student.mentorId && mentor) {
      mentorMap.set(student.mentorId.toString(), mentor.name);
    }

    const snapshot = generateStudentSnapshotData(student, cls, {
      hodAccount,
      ctInfo,
      mentorMap,
      coCurricularItems
    });

    const requestId = new mongoose.Types.ObjectId();

    await NodueRequest.create([{
      _id: requestId,
      batchId: activeBatch._id,
      studentId,
      studentSnapshot: { 
        rollNo: student.rollNo, 
        name: student.name, 
        departmentName: cls.departmentId?.name 
      },
      facultySnapshot: snapshot,
      status: 'pending',
    }], opt);

    const approvals = Object.values(snapshot)
      .filter((f) => Boolean(f.facultyId))
      .map((f) => ({
        requestId,
        batchId: activeBatch._id,
        studentId,
        studentRollNo: student.rollNo,
        studentName: student.name,
        facultyId: f.facultyId,
        subjectId: f.subjectId ?? null,
        subjectName: f.subjectName ?? null,
        itemTypeId: f.itemTypeId ?? null,
        itemTypeName: f.itemTypeName ?? null,
        itemCode: f.itemCode ?? null,
        isOptional: f.isOptional ?? false,
        approvalType: f.approvalType,
        roleTag: f.roleTag,
        action: f.approvalType === 'coCurricular' ? 'not_submitted' : 'pending',
      }));

    if (approvals.length > 0) {
      await NodueApproval.insertMany(approvals, { ordered: false, ...opt });
    }

    const updatedTotal = await NodueRequest.countDocuments({ batchId: activeBatch._id }).session(session);
    await NodueBatch.findByIdAndUpdate(activeBatch._id, { totalStudents: updatedTotal }, opt);

    await commitSafeTransaction(session);
    succeeded = true;
    logger.audit('SYNC_CLASS_CHANGE_COMPLETED', { studentId, oldClassId, newClassId, batchId: activeBatch._id });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('sync_class_change_failed', { studentId, error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', studentId.toString());
    if (oldClassId) invalidateEntityCache('class', oldClassId.toString());
    if (newClassId) invalidateEntityCache('class', newClassId.toString());
    const touchedBatches = await NodueBatch.find({
      classId: { $in: [oldClassId, newClassId].filter(Boolean) },
      status: 'active',
    })
      .select('_id departmentId')
      .lean();
    for (const b of touchedBatches) {
      invalidateEntityCache('batch', b._id.toString(), b.departmentId?.toString() || null);
    }
    pushEvent([studentId.toString()], 'APPROVAL_UPDATED', { reason: 'CLASS_CHANGED' });
  }
};

// ── syncSubjectAddition ───────────────────────────────────────────────────────
export const syncSubjectAddition = async (classId, subjectData) => {
  if (!classId || !subjectData?.subjectId || !subjectData?.facultyId || subjectData?.isElective) {
    return;
  }
  await syncSubjectUpdate(classId, subjectData.subjectId, subjectData);
};

// ── syncClassSubjectMappings ──────────────────────────────────────────────────
/**
 * Reconciles bulk subject assignment changes (Master Curriculum Sync, Cohort
 * Propagation, Clone Subjects, Timetable Commit) against an active batch.
 */
export const syncClassSubjectMappings = async (classId, beforeSubjects = [], afterSubjects = []) => {
  if (!classId) return;

  const hasActiveBatch = await NodueBatch.exists({ classId, status: 'active' });
  if (!hasActiveBatch) return;

  const afterBySubId = new Map();
  for (const s of afterSubjects || []) {
    if (s?.subjectId) {
      afterBySubId.set(s.subjectId.toString(), s);
    }
  }

  const beforeBySubId = new Map();
  const removedSubjectIds = [];
  for (const b of beforeSubjects || []) {
    if (!b?.subjectId) continue;
    const sid = b.subjectId.toString();
    beforeBySubId.set(sid, b);
    if (!b.isElective && !afterBySubId.has(sid)) {
      removedSubjectIds.push(b.subjectId);
    }
  }

  if (removedSubjectIds.length > 0) {
    await bulkSyncSubjectRemoval(classId, removedSubjectIds);
  }

  for (const s of afterSubjects || []) {
    if (!s?.subjectId || s.isElective) continue;
    const prev = beforeBySubId.get(s.subjectId.toString());
    if (s.facultyId) {
      await syncSubjectUpdate(classId, s.subjectId, {
        subjectName: s.subjectName,
        subjectCode: s.subjectCode,
        facultyId: s.facultyId,
        facultyName: s.facultyName,
        isElective: s.isElective,
      });
    } else if (prev?.facultyId) {
      await syncSubjectUpdate(classId, s.subjectId, {
        facultyId: null,
        isElective: s.isElective,
      });
    }
  }
};

// ── syncCoCurricularAddition ──────────────────────────────────────────────────
/**
 * Adds a new co-curricular item to all applicable students in active batches.
 */
export const syncCoCurricularAddition = async (typeId) => {
  let succeeded = false;
  let touchedBatches = [];

  try {
    await runWithWriteConflictRetry(async () => {
      const session = await mongoose.startSession();
      try {
        await startSafeTransaction(session);
        const opt = getSessionOptions(session);

        const type = await CoCurricularType.findById(typeId).session(session).lean();
        if (!type || type.isActive === false) {
          await commitSafeTransaction(session);
          return;
        }

        const activeBatches = await NodueBatch.find({
          departmentId: type.departmentId,
          status: 'active',
        }).session(session).lean();

        if (activeBatches.length === 0) {
          await commitSafeTransaction(session);
          return;
        }

        const applicableYears = normalizeApplicableYears(type.applicableYears);
        const batchIds = activeBatches.map((b) => b._id);
        const batchMap = new Map(activeBatches.map((b) => [b._id.toString(), b]));

        const requests = await NodueRequest.find({ batchId: { $in: batchIds } })
          .session(session)
          .select('_id batchId studentId')
          .lean();

        if (requests.length === 0) {
          await commitSafeTransaction(session);
          return;
        }

        const studentIds = [...new Set(requests.map((r) => r.studentId.toString()))];
        const [students, classes, existingApprovals] = await Promise.all([
          Student.find({ _id: { $in: studentIds } })
            .session(session)
            .select('_id mentorId yearOfStudy semester currentSemester semesterOverride name rollNo classId')
            .lean(),
          Class.find({ _id: { $in: activeBatches.map((b) => b.classId) } })
            .session(session)
            .select('_id classTeacherId semester')
            .lean(),
          NodueApproval.find({ batchId: { $in: batchIds }, itemTypeId: type._id })
            .session(session)
            .select('requestId')
            .lean(),
        ]);

        const studentMap = new Map(students.map((s) => [s._id.toString(), s]));
        const classMap = new Map(classes.map((c) => [c._id.toString(), c]));
        const existingApprovalReqIds = new Set(existingApprovals.map((a) => a.requestId.toString()));

        const mentorIds = [...new Set(students.map((s) => s.mentorId?.toString()).filter(Boolean))];
        const ctIds = [...new Set(classes.map((c) => c.classTeacherId?.toString()).filter(Boolean))];
        const faculties = await Faculty.find({
          _id: { $in: [...mentorIds, ...ctIds, type.coordinatorId].filter(Boolean) },
        }).session(session).select('name').lean();
        const facultyMap = new Map(faculties.map((f) => [f._id.toString(), f.name]));

        const approvalOps = [];
        const requestBulkOps = [];
        const requestIds = [];
        const batchIdSet = new Set();

        for (const req of requests) {
          if (existingApprovalReqIds.has(req._id.toString())) continue;

          const student = studentMap.get(req.studentId.toString());
          if (!student) continue;

          const cls = classMap.get(student.classId?.toString()) || batchMap.get(req.batchId?.toString());
          const effectiveYear = resolveStudentAcademicYear(student, cls);

          if (applicableYears.length > 0 && !applicableYears.includes(effectiveYear)) {
            continue;
          }

          const resolved = resolveCoCurricularAssignee(type, { student, cls, facultyMap });
          if (!resolved) continue;

          approvalOps.push({
            updateOne: {
              filter: { requestId: req._id, itemTypeId: type._id },
              update: {
                $setOnInsert: {
                  requestId: req._id,
                  batchId: req.batchId,
                  studentId: student._id,
                  studentRollNo: student.rollNo,
                  studentName: student.name,
                  facultyId: resolved.assignedFacultyId,
                  subjectId: null,
                  subjectName: type.name,
                  approvalType: 'coCurricular',
                  roleTag: resolved.roleTag,
                  itemTypeId: type._id,
                  itemTypeName: type.name,
                  itemCode: type.code,
                  isOptional: type.isOptional || false,
                  action: 'not_submitted',
                },
              },
              upsert: true,
            },
          });

          const snapshotEntry = {
            facultyId: resolved.assignedFacultyId,
            facultyName: resolved.facultyName,
            subjectId: null,
            subjectName: type.name,
            subjectCode: type.code,
            roleTag: resolved.roleTag,
            approvalType: 'coCurricular',
            itemTypeId: type._id,
            itemTypeName: type.name,
            itemCode: type.code,
            isOptional: type.isOptional || false,
          };

          requestBulkOps.push({
            updateOne: {
              filter: { _id: req._id },
              update: { $set: { [`facultySnapshot.${type._id}`]: snapshotEntry } },
            },
          });
          requestIds.push(req._id);
          batchIdSet.add(req.batchId.toString());
        }

        if (approvalOps.length > 0) {
          await NodueApproval.bulkWrite(approvalOps, { ordered: false, ...opt });
          await NodueRequest.bulkWrite(requestBulkOps, { ordered: false, ...opt });
          await bulkRecalcRequestStatus(requestIds, session);
        }

        await commitSafeTransaction(session);
        succeeded = true;
        touchedBatches = [...batchIdSet].map((bid) => ({
          batchId: bid,
          departmentId: type.departmentId?.toString() || null,
        }));
        logger.audit('SYNC_CO_CURRICULAR_ADDED', { typeId, count: approvalOps.length });
      } catch (err) {
        await abortSafeTransaction(session);
        throw err;
      } finally {
        session.endSession();
      }
    });
  } catch (err) {
    logger.error('sync_co_curricular_addition_failed', { typeId, error: err.message });
  }

  if (succeeded) {
    invalidateEntityCache('student', 'all');
    for (const b of touchedBatches) {
      invalidateEntityCache('batch', b.batchId, b.departmentId);
    }
  }
};

// ── syncCoCurricularUpdate ────────────────────────────────────────────────────
/**
 * Synchronizes co-curricular item updates (name, coordinator, applicableYears, modes)
 * with all active batches, deriving each student's year from their class/batch semester
 * when yearOfStudy is missing or out of sync.
 */
export const syncCoCurricularUpdate = async (typeId) => {
  let succeeded = false;
  let touchedBatches = [];

  try {
    await runWithWriteConflictRetry(async () => {
      const session = await mongoose.startSession();
      try {
        await startSafeTransaction(session);
        const opt = getSessionOptions(session);

        const type = await CoCurricularType.findById(typeId).session(session).lean();
        if (!type) {
          await commitSafeTransaction(session);
          return;
        }

        const activeBatches = await NodueBatch.find({
          departmentId: type.departmentId,
          status: 'active',
        }).session(session).lean();

        if (activeBatches.length === 0) {
          await commitSafeTransaction(session);
          return;
        }

        const applicableYears = normalizeApplicableYears(type.applicableYears);
        const batchIds = activeBatches.map((b) => b._id);
        const batchMap = new Map(activeBatches.map((b) => [b._id.toString(), b]));

        const [existingApprovals, allRequests, classes] = await Promise.all([
          NodueApproval.find({ itemTypeId: typeId, batchId: { $in: batchIds } }).session(session).lean(),
          NodueRequest.find({ batchId: { $in: batchIds } }).session(session).select('_id batchId studentId facultySnapshot').lean(),
          Class.find({ _id: { $in: activeBatches.map((b) => b.classId) } })
            .session(session)
            .select('_id classTeacherId semester')
            .lean(),
        ]);

        const requestByIdMap = new Map(allRequests.map((r) => [r._id.toString(), r]));
        const allStudentIds = [...new Set(allRequests.map((r) => r.studentId.toString()))];
        const allStudents = await Student.find({ _id: { $in: allStudentIds } })
          .session(session)
          .select('_id mentorId yearOfStudy semester currentSemester semesterOverride name rollNo classId')
          .lean();

        const studentMap = new Map(allStudents.map((s) => [s._id.toString(), s]));
        const classMap = new Map(classes.map((c) => [c._id.toString(), c]));

        const mentorIds = [...new Set(allStudents.map((s) => s.mentorId?.toString()).filter(Boolean))];
        const ctIds = [...new Set(classes.map((c) => c.classTeacherId?.toString()).filter(Boolean))];
        const faculties = await Faculty.find({
          _id: { $in: [...mentorIds, ...ctIds, type.coordinatorId].filter(Boolean) },
        }).session(session).select('name').lean();
        const facultyMap = new Map(faculties.map((f) => [f._id.toString(), f.name]));

        const approvalBulkOps = [];
        const requestBulkOps = [];
        const affectedRequestIds = new Set();
        const touchedBatchIds = new Set();
        const processedRequestIds = new Set();

        // 1. Process Updates/Removals for existing approval records
        for (const app of existingApprovals) {
          const reqIdStr = app.requestId.toString();
          const req = requestByIdMap.get(reqIdStr);
          const student = studentMap.get(app.studentId.toString());

          if (!student || !req) {
            approvalBulkOps.push({ deleteOne: { filter: { _id: app._id } } });
            continue;
          }

          if (processedRequestIds.has(reqIdStr)) {
            approvalBulkOps.push({ deleteOne: { filter: { _id: app._id } } });
            continue;
          }
          processedRequestIds.add(reqIdStr);

          const cls = classMap.get(student.classId?.toString()) || batchMap.get(req.batchId?.toString());
          const effectiveYear = resolveStudentAcademicYear(student, cls);
          const isApplicable = applicableYears.includes(effectiveYear);
          const isDeactivated = type.isActive === false;
          const resolved = (!isApplicable || isDeactivated)
            ? null
            : resolveCoCurricularAssignee(type, { student, cls, facultyMap });

          if (!isApplicable || isDeactivated || !resolved) {
            approvalBulkOps.push({ deleteOne: { filter: { _id: app._id } } });
            requestBulkOps.push({
              updateOne: {
                filter: { _id: req._id },
                update: { $unset: { [`facultySnapshot.${typeId}`]: '' } },
              },
            });
            affectedRequestIds.add(reqIdStr);
            touchedBatchIds.add(req.batchId.toString());
            continue;
          }

          const existingSnap = Array.isArray(req.facultySnapshot)
            ? req.facultySnapshot.find((f) => f.itemTypeId?.toString() === String(typeId))
            : req.facultySnapshot?.[String(typeId)];

          const approvalChanged =
            String(app.facultyId || '') !== String(resolved.assignedFacultyId) ||
            app.subjectName !== type.name ||
            app.itemTypeName !== type.name ||
            app.itemCode !== type.code ||
            app.roleTag !== resolved.roleTag ||
            Boolean(app.isOptional) !== Boolean(type.isOptional);

          const snapshotChanged =
            !existingSnap ||
            String(existingSnap.facultyId || '') !== String(resolved.assignedFacultyId) ||
            existingSnap.facultyName !== resolved.facultyName ||
            existingSnap.subjectName !== type.name ||
            existingSnap.subjectCode !== type.code ||
            existingSnap.roleTag !== resolved.roleTag ||
            Boolean(existingSnap.isOptional) !== Boolean(type.isOptional);

          if (approvalChanged) {
            approvalBulkOps.push({
              updateOne: {
                filter: { _id: app._id },
                update: {
                  $set: {
                    facultyId: resolved.assignedFacultyId,
                    subjectName: type.name,
                    itemTypeName: type.name,
                    itemCode: type.code,
                    roleTag: resolved.roleTag,
                    isOptional: type.isOptional || false,
                  },
                },
              },
            });
            affectedRequestIds.add(reqIdStr);
            touchedBatchIds.add(req.batchId.toString());
          }

          if (snapshotChanged) {
            requestBulkOps.push({
              updateOne: {
                filter: { _id: req._id },
                update: {
                  $set: {
                    [`facultySnapshot.${typeId}`]: {
                      facultyId: resolved.assignedFacultyId,
                      facultyName: resolved.facultyName,
                      subjectId: null,
                      subjectName: type.name,
                      subjectCode: type.code,
                      roleTag: resolved.roleTag,
                      approvalType: 'coCurricular',
                      itemTypeId: type._id,
                      itemTypeName: type.name,
                      itemCode: type.code,
                      isOptional: type.isOptional || false,
                    },
                  },
                },
              },
            });
            affectedRequestIds.add(reqIdStr);
            touchedBatchIds.add(req.batchId.toString());
          }
        }

        if (approvalBulkOps.length > 0) {
          await NodueApproval.bulkWrite(approvalBulkOps, { ordered: false, ...opt });
        }
        if (requestBulkOps.length > 0) {
          await NodueRequest.bulkWrite(requestBulkOps, { ordered: false, ...opt });
        }

        // 2. Handle Additions (applicable students in active batches who do not have this item yet)
        if (type.isActive !== false) {
          const additionApprovalOps = [];
          const additionRequestBulkOps = [];

          for (const req of allRequests) {
            const reqIdStr = req._id.toString();
            if (processedRequestIds.has(reqIdStr)) continue;

            const student = studentMap.get(req.studentId.toString());
            if (!student) continue;

            const cls = classMap.get(student.classId?.toString()) || batchMap.get(req.batchId?.toString());
            const effectiveYear = resolveStudentAcademicYear(student, cls);
            if (!applicableYears.includes(effectiveYear)) continue;

            const resolved = resolveCoCurricularAssignee(type, { student, cls, facultyMap });
            if (!resolved) continue;

            additionApprovalOps.push({
              updateOne: {
                filter: { requestId: req._id, itemTypeId: type._id },
                update: {
                  $setOnInsert: {
                    requestId: req._id,
                    batchId: req.batchId,
                    studentId: student._id,
                    studentRollNo: student.rollNo,
                    studentName: student.name,
                    facultyId: resolved.assignedFacultyId,
                    subjectId: null,
                    subjectName: type.name,
                    approvalType: 'coCurricular',
                    roleTag: resolved.roleTag,
                    itemTypeId: type._id,
                    itemTypeName: type.name,
                    itemCode: type.code,
                    isOptional: type.isOptional || false,
                    action: 'not_submitted',
                  },
                },
                upsert: true,
              },
            });

            additionRequestBulkOps.push({
              updateOne: {
                filter: { _id: req._id },
                update: {
                  $set: {
                    [`facultySnapshot.${typeId}`]: {
                      facultyId: resolved.assignedFacultyId,
                      facultyName: resolved.facultyName,
                      subjectId: null,
                      subjectName: type.name,
                      subjectCode: type.code,
                      roleTag: resolved.roleTag,
                      approvalType: 'coCurricular',
                      itemTypeId: type._id,
                      itemTypeName: type.name,
                      itemCode: type.code,
                      isOptional: type.isOptional || false,
                    },
                  },
                },
              },
            });
            affectedRequestIds.add(reqIdStr);
            touchedBatchIds.add(req.batchId.toString());
          }

          if (additionApprovalOps.length > 0) {
            await NodueApproval.bulkWrite(additionApprovalOps, { ordered: false, ...opt });
          }
          if (additionRequestBulkOps.length > 0) {
            await NodueRequest.bulkWrite(additionRequestBulkOps, { ordered: false, ...opt });
          }
        }

        // 3. Recalculate status for all affected requests
        if (affectedRequestIds.size > 0) {
          await bulkRecalcRequestStatus(Array.from(affectedRequestIds), session);
        }

        await commitSafeTransaction(session);
        succeeded = true;
        touchedBatches = [...touchedBatchIds].map((bid) => ({
          batchId: bid,
          departmentId: type.departmentId?.toString() || null,
        }));
        logger.audit('SYNC_CO_CURRICULAR_UPDATED', { typeId, affectedCount: affectedRequestIds.size });
      } catch (err) {
        await abortSafeTransaction(session);
        throw err;
      } finally {
        session.endSession();
      }
    });
  } catch (err) {
    logger.error('sync_co_curricular_update_failed', { typeId, error: err.message });
  }

  if (succeeded) {
    invalidateEntityCache('student', 'all');
    for (const b of touchedBatches) {
      invalidateEntityCache('batch', b.batchId, b.departmentId);
    }
  }
};

export const syncCoCurricularRemoval = async (departmentId, typeId) => {
  let succeeded = false;
  let batchIdsToInvalidate = [];
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);
    const opt = getSessionOptions(session);

    const activeBatches = await NodueBatch.find({ departmentId, status: 'active' }).session(session).lean();
    if (activeBatches.length === 0) {
      await commitSafeTransaction(session);
      return;
    }

    const batchIds = activeBatches.map(b => b._id);
    batchIdsToInvalidate = batchIds.map(id => id.toString());

    // 1. Bulk Remove from facultySnapshot
    await NodueRequest.updateMany(
      { batchId: { $in: batchIds } },
      { $unset: { [`facultySnapshot.${typeId}`]: "" } },
      opt
    );

    // 2. Delete approvals
    await NodueApproval.deleteMany({
      batchId: { $in: batchIds },
      itemTypeId: typeId
    }, opt);

    // 3. Status Recalc
    const affectedRequests = await NodueRequest.find({ batchId: { $in: batchIds } }).session(session).select('_id').lean();
    await bulkRecalcRequestStatus(affectedRequests.map(r => r._id), session);

    await commitSafeTransaction(session);
    succeeded = true;
    logger.audit('SYNC_CO_CURRICULAR_REMOVED', { typeId });
  } catch (err) {
    await abortSafeTransaction(session);
    logger.error('sync_co_curricular_removal_failed', { typeId, error: err.message });
  } finally {
    session.endSession();
  }

  if (succeeded) {
    invalidateEntityCache('student', 'all');
    const deptStr = departmentId?.toString() || null;
    for (const bid of batchIdsToInvalidate) {
      invalidateEntityCache('batch', bid, deptStr);
    }
  }
};

const getApprovalCheckpointKey = (app) => {
  if (app.approvalType === 'subject' && app.subjectId) {
    return `subject:${app.subjectId.toString()}`;
  }
  if (app.roleTag === 'classTeacher' || app.approvalType === 'classTeacher') {
    return 'classTeacher';
  }
  if (app.roleTag === 'mentor' || app.approvalType === 'mentor') {
    return 'mentor';
  }
  if (app.approvalType === 'coCurricular' && app.itemTypeId) {
    return `coCurricular:${app.itemTypeId.toString()}`;
  }
  return `other:${app._id?.toString() || Math.random()}`;
};

const getSnapshotEntryKey = (entry) => {
  if (entry.approvalType === 'subject' && entry.subjectId) {
    return `subject:${entry.subjectId.toString()}`;
  }
  if (entry.roleTag === 'classTeacher' || entry.approvalType === 'classTeacher') {
    return 'classTeacher';
  }
  if (entry.roleTag === 'mentor' || entry.approvalType === 'mentor') {
    return 'mentor';
  }
  if (entry.approvalType === 'coCurricular' && entry.itemTypeId) {
    return `coCurricular:${entry.itemTypeId.toString()}`;
  }
  return null;
};

const normalizeSnapshotForCompare = (snap) => {
  if (!snap || typeof snap !== 'object') return {};
  const entries = Array.isArray(snap) ? snap : Object.entries(snap);
  const out = {};
  if (Array.isArray(snap)) {
    for (const v of entries) {
      const key = getSnapshotEntryKey(v) || v.subjectId?.toString() || v.itemTypeId?.toString() || v.roleTag;
      if (!key) continue;
      out[key] = {
        facultyId: v.facultyId ? String(v.facultyId) : null,
        facultyName: v.facultyName ?? null,
        subjectId: v.subjectId ? String(v.subjectId) : null,
        subjectName: v.subjectName ?? null,
        subjectCode: v.subjectCode ?? null,
        roleTag: v.roleTag ?? null,
        approvalType: v.approvalType ?? null,
        itemTypeId: v.itemTypeId ? String(v.itemTypeId) : null,
        itemTypeName: v.itemTypeName ?? null,
        itemCode: v.itemCode ?? null,
        isOptional: Boolean(v.isOptional),
      };
    }
  } else {
    for (const [k, v] of entries) {
      if (!v) continue;
      out[k] = {
        facultyId: v.facultyId ? String(v.facultyId) : null,
        facultyName: v.facultyName ?? null,
        subjectId: v.subjectId ? String(v.subjectId) : null,
        subjectName: v.subjectName ?? null,
        subjectCode: v.subjectCode ?? null,
        roleTag: v.roleTag ?? null,
        approvalType: v.approvalType ?? null,
        itemTypeId: v.itemTypeId ? String(v.itemTypeId) : null,
        itemTypeName: v.itemTypeName ?? null,
        itemCode: v.itemCode ?? null,
        isOptional: Boolean(v.isOptional),
      };
    }
  }
  return out;
};

const snapshotsDiffer = (existingSnap, desiredSnap) => {
  const a = normalizeSnapshotForCompare(existingSnap);
  const b = normalizeSnapshotForCompare(desiredSnap);
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return true;
  for (let i = 0; i < keysA.length; i++) {
    if (keysA[i] !== keysB[i]) return true;
    const va = a[keysA[i]];
    const vb = b[keysB[i]];
    if (
      va.facultyId !== vb.facultyId ||
      va.facultyName !== vb.facultyName ||
      va.subjectId !== vb.subjectId ||
      va.subjectName !== vb.subjectName ||
      va.subjectCode !== vb.subjectCode ||
      va.roleTag !== vb.roleTag ||
      va.approvalType !== vb.approvalType ||
      va.itemTypeId !== vb.itemTypeId ||
      va.itemTypeName !== vb.itemTypeName ||
      va.itemCode !== vb.itemCode ||
      va.isOptional !== vb.isOptional
    ) {
      return true;
    }
  }
  return false;
};

/**
 * Authoritative idempotent state-convergence reconciler for a single active NodueBatch.
 * Converges NodueBatch metadata, NodueRequest membership/snapshots, and NodueApproval
 * checkpoints to match the live master data (Class, Student, Subject, Faculty, CoCurricularType).
 * Never mutates closed historical batches.
 */
export const reconcileBatch = async (batchId, options = {}) => {
  const { studentFilterIds = null, reason = 'RECONCILE' } = options;
  const stats = {
    batchId: batchId?.toString(),
    skipped: false,
    requestsCreated: 0,
    requestsUpdated: 0,
    requestsRemoved: 0,
    approvalsInserted: 0,
    approvalsUpdated: 0,
    approvalsRemoved: 0,
  };

  let succeeded = false;
  let deptIdStr = null;
  let classIdStr = null;
  const touchedStudentIds = new Set();
  const touchedFacultyIds = new Set();

  await runWithWriteConflictRetry(async () => {
    const session = await mongoose.startSession();
    try {
      await startSafeTransaction(session);
      const opt = getSessionOptions(session);

      const batch = await NodueBatch.findById(batchId).session(session).lean();
      if (!batch || batch.status !== 'active') {
        await commitSafeTransaction(session);
        stats.skipped = true;
        return;
      }

      const cls = await Class.findById(batch.classId)
        .populate('departmentId', 'name')
        .session(session)
        .lean();
      if (!cls || cls.isActive === false) {
        await commitSafeTransaction(session);
        stats.skipped = true;
        return;
      }

      classIdStr = cls._id.toString();
      deptIdStr = (cls.departmentId?._id || cls.departmentId || batch.departmentId)?.toString() || null;

      const students = await Student.find({ classId: batch.classId, isActive: true })
        .session(session)
        .lean();

      const referencedFacultyIds = new Set();
      if (cls.classTeacherId) referencedFacultyIds.add(cls.classTeacherId.toString());
      for (const sa of cls.subjectAssignments || []) {
        if (sa?.facultyId) referencedFacultyIds.add(sa.facultyId.toString());
      }
      for (const s of students) {
        if (s.mentorId) referencedFacultyIds.add(s.mentorId.toString());
        for (const e of s.electiveSubjects || []) {
          if (e?.facultyId) referencedFacultyIds.add(e.facultyId.toString());
        }
      }

      const coCurricularItems = await CoCurricularType.find({
        departmentId: deptIdStr,
        isActive: true,
      })
        .populate('coordinatorId', 'name')
        .session(session)
        .lean();

      for (const cc of coCurricularItems) {
        const cid = cc.coordinatorId?._id || cc.coordinatorId;
        if (cid) referencedFacultyIds.add(cid.toString());
      }

      const faculties = referencedFacultyIds.size
        ? await Faculty.find({ _id: { $in: Array.from(referencedFacultyIds) } })
            .select('name')
            .session(session)
            .lean()
        : [];
      const facultyNameMap = new Map(faculties.map((f) => [f._id.toString(), f.name]));
      const ctInfo = cls.classTeacherId
        ? { _id: cls.classTeacherId, name: facultyNameMap.get(cls.classTeacherId.toString()) ?? null }
        : null;

      const existingRequests = await NodueRequest.find({ batchId: batch._id }).session(session).lean();
      const existingApprovals = await NodueApproval.find({ batchId: batch._id }).session(session).lean();

      const activeStudentMap = new Map(students.map((s) => [s._id.toString(), s]));
      const requestByStudentId = new Map(existingRequests.map((r) => [r.studentId.toString(), r]));
      const approvalsByRequestId = new Map();
      for (const app of existingApprovals) {
        const rid = app.requestId.toString();
        if (!approvalsByRequestId.has(rid)) approvalsByRequestId.set(rid, []);
        approvalsByRequestId.get(rid).push(app);
      }

      const requestBulkOps = [];
      const approvalBulkOps = [];
      const approvalIdsToDelete = [];
      const affectedRequestIds = new Set();

      // 1. Remove active requests/approvals for deactivated or transferred-out students
      //    (only on full-batch reconciliation, not narrow student-subset runs)
      if (!studentFilterIds) {
        const staleReqIds = [];
        for (const req of existingRequests) {
          if (!activeStudentMap.has(req.studentId.toString())) {
            staleReqIds.push(req._id);
            touchedStudentIds.add(req.studentId.toString());
            stats.requestsRemoved++;
          }
        }
        if (staleReqIds.length > 0) {
          await NodueApproval.deleteMany({ requestId: { $in: staleReqIds } }, opt);
          await NodueRequest.deleteMany({ _id: { $in: staleReqIds } }, opt);
        }
      }

      const filterSet = studentFilterIds
        ? new Set(studentFilterIds.map((id) => id.toString()))
        : null;

      // 2. Converge each active student's request & approval records
      for (const student of students) {
        const studentIdStr = student._id.toString();
        if (filterSet && !filterSet.has(studentIdStr)) continue;

        const desiredSnapshot = generateStudentSnapshotData(student, cls, {
          ctInfo,
          mentorMap: facultyNameMap,
          coCurricularItems,
        });

        // Refresh facultyName inside desiredSnapshot from live Faculty records
        for (const entry of Object.values(desiredSnapshot)) {
          if (entry?.facultyId) {
            const liveName = facultyNameMap.get(entry.facultyId.toString());
            if (liveName) entry.facultyName = liveName;
          }
        }

        const desiredStudentSnapshot = {
          rollNo: student.rollNo,
          name: student.name,
          departmentName: cls.departmentId?.name ?? null,
        };

        const existingReq = requestByStudentId.get(studentIdStr);

        if (!existingReq) {
          const requestId = new mongoose.Types.ObjectId();
          requestBulkOps.push({
            insertOne: {
              document: {
                _id: requestId,
                batchId: batch._id,
                studentId: student._id,
                studentSnapshot: desiredStudentSnapshot,
                facultySnapshot: desiredSnapshot,
                status: 'pending',
              },
            },
          });
          stats.requestsCreated++;
          touchedStudentIds.add(studentIdStr);
          affectedRequestIds.add(requestId);

          for (const f of Object.values(desiredSnapshot)) {
            if (!f.facultyId) continue;
            touchedFacultyIds.add(f.facultyId.toString());
            approvalBulkOps.push({
              insertOne: {
                document: {
                  requestId,
                  batchId: batch._id,
                  studentId: student._id,
                  studentRollNo: student.rollNo,
                  studentName: student.name,
                  facultyId: f.facultyId,
                  facultyName: f.facultyName ?? null,
                  subjectId: f.subjectId ?? null,
                  subjectName: f.subjectName ?? null,
                  itemTypeId: f.itemTypeId ?? null,
                  itemTypeName: f.itemTypeName ?? null,
                  itemCode: f.itemCode ?? null,
                  isOptional: Boolean(f.isOptional),
                  approvalType: f.approvalType,
                  roleTag: f.roleTag,
                  action: f.approvalType === 'coCurricular' ? 'not_submitted' : 'pending',
                },
              },
            });
            stats.approvalsInserted++;
          }
          continue;
        }

        // Existing request: check snapshots
        const studentSnapChanged =
          (existingReq.studentSnapshot?.rollNo ?? null) !== (desiredStudentSnapshot.rollNo ?? null) ||
          (existingReq.studentSnapshot?.name ?? null) !== (desiredStudentSnapshot.name ?? null) ||
          (existingReq.studentSnapshot?.departmentName ?? null) !== (desiredStudentSnapshot.departmentName ?? null);

        const facultySnapChanged = snapshotsDiffer(existingReq.facultySnapshot, desiredSnapshot);

        if (studentSnapChanged || facultySnapChanged) {
          requestBulkOps.push({
            updateOne: {
              filter: { _id: existingReq._id },
              update: {
                $set: {
                  studentSnapshot: desiredStudentSnapshot,
                  facultySnapshot: desiredSnapshot,
                },
              },
            },
          });
          stats.requestsUpdated++;
          touchedStudentIds.add(studentIdStr);
          affectedRequestIds.add(existingReq._id);
        }

        // Reconcile NodueApprovals for this request
        const reqApprovals = approvalsByRequestId.get(existingReq._id.toString()) || [];
        const existingByCp = new Map();
        for (const app of reqApprovals) {
          const cpKey = getApprovalCheckpointKey(app);
          if (existingByCp.has(cpKey)) {
            // Deduplicate if duplicate checkpoint exists
            approvalIdsToDelete.push(app._id);
            stats.approvalsRemoved++;
          } else {
            existingByCp.set(cpKey, app);
          }
        }

        const desiredByCp = new Map();
        for (const f of Object.values(desiredSnapshot)) {
          if (!f?.facultyId) continue;
          const cpKey = getSnapshotEntryKey(f);
          if (cpKey) desiredByCp.set(cpKey, f);
        }

        for (const [cpKey, desired] of desiredByCp.entries()) {
          const existingApp = existingByCp.get(cpKey);
          const desiredFacultyIdStr = desired.facultyId.toString();

          if (!existingApp) {
            touchedFacultyIds.add(desiredFacultyIdStr);
            touchedStudentIds.add(studentIdStr);
            affectedRequestIds.add(existingReq._id);
            approvalBulkOps.push({
              insertOne: {
                document: {
                  requestId: existingReq._id,
                  batchId: batch._id,
                  studentId: student._id,
                  studentRollNo: student.rollNo,
                  studentName: student.name,
                  facultyId: desired.facultyId,
                  facultyName: desired.facultyName ?? null,
                  subjectId: desired.subjectId ?? null,
                  subjectName: desired.subjectName ?? null,
                  itemTypeId: desired.itemTypeId ?? null,
                  itemTypeName: desired.itemTypeName ?? null,
                  itemCode: desired.itemCode ?? null,
                  isOptional: Boolean(desired.isOptional),
                  approvalType: desired.approvalType,
                  roleTag: desired.roleTag,
                  action: desired.approvalType === 'coCurricular' ? 'not_submitted' : 'pending',
                },
              },
            });
            stats.approvalsInserted++;
            continue;
          }

          const existingFacultyStr = existingApp.facultyId ? existingApp.facultyId.toString() : '';
          const facultyChanged = existingFacultyStr !== desiredFacultyIdStr;
          const metadataChanged =
            (existingApp.subjectName ?? null) !== (desired.subjectName ?? null) ||
            (existingApp.studentName ?? null) !== (student.name ?? null) ||
            (existingApp.studentRollNo ?? null) !== (student.rollNo ?? null) ||
            (existingApp.itemTypeName ?? null) !== (desired.itemTypeName ?? null) ||
            (existingApp.itemCode ?? null) !== (desired.itemCode ?? null) ||
            Boolean(existingApp.isOptional) !== Boolean(desired.isOptional) ||
            (existingApp.roleTag ?? null) !== (desired.roleTag ?? null);

          if (facultyChanged) {
            if (existingFacultyStr) touchedFacultyIds.add(existingFacultyStr);
            touchedFacultyIds.add(desiredFacultyIdStr);
            touchedStudentIds.add(studentIdStr);
            affectedRequestIds.add(existingReq._id);

            const updateFields = {
              facultyId: desired.facultyId,
              subjectName: desired.subjectName ?? null,
              studentName: student.name,
              studentRollNo: student.rollNo,
              itemTypeName: desired.itemTypeName ?? null,
              itemCode: desired.itemCode ?? null,
              isOptional: Boolean(desired.isOptional),
              roleTag: desired.roleTag,
            };

            if (desired.approvalType !== 'coCurricular') {
              updateFields.action = 'pending';
              updateFields.actionedAt = null;
              updateFields.dueType = null;
              updateFields.remarks = null;
            }

            approvalBulkOps.push({
              updateOne: {
                filter: { _id: existingApp._id },
                update: { $set: updateFields },
              },
            });
            stats.approvalsUpdated++;
          } else if (metadataChanged) {
            touchedStudentIds.add(studentIdStr);
            touchedFacultyIds.add(desiredFacultyIdStr);
            approvalBulkOps.push({
              updateOne: {
                filter: { _id: existingApp._id },
                update: {
                  $set: {
                    subjectName: desired.subjectName ?? null,
                    studentName: student.name,
                    studentRollNo: student.rollNo,
                    itemTypeName: desired.itemTypeName ?? null,
                    itemCode: desired.itemCode ?? null,
                    isOptional: Boolean(desired.isOptional),
                    roleTag: desired.roleTag,
                  },
                },
              },
            });
            stats.approvalsUpdated++;
          }
        }

        // Remove orphaned approvals not in desiredSnapshot
        for (const [cpKey, existingApp] of existingByCp.entries()) {
          if (!desiredByCp.has(cpKey)) {
            approvalIdsToDelete.push(existingApp._id);
            affectedRequestIds.add(existingReq._id);
            touchedStudentIds.add(studentIdStr);
            if (existingApp.facultyId) touchedFacultyIds.add(existingApp.facultyId.toString());
            stats.approvalsRemoved++;
          }
        }
      }

      if (approvalIdsToDelete.length > 0) {
        await NodueApproval.deleteMany({ _id: { $in: approvalIdsToDelete } }, opt);
      }
      if (requestBulkOps.length > 0) {
        await NodueRequest.bulkWrite(requestBulkOps, { ordered: false, ...opt });
      }
      if (approvalBulkOps.length > 0) {
        await NodueApproval.bulkWrite(approvalBulkOps, { ordered: false, ...opt });
      }

      if (affectedRequestIds.size > 0) {
        await bulkRecalcRequestStatus(Array.from(affectedRequestIds), session);
        // Edge case: if any request now has 0 approvals left, bulkRecalcRequestStatus skips it
        const remainingCounts = await NodueApproval.aggregate([
          { $match: { requestId: { $in: Array.from(affectedRequestIds) } } },
          { $group: { _id: '$requestId', count: { $sum: 1 } } },
        ]).session(session);
        const withApprovals = new Set(remainingCounts.map((c) => c._id.toString()));
        const emptyReqIds = Array.from(affectedRequestIds).filter(
          (rid) => !withApprovals.has(rid.toString())
        );
        if (emptyReqIds.length > 0) {
          await NodueRequest.updateMany(
            { _id: { $in: emptyReqIds }, status: { $ne: 'hod_override' } },
            { $set: { status: 'pending', updatedAt: new Date() } },
            opt
          );
        }
      }

      // 3. Reconcile NodueBatch header metadata & totalStudents
      const actualTotal = await NodueRequest.countDocuments({ batchId: batch._id }).session(session);
      const batchUpdate = {};
      if (batch.totalStudents !== actualTotal) batchUpdate.totalStudents = actualTotal;
      if (batch.className !== cls.name) batchUpdate.className = cls.name;
      if (batch.semester !== cls.semester) batchUpdate.semester = cls.semester;
      if (batch.academicYear !== cls.academicYear) batchUpdate.academicYear = cls.academicYear;

      if (Object.keys(batchUpdate).length > 0) {
        await NodueBatch.findByIdAndUpdate(batch._id, { $set: batchUpdate }, opt);
      }

      await commitSafeTransaction(session);
      succeeded = true;

      const totalChanges =
        stats.requestsCreated +
        stats.requestsUpdated +
        stats.requestsRemoved +
        stats.approvalsInserted +
        stats.approvalsUpdated +
        stats.approvalsRemoved;

      if (totalChanges > 0 || Object.keys(batchUpdate).length > 0) {
        logger.audit('RECONCILE_ACTIVE_BATCH', {
          reason,
          ...stats,
          batchMetadataUpdated: Object.keys(batchUpdate).length > 0,
        });
      }
    } catch (err) {
      await abortSafeTransaction(session);
      throw err;
    } finally {
      session.endSession();
    }
  });

  if (succeeded && !stats.skipped) {
    if (classIdStr) invalidateEntityCache('class', classIdStr, deptIdStr);
    invalidateEntityCache('batch', batchId.toString(), deptIdStr);
    for (const sid of touchedStudentIds) {
      invalidateEntityCache('student', sid);
    }
    for (const fid of touchedFacultyIds) {
      invalidateEntityCache('faculty', fid, deptIdStr);
    }
    if (touchedStudentIds.size > 0) {
      pushEvent(Array.from(touchedStudentIds), 'APPROVAL_UPDATED', {
        batchId: batchId.toString(),
        reason,
      });
    }
    if (touchedFacultyIds.size > 0) {
      pushEvent(Array.from(touchedFacultyIds), 'PENDING_LIST_UPDATE', {
        batchId: batchId.toString(),
        reason,
      });
    }
  }

  return stats;
};

export const reconcileClassActiveBatch = async (classId, options = {}) => {
  if (!classId) return { skipped: true };
  const activeBatch = await NodueBatch.findOne({ classId, status: 'active' }).select('_id').lean();
  if (!activeBatch) return { skipped: true };
  return reconcileBatch(activeBatch._id, options);
};

export const reconcileDepartmentActiveBatches = async (departmentId, options = {}) => {
  if (!departmentId) return { batchesChecked: 0, batchesUpdated: 0, results: [] };
  const batches = await NodueBatch.find({ departmentId, status: 'active' }).select('_id').lean();
  return reconcileBatchList(batches.map((b) => b._id), options);
};

export const reconcileStudentActiveBatches = async (studentId, options = {}) => {
  if (!studentId) return { batchesChecked: 0, batchesUpdated: 0, results: [] };
  const student = await Student.findById(studentId).select('_id classId').lean();
  const reqs = await NodueRequest.find({ studentId }).select('batchId').lean();
  const candidateBatchIds = new Set(reqs.map((r) => r.batchId.toString()));
  if (student?.classId) {
    const classBatch = await NodueBatch.findOne({ classId: student.classId, status: 'active' })
      .select('_id')
      .lean();
    if (classBatch) candidateBatchIds.add(classBatch._id.toString());
  }
  const activeBatches = candidateBatchIds.size
    ? await NodueBatch.find({ _id: { $in: Array.from(candidateBatchIds) }, status: 'active' })
        .select('_id')
        .lean()
    : [];
  return reconcileBatchList(activeBatches.map((b) => b._id), {
    ...options,
    studentFilterIds: [studentId],
  });
};

const reconcileBatchList = async (batchIds, options = {}) => {
  const results = [];
  let batchesUpdated = 0;
  let requestsCreated = 0;
  let requestsUpdated = 0;
  let requestsRemoved = 0;
  let approvalsInserted = 0;
  let approvalsUpdated = 0;
  let approvalsRemoved = 0;

  for (const bid of batchIds) {
    const res = await reconcileBatch(bid, options);
    results.push(res);
    const changes =
      res.requestsCreated +
      res.requestsUpdated +
      res.requestsRemoved +
      res.approvalsInserted +
      res.approvalsUpdated +
      res.approvalsRemoved;
    if (changes > 0) batchesUpdated++;
    requestsCreated += res.requestsCreated;
    requestsUpdated += res.requestsUpdated;
    requestsRemoved += res.requestsRemoved;
    approvalsInserted += res.approvalsInserted;
    approvalsUpdated += res.approvalsUpdated;
    approvalsRemoved += res.approvalsRemoved;
  }

  return {
    batchesChecked: batchIds.length,
    batchesUpdated,
    requestsCreated,
    requestsUpdated,
    requestsRemoved,
    approvalsInserted,
    approvalsUpdated,
    approvalsRemoved,
    results,
  };
};

export const reconcileAllActiveBatches = async ({ departmentId = null, reason = 'RECONCILE_ALL' } = {}) => {
  const query = { status: 'active' };
  if (departmentId) query.departmentId = departmentId;
  const activeBatches = await NodueBatch.find(query).select('_id').lean();
  const summary = await reconcileBatchList(
    activeBatches.map((b) => b._id),
    { reason }
  );
  logger.audit('SYNC_ALL_ACTIVE_BATCHES_COMPLETE', {
    timestamp: new Date(),
    departmentId: departmentId ? departmentId.toString() : 'all',
    batchesChecked: summary.batchesChecked,
    batchesUpdated: summary.batchesUpdated,
  });
  return summary;
};

export const bulkSyncElectiveAssignments = async (studentIds = [], reason = 'ELECTIVE_IMPORT') => {
  if (!Array.isArray(studentIds) || studentIds.length === 0) return { batchesChecked: 0, batchesUpdated: 0 };
  const students = await Student.find({ _id: { $in: studentIds }, isActive: true })
    .select('_id classId')
    .lean();
  const classIds = [...new Set(students.map((s) => s.classId?.toString()).filter(Boolean))];
  if (!classIds.length) return { batchesChecked: 0, batchesUpdated: 0 };
  const activeBatches = await NodueBatch.find({ classId: { $in: classIds }, status: 'active' })
    .select('_id')
    .lean();
  return reconcileBatchList(
    activeBatches.map((b) => b._id),
    { studentFilterIds: studentIds, reason }
  );
};

export const syncFacultyRename = async (facultyId, newName) => {
  if (!facultyId || !newName) return { batchesChecked: 0, batchesUpdated: 0 };
  const activeApprovals = await NodueApproval.find({ facultyId })
    .select('batchId')
    .lean();
  const batchIds = [...new Set(activeApprovals.map((a) => a.batchId?.toString()).filter(Boolean))];
  if (!batchIds.length) return { batchesChecked: 0, batchesUpdated: 0 };
  const activeBatches = await NodueBatch.find({ _id: { $in: batchIds }, status: 'active' })
    .select('_id')
    .lean();
  return reconcileBatchList(
    activeBatches.map((b) => b._id),
    { reason: 'FACULTY_RENAME' }
  );
};

export const syncSubjectMetadataUpdate = async (subjectId, { name, code, isElective, isActive } = {}) => {
  if (!subjectId) return { batchesChecked: 0, batchesUpdated: 0 };

  if (isActive === false) {
    // Deactivating a subject removes it from active class & student assignments so active batches don't get stuck
    await Promise.all([
      Class.updateMany(
        { 'subjectAssignments.subjectId': subjectId },
        { $pull: { subjectAssignments: { subjectId } } }
      ),
      Student.updateMany(
        { 'electiveSubjects.subjectId': subjectId },
        { $pull: { electiveSubjects: { subjectId } } }
      ),
    ]);
  } else {
    const classSet = {};
    const studentSet = {};
    if (name !== undefined) {
      classSet['subjectAssignments.$[elem].subjectName'] = name;
      studentSet['electiveSubjects.$[elem].subjectName'] = name;
    }
    if (code !== undefined) {
      classSet['subjectAssignments.$[elem].subjectCode'] = code;
      studentSet['electiveSubjects.$[elem].subjectCode'] = code;
    }
    if (isElective !== undefined) {
      classSet['subjectAssignments.$[elem].isElective'] = Boolean(isElective);
    }

    const updates = [];
    if (Object.keys(classSet).length > 0) {
      updates.push(
        Class.updateMany(
          { 'subjectAssignments.subjectId': subjectId },
          { $set: classSet },
          { arrayFilters: [{ 'elem.subjectId': subjectId }] }
        )
      );
    }
    if (Object.keys(studentSet).length > 0) {
      updates.push(
        Student.updateMany(
          { 'electiveSubjects.subjectId': subjectId },
          { $set: studentSet },
          { arrayFilters: [{ 'elem.subjectId': subjectId }] }
        )
      );
    }
    if (updates.length > 0) await Promise.all(updates);
  }

  const [classesWithSub, activeApprovals] = await Promise.all([
    Class.find({ 'subjectAssignments.subjectId': subjectId, isMaster: { $ne: true } })
      .select('_id departmentId')
      .lean(),
    NodueApproval.find({ subjectId }).select('batchId').lean(),
  ]);

  for (const c of classesWithSub) {
    invalidateEntityCache('class', c._id.toString(), c.departmentId?.toString() || null);
  }

  const candidateBatchIds = new Set(activeApprovals.map((a) => a.batchId?.toString()).filter(Boolean));
  if (classesWithSub.length > 0) {
    const classBatches = await NodueBatch.find({
      classId: { $in: classesWithSub.map((c) => c._id) },
      status: 'active',
    })
      .select('_id')
      .lean();
    classBatches.forEach((b) => candidateBatchIds.add(b._id.toString()));
  }

  if (candidateBatchIds.size === 0) return { batchesChecked: 0, batchesUpdated: 0 };

  const activeBatches = await NodueBatch.find({
    _id: { $in: Array.from(candidateBatchIds) },
    status: 'active',
  })
    .select('_id')
    .lean();

  return reconcileBatchList(
    activeBatches.map((b) => b._id),
    { reason: isActive === false ? 'SUBJECT_DEACTIVATED' : 'SUBJECT_UPDATED' }
  );
};

/**
 * Updates all approval records and snapshots when a class teacher is changed or cleared for a class.
 */
export const bulkSyncClassTeacherUpdate = async (classId, classTeacherId, classTeacherName) => {
  void classTeacherId;
  void classTeacherName;
  try {
    return await reconcileClassActiveBatch(classId, { reason: 'CLASS_TEACHER_UPDATED' });
  } catch (err) {
    logger.error('bulk_sync_class_teacher_update_failed', { classId, error: err.message });
    return { skipped: true };
  }
};

/**
 * Comprehensive repair and sync for all active batches.
 * Ensures every student in an active class has a NodueRequest and converged NodueApproval records.
 */
export const syncAllActiveBatches = async () => {
  try {
    return await reconcileAllActiveBatches({ reason: 'CLI_SYNC_ALL' });
  } catch (err) {
    logger.error('sync_all_active_batches_failed', { error: err.message, stack: err.stack });
    return { batchesChecked: 0, batchesUpdated: 0 };
  }
};

/**
 * Enrolls any active students in the given list (or class) who are missing
 * a NodueRequest for their class's currently active NodueBatch.
 * Safe & idempotent — leaves existing requests/approvals untouched.
 */
export const syncMissingStudentBatchEnrollments = async (studentIds = []) => {
  if (!Array.isArray(studentIds) || studentIds.length === 0) return;

  let succeeded = false;
  const touchedClasses = new Map();
  const touchedBatches = new Map();
  const touchedStudentIds = [];

  try {
    await runWithWriteConflictRetry(async () => {
      const session = await mongoose.startSession();
      try {
        await startSafeTransaction(session);
        const opt = getSessionOptions(session);

        const students = await Student.find({
          _id: { $in: studentIds },
          isActive: true,
        })
          .session(session)
          .select('_id rollNo name classId departmentId mentorId electiveSubjects yearOfStudy semester currentSemester semesterOverride')
          .lean();

        if (!students.length) {
          await commitSafeTransaction(session);
          return;
        }

        const classIds = [...new Set(students.map((s) => s.classId?.toString()).filter(Boolean))];
        if (!classIds.length) {
          await commitSafeTransaction(session);
          return;
        }

        const activeBatches = await NodueBatch.find({
          classId: { $in: classIds },
          status: 'active',
        })
          .session(session)
          .lean();

        if (!activeBatches.length) {
          await commitSafeTransaction(session);
          return;
        }

        const batchByClassId = new Map(activeBatches.map((b) => [b.classId.toString(), b]));
        const batchIds = activeBatches.map((b) => b._id);

        const [classes, existingRequests] = await Promise.all([
          Class.find({ _id: { $in: activeBatches.map((b) => b.classId) } })
            .populate('departmentId', 'name')
            .session(session)
            .lean(),
          NodueRequest.find({
            batchId: { $in: batchIds },
            studentId: { $in: students.map((s) => s._id) },
          })
            .session(session)
            .select('batchId studentId')
            .lean(),
        ]);

        const classMap = new Map(classes.map((c) => [c._id.toString(), c]));
        const existingPairSet = new Set(
          existingRequests.map((r) => `${r.batchId.toString()}::${r.studentId.toString()}`)
        );

        const missingStudents = students.filter((s) => {
          const batch = batchByClassId.get(s.classId?.toString());
          return batch && !existingPairSet.has(`${batch._id.toString()}::${s._id.toString()}`);
        });

        if (!missingStudents.length) {
          await commitSafeTransaction(session);
          return;
        }

        const deptIds = [...new Set(classes.map((c) => (c.departmentId?._id || c.departmentId)?.toString()).filter(Boolean))];
        const mentorIds = [...new Set(missingStudents.map((s) => s.mentorId?.toString()).filter(Boolean))];
        const ctIds = [...new Set(classes.map((c) => c.classTeacherId?.toString()).filter(Boolean))];

        const [faculties, ccItems] = await Promise.all([
          Faculty.find({ _id: { $in: [...mentorIds, ...ctIds] } })
            .session(session)
            .select('name')
            .lean(),
          CoCurricularType.find({ departmentId: { $in: deptIds }, isActive: true })
            .populate('coordinatorId', 'name')
            .session(session)
            .lean(),
        ]);

        const facultyNameMap = new Map(faculties.map((f) => [f._id.toString(), f.name]));
        const ccByDept = new Map();
        for (const item of ccItems) {
          const dKey = item.departmentId?.toString();
          if (!dKey) continue;
          if (!ccByDept.has(dKey)) ccByDept.set(dKey, []);
          ccByDept.get(dKey).push(item);
        }

        const requestOps = [];
        const approvalOps = [];
        const studentYearFixes = [];

        for (const student of missingStudents) {
          const cls = classMap.get(student.classId.toString());
          const batch = batchByClassId.get(student.classId.toString());
          if (!cls || !batch) continue;

          const deptIdStr = (cls.departmentId?._id || cls.departmentId)?.toString();
          const ctInfo = cls.classTeacherId
            ? { _id: cls.classTeacherId, name: facultyNameMap.get(cls.classTeacherId.toString()) || null }
            : null;
          const snapshot = generateStudentSnapshotData(student, cls, {
            ctInfo,
            mentorMap: facultyNameMap,
            coCurricularItems: ccByDept.get(deptIdStr) || [],
          });

          const resolvedYear = resolveStudentAcademicYear(null, cls);
          if (!student.yearOfStudy || student.semester !== cls.semester) {
            studentYearFixes.push({
              updateOne: {
                filter: { _id: student._id },
                update: {
                  $set: {
                    yearOfStudy: resolvedYear,
                    semester: cls.semester,
                    currentSemester: cls.semester,
                  },
                },
              },
            });
          }

          const requestId = new mongoose.Types.ObjectId();
          requestOps.push({
            insertOne: {
              document: {
                _id: requestId,
                batchId: batch._id,
                studentId: student._id,
                studentSnapshot: {
                  rollNo: student.rollNo,
                  name: student.name,
                  departmentName: cls.departmentId?.name ?? null,
                },
                facultySnapshot: snapshot,
                status: 'pending',
              },
            },
          });

          for (const f of Object.values(snapshot)) {
            if (!f.facultyId) continue;
            approvalOps.push({
              insertOne: {
                document: {
                  requestId,
                  batchId: batch._id,
                  studentId: student._id,
                  studentRollNo: student.rollNo,
                  studentName: student.name,
                  facultyId: f.facultyId,
                  subjectId: f.subjectId ?? null,
                  subjectName: f.subjectName ?? null,
                  itemTypeId: f.itemTypeId ?? null,
                  itemTypeName: f.itemTypeName ?? null,
                  itemCode: f.itemCode ?? null,
                  isOptional: f.isOptional ?? false,
                  approvalType: f.approvalType,
                  roleTag: f.roleTag,
                  action: f.approvalType === 'coCurricular' ? 'not_submitted' : 'pending',
                },
              },
            });
          }

          touchedStudentIds.push(student._id.toString());
          touchedClasses.set(cls._id.toString(), deptIdStr);
          touchedBatches.set(batch._id.toString(), deptIdStr);
        }

        if (studentYearFixes.length > 0) {
          await Student.bulkWrite(studentYearFixes, { ordered: false, ...opt });
        }
        if (requestOps.length > 0) {
          await NodueRequest.bulkWrite(requestOps, { ordered: false, ...opt });
        }
        if (approvalOps.length > 0) {
          await NodueApproval.bulkWrite(approvalOps, { ordered: false, ...opt });
        }

        for (const bid of touchedBatches.keys()) {
          const total = await NodueRequest.countDocuments({ batchId: bid }).session(session);
          await NodueBatch.findByIdAndUpdate(bid, { totalStudents: total }, opt);
        }

        await commitSafeTransaction(session);
        succeeded = true;

        logger.audit('SYNC_MISSING_STUDENT_ENROLLMENTS', {
          enrolledCount: requestOps.length,
          batchesUpdated: [...touchedBatches.keys()],
        });
      } catch (err) {
        await abortSafeTransaction(session);
        throw err;
      } finally {
        session.endSession();
      }
    });
  } catch (err) {
    logger.error('sync_missing_student_enrollments_failed', { error: err.message });
  }

  if (succeeded) {
    for (const sid of touchedStudentIds) {
      invalidateEntityCache('student', sid);
    }
    for (const [cid, did] of touchedClasses.entries()) {
      invalidateEntityCache('class', cid, did);
    }
    for (const [bid, did] of touchedBatches.entries()) {
      invalidateEntityCache('batch', bid, did);
    }
  }
};
