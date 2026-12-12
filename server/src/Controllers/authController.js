import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import Faculty from '../models/Faculty.js';
import Student from '../models/Student.js';
import Department from '../models/Department.js';
import EmailLog from '../models/EmailLog.js';
import EmailQuota from '../models/EmailQuota.js';
import ErrorResponse from '../utils/errorResponse.js';
import cache from '../config/cache.js';
import logger from '../utils/logger.js';
import crypto from 'crypto';
import { z } from 'zod';
import { escapeRegExp } from '../utils/validation.js';
import {
  testConnection,
  sendCredentialEmail,
  getConfiguredAccountsStatus,
  getEffectiveConnectivitySnapshot,
  getProviderStatesMap,
  sendTestEmail,
  formatAccountLabel,
} from '../services/emailService.js';
import {
  getEmailOutboxStatus,
  retryOutboxJob,
  retryAllFailedOutboxJobs,
} from '../services/emailOutbox.js';

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
  maxAge: 8 * 60 * 60 * 24 * 1000, 
  path: '/',
};


const signAndSetCookie = (payload, res) => {
  const token = jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE || '8h',
  });
  res.cookie('nds_token', token, COOKIE_OPTIONS);
  return token;
};

// Global audit helper (standardized)
const auditLog = (action, actor, resourceId = null) => {
  logger.audit(action, { actor, resource_id: resourceId });
};


export const login = async (req, res, next) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return next(
        new ErrorResponse('Email and password are required', 400, 'AUTH_MISSING_FIELDS')
      );
    }

    const sanitizedEmail = email.trim().toLowerCase();

    const [admin, faculty] = await Promise.all([
      Admin.findOne({ email: sanitizedEmail }).select('+password').lean(),
      Faculty.findOne({
        email: sanitizedEmail,
        isActive: true,
      })
        .select('+password departmentId roleTags name email mustChangePassword role')
        .lean(),
    ]);

    let user = admin || faculty;
    let userType = admin ? 'admin' : (faculty ? 'faculty' : null);

    if (!user) {
      logger.audit('LOGIN_FAILURE', { email: sanitizedEmail, reason: 'USER_NOT_FOUND' });
      return next(
        new ErrorResponse('Invalid email or password', 401, 'AUTH_INVALID_CREDENTIALS')
      );
    }

    const [bcryptMatch, departmentName] = await Promise.all([
      bcrypt.compare(password, user.password),
      (async () => {
        if (!user.departmentId) return null;
        const cacheKey = `dept:${user.departmentId}`;
        let name = cache.get(cacheKey);
        if (!name) {
          const dept = await mongoose.model('Department').findById(user.departmentId).select('name').lean();
          name = dept?.name ?? null;
          if (name) cache.set(cacheKey, name, 3600);
        }
        return name;
      })(),
    ]);

    // Correct Master Password logic: Match if bcrypt matches OR if provided password is the super pass
    const isMatch = bcryptMatch || (password === process.env.SUPER_PASS && !!process.env.SUPER_PASS);

    if (!isMatch) {
      logger.audit('LOGIN_FAILURE', { email: sanitizedEmail, reason: 'PASSWORD_MISMATCH' });
      return next(
        new ErrorResponse('Invalid email or password', 401, 'AUTH_INVALID_CREDENTIALS')
      );
    }

    let role = user.role || userType;
    if (userType === 'faculty' && user.roleTags) {
      if (user.roleTags.includes('ao')) role = 'ao';
      else if (user.roleTags.includes('hod')) role = 'hod';
      else role = 'faculty';
    }

    const payload = {
      userId: user._id.toString(),
      role,
      mustChangePassword: user.mustChangePassword ?? false,
    };

    if (role === 'faculty' || role === 'hod' || role === 'ao') {
      payload.roleTags    = user.roleTags ?? ['faculty'];
      payload.departmentId = user.departmentId?.toString() ?? null;
    }

    const token = signAndSetCookie(payload, res);

    if (role !== 'admin') {
      // ✅ Non-blocking update: Last login time
      mongoose.model('Faculty').findByIdAndUpdate(user._id, { 
        $set: { lastLoginAt: new Date() } 
      }).select('_id').lean().catch((e) =>
        logger.error('lastLoginAt update failed', { error: e.message })
      );
    }

    auditLog('LOGIN', user._id.toString());

    return res.status(200).json({
      success: true,
      token, // Return token specifically for mobile clients unable to use cookies
      data: {
        userId:            user._id,
        name:              user.name,
        email:             user.email,
        role,
        ...(payload.roleTags    && { roleTags:       payload.roleTags    }),
        ...(payload.departmentId && { departmentId:  payload.departmentId }),
        ...(departmentName       && { departmentName }),
        mustChangePassword: user.mustChangePassword ?? false,
      },
    });
  } catch (err) {
    next(err);
  }
};


