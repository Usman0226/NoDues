import mongoose from 'mongoose';
import { z } from 'zod';
import Feedback from '../models/Feedback.js';
import * as emailService from '../services/emailService.js';
import asyncHandler from '../utils/asyncHandler.js';
import ErrorResponse from '../utils/errorResponse.js';
import logger from '../utils/logger.js';
import { escapeRegExp } from '../utils/validation.js';

const FEEDBACK_STATUSES = ['open', 'in-review', 'closed'];
const FEEDBACK_ROLES = ['student', 'faculty', 'hod', 'ao', 'admin'];
const FACULTY_ROLES = new Set(['faculty', 'hod', 'ao', 'coordinator', 'classTeacher', 'mentor']);

const submitFeedbackSchema = z.object({
  rating: z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? Number(val) : val),
    z.number({ message: 'Rating must be a whole number between 1 and 5' })
      .int('Rating must be a whole number between 1 and 5')
      .min(1, 'Rating must be between 1 and 5')
      .max(5, 'Rating must be between 1 and 5')
  ),
  description: z.string({ message: 'Description must be text' })
    .trim()
    .min(1, 'Please provide feedback details')
    .max(1000, 'Description cannot exceed 1000 characters'),
  page: z.string({ message: 'Page path must be text' })
    .trim()
    .min(1, 'Page path is required')
    .max(255, 'Page path cannot exceed 255 characters'),
  userAgent: z.string().optional().nullable(),
});

const updateFeedbackSchema = z.object({
  status: z.enum(FEEDBACK_STATUSES, {
    message: `Status must be one of: ${FEEDBACK_STATUSES.join(', ')}`
  }),
});

/**
 * Resolves the Mongoose refPath collection for the authenticated user's role.
 */
const resolveRoleModel = (role) => {
  if (role === 'admin') return 'Admin';
  if (FACULTY_ROLES.has(role)) return 'Faculty';
  return 'Student';
};

/**
 * Validates that the given ID parameter is a valid MongoDB ObjectId.
 */
const assertValidObjectId = (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ErrorResponse('Invalid feedback identifier', 400, 'VAL_001');
  }
};

/**
 * @desc    Submit new feedback
 * @route   POST /api/feedback
 * @access  Private
 */
export const submitFeedback = asyncHandler(async (req, res, next) => {
  const parsed = submitFeedbackSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues?.[0]?.message || 'Please provide valid rating, description and page';
    return next(new ErrorResponse(firstIssue, 400, 'FEEDBACK_VALIDATION_ERROR'));
  }

  const { rating, description, page } = parsed.data;
  const userAgent = typeof parsed.data.userAgent === 'string'
    ? parsed.data.userAgent.trim().slice(0, 500) || 'Unknown'
    : 'Unknown';

  const actorId = req.user?.userId || req.user?._id;
  if (!actorId || !mongoose.Types.ObjectId.isValid(actorId)) {
    return next(new ErrorResponse('Authenticated user identity missing', 401, 'AUTH_001'));
  }

  const roleModel = resolveRoleModel(req.user.role);

  // Hydrate name and identifier from DB because compact JWT payloads omit name/email
  let dbProfile = null;
  try {
    const ActorModel = mongoose.model(roleModel);
    const selectFields = roleModel === 'Student' ? 'name rollNo email' : 'name email';
    dbProfile = await ActorModel.findById(actorId).select(selectFields).lean();
  } catch {
    dbProfile = null;
  }

  const resolvedName = (dbProfile?.name || req.user.name || 'User').trim();
  const resolvedRollNo = dbProfile?.rollNo || req.user.rollNo;
  const resolvedEmail = dbProfile?.email || req.user.email;
  const resolvedIdentifier = roleModel === 'Student'
    ? (resolvedRollNo || resolvedEmail || 'N/A')
    : (resolvedEmail || resolvedRollNo || 'N/A');

  const submittedBy = {
    user: actorId,
    roleModel,
    name: resolvedName,
    role: req.user.role || 'student',
    identifier: resolvedIdentifier,
  };

  const feedback = await Feedback.create({
    rating,
    description,
    submittedBy,
    page,
    userAgent,
  });

  // Non-blocking email notification to admin
  emailService.sendFeedbackEmail(
    { rating, description, page, userAgent },
    {
      ...req.user,
      name: resolvedName,
      rollNo: resolvedRollNo,
      email: resolvedEmail,
    }
  ).catch((err) => logger.error('Feedback email dispatch failed', { error: err.message, resource_id: feedback._id }));

  logger.audit('FEEDBACK_SUBMITTED', {
    actor: String(actorId),
    resource_id: feedback._id,
    rating,
    role: submittedBy.role,
  });

  res.status(201).json({
    success: true,
    data: feedback,
  });
});

