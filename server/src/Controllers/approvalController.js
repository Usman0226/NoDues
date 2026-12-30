import mongoose from 'mongoose';
import NodueApproval from '../models/NodueApproval.js';
import NodueRequest from '../models/NodueRequest.js';
import NodueBatch from '../models/NodueBatch.js';
import Student from '../models/Student.js';
import CoCurricularType from '../models/CoCurricularType.js';
import ErrorResponse from '../utils/errorResponse.js';
import logger from '../utils/logger.js';
import { pushEvent } from './sseController.js';
import { startSafeTransaction, commitSafeTransaction, abortSafeTransaction } from '../utils/safeTransaction.js';
import { invalidateEntityCache } from '../utils/cacheHooks.js';
import { invalidateKeys } from '../utils/withCache.js';
import { invalidateStudentStatusCache } from './studentPortalController.js';
import { createNotification } from './notification.controller.js';
import { escapeRegExp } from '../utils/validation.js';

// ── GET /api/approvals/pending ────────────────────────────────────────────────
export const getPendingApprovals = async (req, res, next) => {
  try {
    const userId = new mongoose.Types.ObjectId(req.user.userId);
    const { 
      page = 1, 
      limit = 20, 
      search = '', 
      batchId, 
      action = 'pending',
      approvalType,
      itemTypeId,
      facultyId,
      batchStatus = 'active'
    } = req.query;
    
    let targetBatchIds = [];
    let isSpecificBatch = false;
    let requestedBatch = null;
    let matchingBatches = [];

    if (batchId) {
      // Find the specific batch directly by ID or classId, regardless of status (active or closed)
      if (mongoose.Types.ObjectId.isValid(batchId)) {
        requestedBatch = await NodueBatch.findById(batchId)
          .select('_id departmentId className classId status semester academicYear')
          .lean();
      }
      if (!requestedBatch) {
        requestedBatch = await NodueBatch.findOne({ classId: batchId })
          .sort({ createdAt: -1 })
          .select('_id departmentId className classId status semester academicYear')
          .lean();
      }
      if (requestedBatch) {
        targetBatchIds = [requestedBatch._id];
        isSpecificBatch = true;
      }
    }

    if (!isSpecificBatch) {
      const batchQuery = {};
      if (batchStatus === 'closed') {
        batchQuery.status = 'closed';
      } else if (batchStatus === 'all') {
        // all statuses
      } else {
        batchQuery.status = 'active';
      }

      matchingBatches = await NodueBatch.find(
        batchQuery,
        '_id departmentId className classId status semester academicYear'
      ).lean();

      if (!matchingBatches.length) {
        return res.status(200).json({ 
          success: true, 
          data: [],
          pagination: { page: Number(page), limit: Number(limit), total: 0, pages: 0 },
          meta: { hasActiveBatches: false }
        });
      }
      targetBatchIds = matchingBatches.map(b => b._id);
    }

    let myDeptBatchIds = [];
    if ((req.user.role === 'hod' || req.user.role === 'ao') && req.user.departmentId) {
      if (!isSpecificBatch && matchingBatches && matchingBatches.length > 0) {
        myDeptBatchIds = matchingBatches
          .filter(b => b.departmentId?.toString() === req.user.departmentId.toString())
          .map(b => b._id);
      } else {
        const deptBatches = await NodueBatch.find({ 
          departmentId: req.user.departmentId,
          _id: { $in: targetBatchIds }
        }, '_id').lean();
        myDeptBatchIds = deptBatches.map(b => b._id);
      }
    }

    const andConditions = [];

    if (action !== 'all') {
      const statusFilter = (action === 'pending' || !action) 
        ? { $in: ['pending', 'not_submitted'] } 
        : action;
      andConditions.push({ action: statusFilter });
    }

    // Ensure all batchIds are ObjectIds
    const targetBatchObjectIds = targetBatchIds.map(id => 
        id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(id)
    );
    andConditions.push({ batchId: { $in: targetBatchObjectIds } });

    // ── Faculty vs HOD-Department vs Admin Filter ───────────────────────────
    // Priority 1: Explicit facultyId filter (for HoDs acting as Faculty or Admin views)
    if (facultyId) {
        if (!mongoose.Types.ObjectId.isValid(facultyId)) {
            return next(new ErrorResponse('Invalid facultyId parameter', 400, 'VAL_001'));
        }
        const targetId = new mongoose.Types.ObjectId(facultyId);
        // Permission check: only HOD/Admin/AO can view others
        const isAuthorized = req.user.role === 'admin' || req.user.role === 'hod' || req.user.role === 'ao' || facultyId === req.user.userId;
        
        if (!isAuthorized) {
            andConditions.push({ facultyId: new mongoose.Types.ObjectId(userId) }); // Fallback to self for security
        } else {
            andConditions.push({ facultyId: targetId });
        }
    } 
    // Priority 2: System Admin institution-wide view
    else if (req.user.role === 'admin') {
        // No facultyId restriction — Admin sees all matching pending records
    }
    // Priority 3: Standard HOD/AO departmental view
    else if ((req.user.role === 'hod' || req.user.role === 'ao') && myDeptBatchIds.length > 0) {
        // Ensure myDeptBatchIds are also ObjectIds
        const myDeptBatchObjectIds = myDeptBatchIds.map(id => 
            id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(id)
        );
        andConditions.push({
            $or: [
                { facultyId: new mongoose.Types.ObjectId(userId) },
                { 
                    batchId: { $in: myDeptBatchObjectIds }, 
                    approvalType: { $in: ['hodApproval', 'subject', 'classTeacher', 'mentor', 'coCurricular'] }
                }
            ]
        });
    } 
    // Priority 4: Standard Faculty view
    else {
        andConditions.push({ facultyId: new mongoose.Types.ObjectId(userId) });
    }

    if (search && search.trim()) {
      const escaped = escapeRegExp(search.trim());
      andConditions.push({
          $or: [
            { studentName: { $regex: escaped, $options: 'i' } },
            { studentRollNo: { $regex: escaped, $options: 'i' } },
          ]
      });
    }

    if (approvalType) {
      const types = approvalType.split(',');
      andConditions.push({ approvalType: { $in: types } });
    }

    if (itemTypeId) {
      andConditions.push({ itemTypeId: new mongoose.Types.ObjectId(itemTypeId) });
    }

    const query = andConditions.length > 0 ? { $and: andConditions } : {};
    
    const skip = (Number(page) - 1) * Number(limit);
    const [approvals, total] = await Promise.all([
      NodueApproval.find(query)
        .select('_id batchId studentId studentRollNo studentName subjectName subjectId approvalType roleTag action createdAt itemTypeId itemTypeName itemCode facultyId')
        .populate('facultyId', 'name')
        .sort({ studentRollNo: 1 })
        .skip(skip)
        .limit(Number(limit))
        .lean(),
      NodueApproval.countDocuments(query),
    ]);

    // Build batchMap for all batches present in approvals
    const uniqueBatchIds = [...new Set(approvals.map(a => a.batchId?.toString()).filter(Boolean))];
    const batchMap = {};
    if (requestedBatch) {
      batchMap[requestedBatch._id.toString()] = requestedBatch;
    }
    if (matchingBatches && matchingBatches.length > 0) {
      matchingBatches.forEach((b) => { batchMap[b._id.toString()] = b; });
    }

    const missingBatchIds = uniqueBatchIds.filter(id => !batchMap[id]);
    const ccApprovals = approvals.filter(a => a.approvalType === 'coCurricular');
    const studentIds = [...new Set(ccApprovals.map(a => a.studentId))];

    // Parallelize batch resolution and co-curricular student fetching
    const [fetchedBatches, students] = await Promise.all([
      missingBatchIds.length > 0
        ? NodueBatch.find({ _id: { $in: missingBatchIds } }, '_id className status semester academicYear').lean()
        : Promise.resolve([]),
      studentIds.length > 0 
        ? Student.find({ _id: { $in: studentIds } }).select('coCurricular').lean()
        : Promise.resolve([]),
    ]);

    fetchedBatches.forEach((b) => { batchMap[b._id.toString()] = b; });
    const studentMap = new Map(students.map(s => [s._id.toString(), s]));

    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    return res.status(200).json({
      success: true,
      meta: {
        isBatchClosed: requestedBatch ? requestedBatch.status === 'closed' : false,
        selectedBatchStatus: requestedBatch ? requestedBatch.status : (batchStatus || 'active'),
      },
      data: approvals.map((a) => {
        const student = a.studentId ? studentMap.get(a.studentId.toString()) : null;
        const submission = a.approvalType === 'coCurricular' 
          ? student?.coCurricular?.find(cc => cc.itemTypeId?.toString() === a.itemTypeId?.toString())
          : null;
        const bMeta = batchMap[a.batchId?.toString()];

        return {
          _id:           a._id,
          batchId:       a.batchId,
          className:     bMeta?.className ?? null,
          batchStatus:   bMeta?.status ?? 'active',
          isBatchClosed: bMeta?.status === 'closed',
          semester:      bMeta?.semester ?? null,
          academicYear:  bMeta?.academicYear ?? null,
          studentId:     a.studentId,
          studentRollNo: a.studentRollNo,
          studentName:   a.studentName,
          subjectName:   a.subjectName,
          subjectId:     a.subjectId ?? null,
          approvalType:  a.approvalType,
          roleTag:       a.roleTag,
          action:        a.action,
          itemTypeId:    a.itemTypeId ?? null,
          itemTypeName:  a.itemTypeName ?? null,
          itemCode:      a.itemCode ?? null,
          facultyId:     a.facultyId?._id || a.facultyId,
          facultyName:   a.facultyId?.name || null,
          submission: submission ? {
            data: submission.submittedData,
            status: submission.status,
            submittedAt: submission.submittedAt
          } : null
        };
      }),
      pagination: {
        page: Number(page),
        limit: Number(limit),
        total,
        pages: Math.ceil(total / Number(limit)),
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/approvals/history ────────────────────────────────────────────────
export const getApprovalHistory = async (req, res, next) => {
  try {
    const { userId } = req.user;
    const { 
      semester, 
      academicYear,
      batchId,
      action = 'all',
      approvalType,
      page = 1, 
      limit = 20, 
      search = '', 
      facultyId 
    } = req.query;

    let myDeptBatchIds = [];
    if ((req.user.role === 'hod' || req.user.role === 'ao') && req.user.departmentId) {
       const deptBatches = await NodueBatch.find({ departmentId: req.user.departmentId }, '_id').lean();
       myDeptBatchIds = deptBatches.map(b => b._id);
    }

    const andConditions = [];

    // Action filter: all vs approved vs due_marked
    if (action && action !== 'all') {
      andConditions.push({ action });
    } else {
      andConditions.push({ action: { $nin: ['pending', 'not_submitted'] } });
    }

    // Approval type filter
    if (approvalType && approvalType !== 'all') {
      const types = approvalType.split(',');
      andConditions.push({ approvalType: { $in: types } });
    }

    // Batch ID filter
    if (batchId && batchId !== 'all') {
      if (mongoose.Types.ObjectId.isValid(batchId)) {
        andConditions.push({ batchId: new mongoose.Types.ObjectId(batchId) });
      }
    }

    // ── Role Scope & Faculty Filter ────────────────────────────────────────
    if (facultyId) {
        if (!mongoose.Types.ObjectId.isValid(facultyId)) {
            return next(new ErrorResponse('Invalid facultyId parameter', 400, 'VAL_001'));
        }
        const targetId = new mongoose.Types.ObjectId(facultyId);
        const isAuthorized = req.user.role === 'admin' || req.user.role === 'hod' || req.user.role === 'ao' || facultyId === req.user.userId;
        
        if (!isAuthorized) {
            andConditions.push({ facultyId: new mongoose.Types.ObjectId(userId) });
        } else {
            andConditions.push({ facultyId: targetId });
        }
    } else if (req.user.role === 'admin') {
       // System Admin has institution-wide visibility across all faculty & batches
    } else if ((req.user.role === 'hod' || req.user.role === 'ao') && myDeptBatchIds.length > 0) {
       andConditions.push({
           $or: [
               { facultyId: new mongoose.Types.ObjectId(userId) },
               { 
                   batchId: { $in: myDeptBatchIds }, 
                   approvalType: { $in: ['hodApproval', 'subject', 'classTeacher', 'mentor', 'coCurricular'] }
               }
           ]
       });
    } else {
       andConditions.push({ facultyId: new mongoose.Types.ObjectId(userId) });
    }

    if (search && search.trim()) {
      const escaped = escapeRegExp(search.trim());
      andConditions.push({
          $or: [
            { studentName: { $regex: escaped, $options: 'i' } },
            { studentRollNo: { $regex: escaped, $options: 'i' } },
          ]
      });
    }

    // Semester and Academic Year filters via batch
    const batchFilter = {};
    if (semester && semester !== 'all') batchFilter.semester = Number(semester);
    if (academicYear && academicYear !== 'all') batchFilter.academicYear = academicYear;
    
    if (Object.keys(batchFilter).length > 0 && (!batchId || batchId === 'all')) {
      const matchingBatches = await NodueBatch.find(batchFilter, '_id').lean();
      andConditions.push({ batchId: { $in: matchingBatches.map(b => b._id) } });
    }

    const query = { $and: andConditions };

    const safePage = Math.max(Number(page) || 1, 1);
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const skip = (safePage - 1) * safeLimit;
    const [approvals, total] = await Promise.all([
      NodueApproval.find(query)
        .select('_id batchId studentRollNo studentName subjectName approvalType roleTag action dueType remarks actionedAt itemTypeId itemTypeName itemCode facultyId')
        .populate('facultyId', 'name')
        .sort({ actionedAt: -1, _id: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean(),
      NodueApproval.countDocuments(query),
    ]);

    // Fetch className for each unique batchId — single aggregation
    const uniqueBatchIds = [...new Set(approvals.map((a) => a.batchId?.toString()).filter(Boolean))];
    const batches = uniqueBatchIds.length
      ? await NodueBatch.find({ _id: { $in: uniqueBatchIds } }, '_id className semester academicYear status').lean()
      : [];
    const batchMap = {};
    batches.forEach((b) => { batchMap[b._id.toString()] = b; });

    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    return res.status(200).json({
      success: true,
      data: approvals.map((a) => {
        const batch = batchMap[a.batchId?.toString()];
        return {
          _id:           a._id,
          batchId:       a.batchId,
          className:     batch?.className ?? null,
          batchStatus:   batch?.status ?? 'active',
          isBatchClosed: batch?.status === 'closed',
          semester:      batch?.semester  ?? null,
          academicYear:  batch?.academicYear ?? null,
          studentRollNo: a.studentRollNo,
          studentName:   a.studentName,
          subjectName:   a.subjectName,
          approvalType:  a.approvalType,
          roleTag:       a.roleTag,
          action:        a.action,
          facultyId:     a.facultyId?._id || a.facultyId || null,
          facultyName:   a.facultyId?.name || null,
          dueType:       a.dueType ?? null,
          remarks:       a.remarks ?? null,
          actionedAt:    a.actionedAt,
        };
      }),
      pagination: {
        page: safePage, limit: safeLimit, total,
        pages: Math.ceil(total / safeLimit),
      },
    });
  } catch (err) {
    next(err);
  }
};

// ── POST /api/approvals/approve ───────────────────────────────────────────────
export const approveRequest = async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);
    const { approvalId } = req.body;
    if (!approvalId) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('approvalId is required', 400, 'VALIDATION_ERROR'));
    }

    const approval = await NodueApproval.findOne({ _id: approvalId }).session(session);
    if (!approval) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('Approval record not found', 404, 'NOT_FOUND'));
    }

    if (approval.action !== 'pending' && approval.action !== 'not_submitted') {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('This approval has already been actioned', 400, 'APPROVAL_ALREADY_ACTIONED'));
    }

    const batch = await NodueBatch.findById(approval.batchId).session(session).select('status departmentId').lean();
    if (!batch || batch.status !== 'active') {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('Batch is closed', 400, 'BATCH_CLOSED'));
    }

    let isAuthorized = approval.facultyId && approval.facultyId.toString() === req.user.userId.toString();
    if (!isAuthorized && (approval.approvalType === 'mentor' || approval.roleTag === 'mentor')) {
      const studentDoc = await Student.findById(approval.studentId).session(session).select('mentorId').lean();
      if (studentDoc?.mentorId && studentDoc.mentorId.toString() === req.user.userId.toString()) {
        isAuthorized = true;
        approval.facultyId = req.user.userId;
      }
    }
    if (!isAuthorized) {
        if ((req.user.role === 'hod' || req.user.role === 'ao') && batch?.departmentId?.toString() === req.user.departmentId?.toString()) {
            if (!['hodApproval', 'subject', 'classTeacher', 'mentor', 'coCurricular'].includes(approval.approvalType)) {
                 await abortSafeTransaction(session);
                 return next(new ErrorResponse('Access denied', 403));
            }
        } else {
            await abortSafeTransaction(session);
            return next(new ErrorResponse('Access denied', 403));
        }
    }

    approval.action     = 'approved';
    approval.dueType    = null;
    approval.remarks    = null;
    approval.actionedAt = new Date();
    
    // Persist identity for departmental clearances
    // if (req.user.role === 'hod' || req.user.role === 'ao') {
    //   approval.roleTag = req.user.role;
    // }

    approval.actionedByRole = req.user.role;
    
    await approval.save({ session });

    // NEW: Update Student Co-Curricular status if applicable
    if (approval.approvalType === 'coCurricular') {
      await Student.updateOne(
        { _id: approval.studentId, 'coCurricular.itemTypeId': approval.itemTypeId },
        { 
          $set: { 
            'coCurricular.$.status': 'approved',
            'coCurricular.$.verifiedBy': req.user.userId,
            'coCurricular.$.verifiedAt': new Date()
          } 
        },
        { session }
      );
    }

    await recalcRequestStatus(approval.requestId, session);

    await commitSafeTransaction(session);

    invalidateStudentStatusCache(approval.studentId.toString(), approval.requestId?.toString());
    invalidateEntityCache('request', approval.requestId, approval.studentId);
    invalidateEntityCache('approval', approval.facultyId, approval.batchId);
    // Bust HoD overview so the dashboard reflects this approval immediately
    if (batch?.departmentId) {
      invalidateKeys(`hod_overview:${batch.departmentId.toString()}`);
    }

    logger.audit('APPROVAL_ACTIONED', {
      actor: req.user.userId,
      role: req.user.role,
      action: 'APPROVE',
      resource_id: approvalId,
    });

    pushEvent([approval.studentId.toString(), req.user.userId.toString()], 'APPROVAL_UPDATED', {
      studentId:  approval.studentId,
      requestId:  approval.requestId,
      approvalId,
      action:     'approved',
    });

    // Create persistent notification for student
    await createNotification({
      user: approval.studentId,
      userModel: 'Student',
      title: 'Clearance Approved',
      message: `Your clearance for ${approval.subjectName || approval.itemTypeName || approval.roleTag} has been approved.`,
      type: 'success',
      link: '/student/dashboard'
    });

    return res.status(200).json({ success: true, data: { approvalId, action: 'approved' } });
  } catch (err) {
    if (session.inTransaction()) await abortSafeTransaction(session);
    next(err);
  } finally {
    session.endSession();
  }
};