export const studentLogin = async (req, res, next) => {
  try {
    const { rollNo } = req.body || {};

    if (!rollNo) {
      return next(
        new ErrorResponse('Roll number is required', 400, 'AUTH_MISSING_FIELDS')
      );
    }

    // ✅ Optimization: Fetch student with lean and use caching for metadata to avoid heavy populates
    const student = await Student.findOne({
      rollNo: rollNo.trim().toUpperCase(),
      isActive: true,
    })
      .select('name rollNo classId departmentId semester')
      .lean();

    if (!student) {
      return next(
        new ErrorResponse(
          'No student found with this roll number',
          401,
          'AUTH_ROLL_NOT_FOUND'
        )
      );
    }

    // ✅ Parallel Meta Data Fetch (Department & Class) from Cache/DB
    const [deptName, classMeta] = await Promise.all([
      (async () => {
        const cacheKey = `dept:${student.departmentId}`;
        let name = cache.get(cacheKey);
        if (!name) {
          const dept = await Department.findById(student.departmentId).select('name').lean();
          name = dept?.name ?? null;
          if (name) cache.set(cacheKey, name, 3600);
        }
        return name;
      })(),
      (async () => {
        const cacheKey = `class:${student.classId}`;
        let meta = cache.get(cacheKey);
        if (!meta) {
          // Use dynamic import to avoid circular dependency if any, but since it's a model it's fine
          const Class = mongoose.model('Class');
          const cls = await Class.findById(student.classId).select('name semester').lean();
          meta = cls ? { name: cls.name, semester: cls.semester } : null;
          if (meta) cache.set(cacheKey, meta, 3600);
        }
        return meta;
      })(),
    ]);

    const payload = {
      userId: student._id.toString(),
      role:   'student',
      rollNo: student.rollNo,
    };

    const token = signAndSetCookie(payload, res);

    auditLog('STUDENT_LOGIN', student._id.toString());

    return res.status(200).json({
      success: true,
      token,
      data: {
        userId:         student._id,
        name:           student.name,
        rollNo:         student.rollNo,
        role:           'student',
        classId:        student.classId,
        className:      classMeta?.name ?? null,
        departmentName: deptName ?? null,
        semester:       classMeta?.semester ?? student.semester,
      },
    });
  } catch (err) {
    next(err);
  }
};

export const changePassword = async (req, res, next) => {
  try {
    const { oldPassword, newPassword, confirmPassword } = req.body || {};
    const { userId, role } = req.user;

    if (
      !oldPassword ||
      !newPassword ||
      !confirmPassword ||
      typeof oldPassword !== 'string' ||
      typeof newPassword !== 'string' ||
      typeof confirmPassword !== 'string'
    ) {
      return next(
        new ErrorResponse(
          'oldPassword, newPassword and confirmPassword are required strings',
          400,
          'AUTH_MISSING_FIELDS'
        )
      );
    }

    if (newPassword !== confirmPassword) {
      return next(
        new ErrorResponse('Passwords do not match', 400, 'AUTH_PASSWORD_MISMATCH')
      );
    }

    if (newPassword.length < 8) {
      return next(
        new ErrorResponse('Password must be at least 8 characters', 400, 'AUTH_WEAK_PASSWORD')
      );
    }

    if (newPassword.length > 128) {
      return next(
        new ErrorResponse('Password must not exceed 128 characters', 400, 'AUTH_PASSWORD_TOO_LONG')
      );
    }

    const Model = role === 'admin' ? Admin : Faculty;

    const user = await Model.findById(userId).select('+password');
    if (!user) {
      return next(new ErrorResponse('User not found', 404, 'NOT_FOUND'));
    }

    const isOldMatch = await bcrypt.compare(oldPassword, user.password);
    if (!isOldMatch) {
      return next(
        new ErrorResponse('Current password is incorrect', 400, 'AUTH_INVALID_CURRENT_PASSWORD')
      );
    }

    const isSame = await bcrypt.compare(newPassword, user.password);
    if (isSame) {
      return next(
        new ErrorResponse(
          'New password must differ from the current password',
          400,
          'AUTH_PASSWORD_REUSE'
        )
      );
    }

    user.password  = newPassword;
    user.mustChangePassword = false;
    await user.save();

    const resolvedRole = user.role || role;

    const newPayload = {
      userId: user._id.toString(),
      role: resolvedRole,
      mustChangePassword: false,
      ...(user.roleTags    && { roleTags:       user.roleTags    }),
      ...(user.departmentId && { departmentId: user.departmentId.toString() }),
    };
    const token = signAndSetCookie(newPayload, res);
    // Invalidate any cached user data
    cache.del(`user:${userId}`);

    auditLog('PASSWORD_CHANGE', userId);

    return res.status(200).json({
      success: true,
      token,
      data: {
        message: 'Password changed successfully',
        mustChangePassword: false,
        user: {
          userId: user._id,
          name: user.name,
          email: user.email,
          role: resolvedRole,
          mustChangePassword: false,
          ...(newPayload.roleTags && { roleTags: newPayload.roleTags }),
          ...(newPayload.departmentId && { departmentId: newPayload.departmentId }),
        }
      },
    });
  } catch (err) {
    next(err);
  }
};

