import mongoose from 'mongoose';

const nodueApprovalSchema = new mongoose.Schema({
  requestId: {
    type: mongoose.Schema.ObjectId,
    ref: 'NodueRequest',
    required: true
  },
  batchId: {
    type: mongoose.Schema.ObjectId,
    ref: 'NodueBatch',
    required: true
  },
  studentId: {
    type: mongoose.Schema.ObjectId,
    ref: 'Student',
    required: true
  },
  studentRollNo: String,
  studentName: String,
  facultyId: {
    type: mongoose.Schema.ObjectId,
    ref: 'Faculty',
    required: true
  },
  subjectId: mongoose.Schema.ObjectId,
  subjectName: String,
  approvalType: {
    type: String,
    enum: ['subject', 'classTeacher', 'mentor', 'hodApproval', 'office', 'coCurricular']
  },
  roleTag: {
    type: String,
    enum: ['faculty', 'classTeacher', 'mentor', 'hod', 'ao', 'coordinator', 'coCurricular_mentor', 'coCurricular_coordinator', 'coCurricular_classTeacher']
  },
  action: {
    type: String,
    enum: ['pending', 'approved', 'due_marked', 'not_submitted', 'rejected'],
    default: 'pending'
  },
  itemTypeId: mongoose.Schema.ObjectId,
  itemTypeName: String,
  itemCode: String,
  isOptional: {
    type: Boolean,
    default: false
  },
  dueType: {
    type: String,
    enum: ['library', 'lab', 'fees', 'attendance', 'other', null]
  },
  remarks: String,
  amount: {
    type: Number,
    default: 0
  },
  actionedAt: Date,
  actionedByRole: {
    type: String,
    enum: ['faculty', 'classTeacher', 'mentor', 'hod', 'ao', 'coordinator',
           'coCurricular_mentor', 'coCurricular_coordinator', 'coCurricular_classTeacher', 'admin']
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// Primary compound index — prevent duplicates, cover requestId lookups
nodueApprovalSchema.index(
  { requestId: 1, facultyId: 1, subjectId: 1, roleTag: 1, itemTypeId: 1 },
  { unique: true }
);

// Faculty pending list: "all pending approvals for Dr. X in batch Y"
nodueApprovalSchema.index({ batchId: 1, facultyId: 1, action: 1 });

// Optimization: Index covering batch pending queue sorted by roll number
nodueApprovalSchema.index({ batchId: 1, action: 1, studentRollNo: 1 });

// Admin batch grid: count by action across a batch
nodueApprovalSchema.index({ batchId: 1, action: 1 });

// Student status page — most-hit endpoint at peak load
nodueApprovalSchema.index({ studentId: 1, batchId: 1 });

import { invalidateEntityCache } from '../utils/cacheHooks.js';

// Faculty dashboard: total pending count across all batches
nodueApprovalSchema.index({ facultyId: 1, action: 1 });

// Optimization: Eliminates in-memory RAM sort in getPendingApprovals (Stage: SORT -> LIMIT/IXSCAN)
nodueApprovalSchema.index({ facultyId: 1, action: 1, studentRollNo: 1 });

// Optimization: Eliminates in-memory RAM sort in getApprovalHistory (ESR ordering: equality, sort, range)
nodueApprovalSchema.index({ facultyId: 1, actionedAt: -1, action: 1 });

// Admin approval logs: sorted chronologically across institution without facultyId filter
nodueApprovalSchema.index({ actionedAt: -1, action: 1 });

// requestId lookup (recalcRequestStatus) — kept minimal for write speed
nodueApprovalSchema.index({ requestId: 1, action: 1 });

// ── Cache Invalidation Hooks ────────────────────────────────────────────────
nodueApprovalSchema.post('save', async function (doc) {
  invalidateEntityCache('approval', doc.facultyId, doc.batchId);
  invalidateEntityCache('student', doc.studentId);
});

nodueApprovalSchema.post('findOneAndUpdate', async function (doc) {
  if (doc) {
    invalidateEntityCache('approval', doc.facultyId, doc.batchId);
    invalidateEntityCache('student', doc.studentId);
  }
});

export default mongoose.model('NodueApproval', nodueApprovalSchema);