// ── POST /api/approvals/bulk-approve ──────────────────────────────────────────
export const bulkApproveRequests = async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);
    const { approvalIds } = req.body;
    if (!Array.isArray(approvalIds) || !approvalIds.length) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('approvalIds array is required', 400, 'VALIDATION_ERROR'));
    }

    const approvals = await NodueApproval.find({
      _id: { $in: approvalIds },
      action: { $in: ['pending', 'not_submitted'] }
    }).session(session);

    if (!approvals.length) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('No pending approval records found with provided IDs', 404, 'NOT_FOUND'));
    }

    const batchIds = [...new Set(approvals.map(a => a.batchId.toString()))];
    const batches = await NodueBatch.find({ _id: { $in: batchIds }, status: 'active' }).session(session).select('_id departmentId').lean();
    const activeBatchMap = new Map(batches.map(b => [b._id.toString(), b]));

    // Lookup students for mentor-based authorization fallback
    const studentIds = approvals.map(a => a.studentId).filter(Boolean);
    const students = studentIds.length > 0
      ? await Student.find({ _id: { $in: studentIds } }).session(session).select('_id mentorId').lean()
      : [];
    const studentMentorMap = new Map(students.map(s => [s._id.toString(), s.mentorId?.toString()]));

    const eligibleApprovals = approvals.filter(a => {
        const batch = activeBatchMap.get(a.batchId.toString());
        if (!batch) return false;

        let isAuthorized = a.facultyId && a.facultyId.toString() === req.user.userId.toString();
        if (!isAuthorized && (a.approvalType === 'mentor' || a.roleTag === 'mentor')) {
          const mentorId = studentMentorMap.get(a.studentId?.toString());
          if (mentorId && mentorId === req.user.userId.toString()) {
            isAuthorized = true;
            a.facultyId = req.user.userId;
          }
        }

        if (!isAuthorized) {
            if ((req.user.role === 'hod' || req.user.role === 'ao') && batch.departmentId?.toString() === req.user.departmentId?.toString()) {
                if (!['hodApproval', 'subject', 'classTeacher', 'mentor', 'coCurricular'].includes(a.approvalType)) return false;
            } else {
                return false;
            }
        }
        return true;
    });
    
    if (!eligibleApprovals.length) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('All specified approvals are invalid, closed, or unauthorized', 400, 'UNAUTHORIZED'));
    }

    const now = new Date();
    const results = [];
    const requestIdsToRecalc = new Set();
    const studentIdsToNotify = new Set();

    for (const approval of eligibleApprovals) {
      approval.action = 'approved';
      approval.dueType = null;
      approval.remarks = null;
      approval.actionedAt = now;
      if (!approval.facultyId && (approval.approvalType === 'mentor' || approval.roleTag === 'mentor')) {
        approval.facultyId = req.user.userId;
      }

      // Track actor role without mutating roleTag (it is part of the unique index)
      approval.actionedByRole = req.user.role;

      await approval.save({ session });

      // NEW: Update Student Co-Curricular status if applicable
      if (approval.approvalType === 'coCurricular') {
        await Student.updateOne(
          { _id: approval.studentId, 'coCurricular.itemTypeId': approval.itemTypeId },
          { 
            $set: { 
              'coCurricular.$.status': 'approved',
              'coCurricular.$.verifiedBy': req.user.userId,
              'coCurricular.$.verifiedAt': now
            } 
          },
          { session }
        );
      }

      requestIdsToRecalc.add(approval.requestId.toString());
      studentIdsToNotify.add(approval.studentId.toString());
      results.push(approval._id);
    }

    if (requestIdsToRecalc.size > 0) {
      await bulkRecalcRequestStatus(Array.from(requestIdsToRecalc), session);
    }
    await commitSafeTransaction(session);

    // Bulk Invalidation — student portal cache first for fastest UI update
    studentIdsToNotify.forEach(sId => {
      invalidateStudentStatusCache(sId);
      invalidateEntityCache('student', sId);
    });
    batchIds.forEach(bId => invalidateEntityCache('batch', bId));
    invalidateEntityCache('approval', req.user.userId, 'all');
    // Bust HoD overview for all affected departments
    const deptIds = new Set(batches.map(b => b.departmentId?.toString()).filter(Boolean));
    deptIds.forEach(dId => invalidateKeys(`hod_overview:${dId}`));

    logger.audit('BULK_APPROVAL_ACTIONED', {
      actor: req.user.userId,
      role: req.user.role,
      count: results.length,
      action: 'BULK_APPROVE'
    });

    if (studentIdsToNotify.size > 0) {
      pushEvent([...studentIdsToNotify, req.user.userId.toString()], 'APPROVAL_UPDATED', {
        action: 'approved',
        bulk: true,
        timestamp: now
      });
    }

    return res.status(200).json({
      success: true,
      data: { 
        processed: results.length, 
        ids: results,
        skipped: approvalIds.length - results.length
      }
    });
  } catch (err) {
    if (session.inTransaction()) await abortSafeTransaction(session);
    next(err);
  } finally {
    session.endSession();
  }
};