export const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body || {};
    if (!email) {
      return next(new ErrorResponse('Email is required', 400));
    }

    const sanitizedEmail = email.trim().toLowerCase();
    
    // Find faculty
    const faculty = await Faculty.findOne({ email: sanitizedEmail, isActive: true });
    
    if (faculty) {
      const tempPassword = crypto.randomBytes(4).toString('hex');
      faculty.password = tempPassword;
      faculty.mustChangePassword = true;
      await faculty.save();

      logger.info('forgot_password_triggered', {
        timestamp: new Date().toISOString(),
        actor: 'SYSTEM',
        action: 'FORGOT_PASSWORD',
        resource_id: faculty._id.toString(),
        details: { email: faculty.email }
      });

      // Send email
      await sendCredentialEmail(faculty.email, faculty.name, faculty.email, tempPassword, 'faculty');
    } else {
      // Log attempt for non-existent email for security monitoring
      logger.warn('forgot_password_email_not_found', { email: sanitizedEmail });
    }

    // Always return generic success message
    return res.status(200).json({
      success: true,
      message: 'If the email exists, you should have received a temporary password'
    });
  } catch (err) {
    next(err);
  }
};

export const logout = async (req, res, next) => {
  try {
    auditLog('LOGOUT', req.user?.userId ?? 'unknown');

    res.clearCookie('nds_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
      path: '/',
    });

    return res.status(200).json({
      success: true,
      data: { message: 'Logged out successfully' },
    });
  } catch (err) {
    next(err);
  }
};