/**
 * @desc    Get all feedback (Admin only) with filtering, search, pagination, and global summary stats
 * @route   GET /api/feedback
 * @access  Private/Admin
 */
export const getFeedback = asyncHandler(async (req, res, next) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
  const { rating, status, role, search } = req.query;

  const query = {};

  if (rating !== undefined && rating !== '') {
    const parsedRating = Number(rating);
    if (!Number.isInteger(parsedRating) || parsedRating < 1 || parsedRating > 5) {
      return next(new ErrorResponse('Rating filter must be an integer between 1 and 5', 400, 'VAL_001'));
    }
    query.rating = parsedRating;
  }

  if (status !== undefined && status !== '' && status !== 'all') {
    if (!FEEDBACK_STATUSES.includes(status)) {
      return next(new ErrorResponse('Invalid status filter', 400, 'VAL_001'));
    }
    query.status = status;
  }

  if (role !== undefined && role !== '' && role !== 'all') {
    if (!FEEDBACK_ROLES.includes(role)) {
      return next(new ErrorResponse('Invalid role filter', 400, 'VAL_001'));
    }
    query['submittedBy.role'] = role;
  }

  if (typeof search === 'string' && search.trim()) {
    const safeRegex = new RegExp(escapeRegExp(search.trim().slice(0, 100)), 'i');
    query.$or = [
      { description: safeRegex },
      { page: safeRegex },
      { 'submittedBy.name': safeRegex },
      { 'submittedBy.identifier': safeRegex },
    ];
  }

  const skip = (page - 1) * limit;

  const [feedback, total, statsAgg] = await Promise.all([
    Feedback.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('submittedBy.user', 'name email rollNo departmentId')
      .lean(),
    Feedback.countDocuments(query),
    Feedback.aggregate([
      {
        $group: {
          _id: null,
          totalAll: { $sum: 1 },
          avgRating: { $avg: '$rating' },
          openCount: { $sum: { $cond: [{ $eq: ['$status', 'open'] }, 1, 0] } },
          inReviewCount: { $sum: { $cond: [{ $eq: ['$status', 'in-review'] }, 1, 0] } },
          closedCount: { $sum: { $cond: [{ $eq: ['$status', 'closed'] }, 1, 0] } },
        },
      },
    ]),
  ]);

  const rawStats = statsAgg[0] || {
    totalAll: 0,
    avgRating: 0,
    openCount: 0,
    inReviewCount: 0,
    closedCount: 0,
  };

  res.status(200).json({
    success: true,
    data: feedback,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
    stats: {
      totalAll: rawStats.totalAll,
      avgRating: rawStats.avgRating ? Number(rawStats.avgRating.toFixed(1)) : 0,
      openCount: rawStats.openCount,
      inReviewCount: rawStats.inReviewCount,
      closedCount: rawStats.closedCount,
    },
  });
});

/**
 * @desc    Update feedback status
 * @route   PATCH /api/feedback/:id
 * @access  Private/Admin
 */
export const updateFeedback = asyncHandler(async (req, res, next) => {
  assertValidObjectId(req.params.id);

  const parsed = updateFeedbackSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues?.[0]?.message || 'Invalid status value';
    return next(new ErrorResponse(firstIssue, 400, 'VAL_001'));
  }

  const { status } = parsed.data;
  const feedback = await Feedback.findByIdAndUpdate(
    req.params.id,
    { status },
    { new: true, runValidators: true }
  );

  if (!feedback) {
    return next(new ErrorResponse('Feedback not found', 404, 'FEEDBACK_NOT_FOUND'));
  }

  logger.audit('FEEDBACK_UPDATED', {
    actor: String(req.user.userId || req.user._id),
    resource_id: feedback._id,
    status,
  });

  res.status(200).json({
    success: true,
    data: feedback,
  });
});

/**
 * @desc    Delete feedback
 * @route   DELETE /api/feedback/:id
 * @access  Private/Admin
 */
export const deleteFeedback = asyncHandler(async (req, res, next) => {
  assertValidObjectId(req.params.id);

  const feedback = await Feedback.findByIdAndDelete(req.params.id);

  if (!feedback) {
    return next(new ErrorResponse('Feedback not found', 404, 'FEEDBACK_NOT_FOUND'));
  }

  logger.audit('FEEDBACK_DELETED', {
    actor: String(req.user.userId || req.user._id),
    resource_id: req.params.id,
  });

  res.status(200).json({
    success: true,
    data: {},
  });
});