// ── POST /api/approvals/mark-due ──────────────────────────────────────────────
export const markDue = async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);
    const { approvalId, dueType, remarks, amount } = req.body;
    if (!approvalId || !dueType) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('approvalId and dueType are required', 400, 'VALIDATION_ERROR'));
    }

    const VALID_DUE_TYPES = ['library', 'lab', 'fees', 'attendance', 'other'];
    if (!VALID_DUE_TYPES.includes(dueType)) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse(`Invalid dueType. Must be one of: ${VALID_DUE_TYPES.join(', ')}`, 400, 'VALIDATION_ERROR'));
    }

    const approval = await NodueApproval.findOne({ _id: approvalId }).session(session);
    if (!approval) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('Approval record not found', 404, 'NOT_FOUND'));
    }

    if (approval.action !== 'pending' && approval.action !== 'not_submitted') {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('This approval has already been actioned', 400, 'APPROVAL_ALREADY_ACTIONED'));
    }

    const batch = await NodueBatch.findById(approval.batchId).session(session).select('status departmentId').lean();
    if (!batch || batch.status !== 'active') {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('Batch is closed', 400, 'BATCH_CLOSED'));
    }

    let isAuthorized = approval.facultyId && approval.facultyId.toString() === req.user.userId.toString();
    if (!isAuthorized && (approval.approvalType === 'mentor' || approval.roleTag === 'mentor')) {
      const studentDoc = await Student.findById(approval.studentId).session(session).select('mentorId').lean();
      if (studentDoc?.mentorId && studentDoc.mentorId.toString() === req.user.userId.toString()) {
        isAuthorized = true;
        approval.facultyId = req.user.userId;
      }
    }
    if (!isAuthorized) {
        if ((req.user.role === 'hod' || req.user.role === 'ao') && batch?.departmentId?.toString() === req.user.departmentId?.toString()) {
            if (!['hodApproval', 'subject', 'classTeacher', 'mentor', 'coCurricular'].includes(approval.approvalType)) {
                 await abortSafeTransaction(session);
                 return next(new ErrorResponse('Access denied', 403));
            }
        } else {
            await abortSafeTransaction(session);
            return next(new ErrorResponse('Access denied', 403));
        }
    }

    approval.action     = 'due_marked';
    approval.dueType    = dueType;
    approval.remarks    = remarks ?? null;
    approval.amount     = amount ? Number(amount) : 0;
    approval.actionedAt = new Date();

    // Track who actioned this without mutating roleTag
    approval.actionedByRole = req.user.role;

    await approval.save({ session });

    // NEW: Update Student Co-Curricular status if applicable (mark as rejected so they can resubmit)
    if (approval.approvalType === 'coCurricular') {
      await Student.updateOne(
        { _id: approval.studentId, 'coCurricular.itemTypeId': approval.itemTypeId },
        { 
          $set: { 
            'coCurricular.$.status': 'rejected',
            'coCurricular.$.feedback': remarks || 'Documentation insufficient',
            'coCurricular.$.verifiedBy': req.user.userId,
            'coCurricular.$.verifiedAt': new Date()
          } 
        },
        { session }
      );
    }

    await recalcRequestStatus(approval.requestId, session);

    await commitSafeTransaction(session);

    // Invalidate caches: Student dashboard + HoD Grid + Faculty pending
    invalidateStudentStatusCache(approval.studentId.toString(), approval.requestId?.toString());
    invalidateEntityCache('request', approval.requestId, approval.studentId);
    invalidateEntityCache('approval', approval.facultyId, approval.batchId);
    // Bust HoD overview so the dashboard reflects this mark-due immediately
    if (batch?.departmentId) {
      invalidateKeys(`hod_overview:${batch.departmentId.toString()}`);
    }

    logger.audit('DUE_MARKED', {
      actor: req.user.userId,
      role: req.user.role,
      action: 'MARK_DUE',
      resource_id: approvalId,
      dueType,
    });

    pushEvent([approval.studentId.toString(), req.user.userId.toString()], 'APPROVAL_UPDATED', {
      studentId:  approval.studentId,
      requestId:  approval.requestId,
      approvalId,
      action:     'due_marked',
      dueType,
      remarks:    approval.remarks,
    });

    // Create persistent notification for student
    await createNotification({
      user: approval.studentId,
      userModel: 'Student',
      title: 'Due Marked',
      message: `A due (${dueType}) has been marked for ${approval.subjectName || approval.itemTypeName || approval.roleTag}. Remark: ${remarks || 'No remarks'}`,
      type: 'due',
      link: '/student/dashboard'
    });

    return res.status(200).json({
      success: true,
      data: { approvalId, action: 'due_marked', dueType, remarks: approval.remarks },
    });
  } catch (err) {
    if (session.inTransaction()) await abortSafeTransaction(session);
    next(err);
  } finally {
    session.endSession();
  }
};