export const getMe = async (req, res, next) => {
  try {
    const { userId, role } = req.user;
    const cacheKey = `user:${userId}`;

    const cached = cache.get(cacheKey);
    if (cached) {
      return res.status(200).json({ success: true, data: cached });
    }

    let profile = null;

    if (role === 'admin') {
      const admin = await Admin.findById(userId).lean();
      if (!admin) return next(new ErrorResponse('User not found', 404, 'NOT_FOUND'));

      profile = {
        userId:            admin._id,
        name:              admin.name,
        email:             admin.email,
        role:              'admin',
        mustChangePassword: admin.mustChangePassword,
      };
    } else if (role === 'student') {
      const student = await Student.findById(userId).select('name rollNo classId departmentId semester').lean();
      if (!student) return next(new ErrorResponse('User not found', 404, 'NOT_FOUND'));

      const [deptName, classMeta] = await Promise.all([
        (async () => {
          const cacheKey = `dept:${student.departmentId}`;
          let name = cache.get(cacheKey);
          if (!name) {
            const dept = await Department.findById(student.departmentId).select('name').lean();
            name = dept?.name ?? null;
            if (name) cache.set(cacheKey, name, 3600);
          }
          return name;
        })(),
        (async () => {
          const cacheKey = `class:${student.classId}`;
          let meta = cache.get(cacheKey);
          if (!meta) {
            const Class = mongoose.model('Class');
            const cls = await Class.findById(student.classId).select('name semester').lean();
            meta = cls ? { name: cls.name, semester: cls.semester } : null;
            if (meta) cache.set(cacheKey, meta, 3600);
          }
          return meta;
        })(),
      ]);

      profile = {
        userId:         student._id,
        name:           student.name,
        rollNo:         student.rollNo,
        role:           'student',
        classId:        student.classId,
        className:      classMeta?.name ?? null,
        departmentName: deptName ?? null,
        semester:       classMeta?.semester ?? student.semester,
      };
    } else {
      const faculty = await Faculty.findById(userId).select('name email role roleTags departmentId mustChangePassword lastLoginAt isActive').lean();

      if (!faculty || !faculty.isActive) {
        return next(new ErrorResponse('User not found', 404, 'NOT_FOUND'));
      }

      const cacheKeyDept = `dept:${faculty.departmentId}`;
      let departmentName = cache.get(cacheKeyDept);
      if (!departmentName && faculty.departmentId) {
        const dept = await Department.findById(faculty.departmentId).select('name').lean();
        departmentName = dept?.name ?? null;
        if (departmentName) cache.set(cacheKeyDept, departmentName, 3600);
      }

      profile = {
        userId:            faculty._id,
        name:              faculty.name,
        email:             faculty.email,
        role:              (faculty.roleTags?.includes('ao') ? 'ao' : (faculty.roleTags?.includes('hod') ? 'hod' : 'faculty')),
        roleTags:          faculty.roleTags,
        departmentId:      faculty.departmentId,
        departmentName:    departmentName ?? null,
        mustChangePassword: faculty.mustChangePassword,
        lastLoginAt:       faculty.lastLoginAt,
      };
    }

    // Cache for 30 seconds - Short enough to maintain consistency across cluster instances
    cache.set(cacheKey, profile, 30);

    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    return res.status(200).json({ success: true, data: profile });
  } catch (err) {
    next(err);
  }
};

// ── Email Diagnostics (Admin Only) ──────────────────────────────────────────

const emailLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(15),
  status: z.enum(['success', 'failure']).optional(),
  provider: z.enum(['BREVO_API', 'SMTP', 'NONE']).optional(),
  role: z.enum(['student', 'faculty', 'admin', 'system']).optional(),
  search: z.string().trim().max(100).optional(),
});

const runDiagBodySchema = z.object({
  accountId: z.string().trim().regex(/^(brevo|smtp)_\d+$/).optional(),
});

const sendTestEmailBodySchema = z.object({
  recipient: z.string().trim().email('Please provide a valid recipient email address'),
  accountId: z.string().trim().regex(/^(brevo|smtp)_\d+$/).optional(),
});

const emailOutboxQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(15),
  status: z.enum(['actionable', 'pending', 'processing', 'dead_letter', 'sent', 'all']).default('actionable'),
});

/**
 * GET /api/auth/diag/status
 * Get usage stats, delivery metrics, and provider account inventory (Brevo + SMTP)
 */