// ── PATCH /api/approvals/:approvalId ─────────────────────────────────────────
export const updateApproval = async (req, res, next) => {
  const session = await mongoose.startSession();
  try {
    await startSafeTransaction(session);
    const { approvalId } = req.params;
    const { action, dueType, remarks, amount } = req.body;

    const approval = await NodueApproval.findOne({ _id: approvalId }).session(session);
    if (!approval) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('Approval record not found', 404, 'NOT_FOUND'));
    }

    const batch = await NodueBatch.findById(approval.batchId).session(session).select('status departmentId').lean();
    if (!batch || batch.status !== 'active') {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('Cannot update approval — batch is closed', 400, 'BATCH_CLOSED'));
    }

    let isAuthorized = approval.facultyId && approval.facultyId.toString() === req.user.userId.toString();
    if (!isAuthorized && (approval.approvalType === 'mentor' || approval.roleTag === 'mentor')) {
      const studentDoc = await Student.findById(approval.studentId).session(session).select('mentorId').lean();
      if (studentDoc?.mentorId && studentDoc.mentorId.toString() === req.user.userId.toString()) {
        isAuthorized = true;
        approval.facultyId = req.user.userId;
      }
    }
    if (!isAuthorized) {
        if ((req.user.role === 'hod' || req.user.role === 'ao') && batch?.departmentId?.toString() === req.user.departmentId?.toString()) {
            if (!['hodApproval', 'subject', 'classTeacher', 'mentor', 'coCurricular'].includes(approval.approvalType)) {
                 await abortSafeTransaction(session);
                 return next(new ErrorResponse('Access denied', 403));
            }
        } else {
            await abortSafeTransaction(session);
            return next(new ErrorResponse('Access denied', 403));
        }
    }

    const VALID_ACTIONS = ['pending', 'approved', 'due_marked'];
    if (action && !VALID_ACTIONS.includes(action)) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse(`action must be one of: ${VALID_ACTIONS.join(', ')}`, 400, 'VALIDATION_ERROR'));
    }
    if (action === 'due_marked' && !dueType) {
      await abortSafeTransaction(session);
      return next(new ErrorResponse('dueType required when action is due_marked', 400, 'VALIDATION_ERROR'));
    }

    if (action) {
      approval.action = action;
      if (action === 'pending' || action === 'approved') {
        approval.dueType = null;
        approval.remarks = null;
        approval.amount  = 0;
      }
    }
    
    if (dueType !== undefined) approval.dueType = dueType;
    if (remarks !== undefined) approval.remarks = remarks;
    if (amount !== undefined) approval.amount = Number(amount);
    approval.actionedAt = new Date();

    // Track actor role
    approval.actionedByRole = req.user.role;

    await approval.save({ session });

    await recalcRequestStatus(approval.requestId, session);
    await commitSafeTransaction(session);

    // Invalidate caches: Student dashboard + HoD Grid + Faculty pending
    invalidateStudentStatusCache(approval.studentId.toString(), approval.requestId?.toString());
    invalidateEntityCache('request', approval.requestId, approval.studentId);
    invalidateEntityCache('approval', approval.facultyId, approval.batchId);
    // Bust HoD overview
    if (batch?.departmentId) {
      invalidateKeys(`hod_overview:${batch.departmentId.toString()}`);
    }

    logger.audit('APPROVAL_UPDATED', {
      actor: req.user.userId,
      role: req.user.role,
      action: 'UPDATE_APPROVAL',
      resource_id: approvalId,
    });

    pushEvent([approval.studentId.toString(), req.user.userId.toString()], 'APPROVAL_UPDATED', {
      studentId:  approval.studentId,
      requestId:  approval.requestId,
      approvalId,
      action:     approval.action,
      dueType:    approval.dueType,
      remarks:    approval.remarks,
    });

    return res.status(200).json({
      success: true,
      data: { approvalId, action: approval.action, dueType: approval.dueType, remarks: approval.remarks },
    });
  } catch (err) {
    if (session.inTransaction()) await abortSafeTransaction(session);
    next(err);
  } finally {
    session.endSession();
  }
};

export async function recalcRequestStatus(requestId, session = null) {
  const reqDoc = await NodueRequest.findById(requestId, 'status').session(session).lean();
  if (!reqDoc) return null;
  // Edge Case: Never revert an explicit HoD executive override
  if (reqDoc.status === 'hod_override') {
    return 'hod_override';
  }

  const query = NodueApproval.find({ requestId }, 'action isOptional');
  if (session) query.session(session);
  const approvals = await query.lean();

  if (!approvals || approvals.length === 0) {
    const updateQuery = NodueRequest.findByIdAndUpdate(requestId, { status: 'pending', updatedAt: new Date() });
    if (session) updateQuery.session(session);
    await updateQuery;
    return 'pending';
  }

  const hasDue     = approvals.some((a) => a.action === 'due_marked');
  
  // Mandatory items + Any optional items that have been actioned/rejected
  const allCleared = approvals.length > 0 && approvals.every((a) => {
    if (a.action === 'approved') return true;
    if (a.isOptional && a.action !== 'due_marked') return true; // Optional pending/not_submitted counts as "ok" for final status
    return false;
  });

  const status = hasDue ? 'has_dues' : allCleared ? 'cleared' : 'pending';

  const updateQuery = NodueRequest.findByIdAndUpdate(requestId, { status, updatedAt: new Date() });
  if (session) updateQuery.session(session);
  await updateQuery;
  
  return status;
}