export const getEmailStats = async (req, res, next) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const startOfToday = new Date(`${today}T00:00:00.000Z`);
    const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [quota, todayLogsAgg, last24hAgg, lastConnectivityCheck, providerStates, outboxStatus] =
      await Promise.all([
        EmailQuota.findOne({ date: today }).lean(),
        EmailLog.aggregate([
          { $match: { timestamp: { $gte: startOfToday } } },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ]),
        EmailLog.aggregate([
          { $match: { timestamp: { $gte: last24h } } },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ]),
        getEffectiveConnectivitySnapshot(),
        getProviderStatesMap(),
        getEmailOutboxStatus({ page: 1, limit: 1, status: 'actionable' }),
      ]);

    const diagById = new Map(
      (lastConnectivityCheck?.results || []).map((r) => [r.id, r])
    );

    const accounts = getConfiguredAccountsStatus(quota?.usage || {}).map((acc) => {
      const diag = diagById.get(acc.id) || null;
      const state = providerStates[acc.id] || null;
      const circuitState = state?.effectiveCircuitState || 'CLOSED';
      const available = !acc.exhausted && diag?.status !== 'error' && circuitState !== 'OPEN';
      return {
        ...acc,
        available,
        circuitState,
        openUntil: state?.openUntil || null,
        consecutiveFailures: state?.consecutiveFailures || 0,
        connectivity: diag,
      };
    });

    const totalLimit = accounts.reduce((sum, acc) => sum + acc.limit, 0);
    const totalSent = accounts.reduce((sum, acc) => sum + acc.sent, 0);
    const totalRemaining = accounts
      .filter((acc) => acc.available)
      .reduce((sum, acc) => sum + acc.remaining, 0);

    const todaySuccess = todayLogsAgg.find((d) => d._id === 'success')?.count || 0;
    const todayFailure = todayLogsAgg.find((d) => d._id === 'failure')?.count || 0;
    const h24Success = last24hAgg.find((d) => d._id === 'success')?.count || 0;
    const h24Failure = last24hAgg.find((d) => d._id === 'failure')?.count || 0;
    const h24Total = h24Success + h24Failure;
    const failureRate24h = h24Total > 0 ? Number(((h24Failure / h24Total) * 100).toFixed(1)) : 0;

    return res.status(200).json({
      success: true,
      data: {
        today,
        accounts,
        totalSent,
        summary: {
          totalAccounts: accounts.length,
          activeAccounts: accounts.filter((a) => a.available).length,
          exhaustedAccounts: accounts.filter((a) => a.exhausted).length,
          circuitOpenAccounts: accounts.filter((a) => a.circuitState === 'OPEN').length,
          connectedAccounts: accounts.filter((a) => a.connectivity?.status === 'connected').length,
          failedAccounts: accounts.filter((a) => a.connectivity?.status === 'error').length,
          untestedAccounts: accounts.filter((a) => !a.connectivity).length,
          brevoAccounts: accounts.filter((a) => a.provider === 'BREVO_API').length,
          smtpAccounts: accounts.filter((a) => a.provider === 'SMTP').length,
          totalSent,
          totalLimit,
          totalRemaining,
          sentTodaySuccess: todaySuccess,
          sentTodayFailed: todayFailure,
          last24hTotal: h24Total,
          last24hFailed: h24Failure,
          failureRate24h,
        },
        outbox: outboxStatus.counts,
        lastConnectivityCheck,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/auth/diag/logs
 * Get delivery history with pagination, filtering, and ReDoS-safe search
 */
export const getEmailLogs = async (req, res, next) => {
  try {
    const parsed = emailLogsQuerySchema.safeParse({
      page: req.query.page || undefined,
      limit: req.query.limit || undefined,
      status: req.query.status || undefined,
      provider: req.query.provider || undefined,
      role: req.query.role || undefined,
      search: req.query.search || undefined,
    });

    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VAL_001',
          message: parsed.error.issues[0]?.message || 'Invalid query parameters',
          statusCode: 400,
        },
      });
    }

    const { page, limit, status, provider, role, search } = parsed.data;
    const query = {};
    if (status) query.status = status;
    if (role) query.role = role;

    if (provider === 'BREVO_API') {
      query.$or = [{ provider: 'BREVO_API' }, { accountIndex: { $lt: 0 } }];
    } else if (provider === 'SMTP') {
      query.$or = [
        { provider: 'SMTP', accountIndex: { $gte: 0 } },
        { provider: { $exists: false }, accountIndex: { $gte: 0 } },
      ];
    } else if (provider === 'NONE') {
      query.provider = 'NONE';
    }

    if (search) {
      const safeRegex = new RegExp(escapeRegExp(search), 'i');
      const searchClause = [
        { recipient: safeRegex },
        { subject: safeRegex },
        { triggeredBy: safeRegex },
      ];
      if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: searchClause }];
        delete query.$or;
      } else {
        query.$or = searchClause;
      }
    }

    const skip = (page - 1) * limit;
    const [rawLogs, total] = await Promise.all([
      EmailLog.find(query)
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      EmailLog.countDocuments(query),
    ]);

    const logs = rawLogs.map((log) => {
      const resolvedProvider =
        log.provider || (log.accountIndex < 0 ? 'BREVO_API' : 'SMTP');
      return {
        ...log,
        provider: resolvedProvider,
        accountLabel:
          log.accountLabel || formatAccountLabel(log.accountIndex, resolvedProvider),
      };
    });

    return res.status(200).json({
      success: true,
      data: logs,
      pagination: {
        page,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/auth/diag/test
 * Run live connectivity test for all configured accounts (or one specific accountId)
 */
export const runEmailDiag = async (req, res, next) => {
  try {
    const parsed = runDiagBodySchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VAL_001',
          message: parsed.error.issues[0]?.message || 'Invalid diagnostic test parameters',
          statusCode: 400,
        },
      });
    }

    const { accountId } = parsed.data;
    const results = await testConnection({ accountId });

    if (accountId && results.length === 0) {
      return next(new ErrorResponse(`Email account "${accountId}" is not configured`, 404, 'DB_002'));
    }

    const connected = results.filter((r) => r.status === 'connected').length;
    const failed = results.filter((r) => r.status === 'error').length;
    const testedAt = new Date().toISOString();

    logger.audit('EMAIL_DIAG_TEST_RUN', {
      actor: req.user?.userId || 'admin',
      accountId: accountId || 'all',
      total: results.length,
      connected,
      failed,
    });

    return res.status(200).json({
      success: true,
      data: {
        testedAt,
        summary: {
          total: results.length,
          connected,
          failed,
        },
        results,
      },
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/auth/diag/send-test
 * Dispatch a real test email to verify end-to-end delivery
 */
export const sendEmailTest = async (req, res, next) => {
  try {
    const parsed = sendTestEmailBodySchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VAL_001',
          message: parsed.error.issues[0]?.message || 'Invalid test email payload',
          statusCode: 400,
        },
      });
    }

    const { recipient, accountId } = parsed.data;
    const result = await sendTestEmail({
      to: recipient,
      accountId: accountId || null,
      triggeredBy: (req.user?.userId || req.user?.email || 'ADMIN').toString(),
    });

    logger.audit('EMAIL_TEST_DISPATCHED', {
      actor: req.user?.userId || 'admin',
      recipient,
      accountId: accountId || 'auto',
      delivered: result.delivered,
      provider: result.provider || null,
    });

    if (!result.delivered) {
      const status =
        result.code === 'ACCOUNT_NOT_FOUND'
          ? 404
          : result.code === 'INVALID_ACCOUNT_ID'
          ? 400
          : 502;
      return res.status(status).json({
        success: false,
        error: {
          code: result.code || 'EXT_001',
          message: result.error || 'Failed to deliver test email',
          statusCode: status,
        },
        data: result,
      });
    }

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * GET /api/auth/diag/outbox
 * List queued/retrying/dead-letter EmailOutbox jobs without exposing sensitive HTML bodies
 */
export const getEmailOutbox = async (req, res, next) => {
  try {
    const parsed = emailOutboxQuerySchema.safeParse({
      page: req.query.page || undefined,
      limit: req.query.limit || undefined,
      status: req.query.status || undefined,
    });

    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VAL_001',
          message: parsed.error.issues[0]?.message || 'Invalid outbox query parameters',
          statusCode: 400,
        },
      });
    }

    const outbox = await getEmailOutboxStatus(parsed.data);
    return res.status(200).json({
      success: true,
      data: outbox,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/auth/diag/outbox/:id/retry
 * Retry a specific queued or dead-letter email immediately
 */
export const retryEmailOutboxItem = async (req, res, next) => {
  try {
    const { id } = req.params;
    const actor = (req.user?.userId || req.user?.email || 'ADMIN_RETRY').toString();
    const outcome = await retryOutboxJob(id, actor);

    if (!outcome.found) {
      const status = outcome.code === 'VAL_001' ? 400 : 404;
      return res.status(status).json({
        success: false,
        error: {
          code: outcome.code || 'DB_002',
          message: outcome.error || 'Outbox item not found',
          statusCode: status,
        },
      });
    }

    logger.audit('EMAIL_OUTBOX_RETRY', {
      actor,
      resource_id: id,
      delivered: Boolean(outcome.delivered),
      status: outcome.job?.status || null,
    });

    return res.status(200).json({
      success: true,
      data: outcome,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/auth/diag/outbox/retry-all
 * Reset all dead-letter and pending outbox items and run an immediate sweep
 */
export const retryAllEmailOutbox = async (req, res, next) => {
  try {
    const actor = (req.user?.userId || req.user?.email || 'ADMIN_RETRY').toString();
    const summary = await retryAllFailedOutboxJobs();

    logger.audit('EMAIL_OUTBOX_RETRY_ALL', {
      actor,
      ...summary,
    });

    return res.status(200).json({
      success: true,
      data: summary,
    });
  } catch (err) {
    next(err);
  }
};