/**
 * Recalculates status for multiple NodueRequests in a single operation.
 * Eliminates the N+1 query problem by using aggregation and bulkWrite.
 */
export async function bulkRecalcRequestStatus(requestIds, session = null) {
  if (!requestIds || requestIds.length === 0) return;

  const oids = requestIds.map(id => 
    id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(id)
  );

  const results = await NodueApproval.aggregate([
    { $match: { requestId: { $in: oids } } },
    {
      $group: {
        _id: "$requestId",
        dueCount: { $sum: { $cond: [{ $eq: ["$action", "due_marked"] }, 1, 0] } },
        pendingMandatory: { $sum: { $cond: [
          { $and: [
            { $ne: ["$isOptional", true] },
            { $not: [{ $in: ["$action", ["approved", "due_marked"]] }] }
          ]},
          1, 0
        ] } }
      }
    }
  ]).session(session);

  const updates = results.map(res => {
    const status = res.dueCount > 0 ? 'has_dues' : res.pendingMandatory === 0 ? 'cleared' : 'pending';
    return {
      updateOne: {
        filter: { _id: res._id, status: { $ne: 'hod_override' } }, // Preserve HoD overrides
        update: { $set: { status, updatedAt: new Date() } }
      }
    };
  });

  if (updates.length > 0) {
    await NodueRequest.bulkWrite(updates, { session });
  }
}
