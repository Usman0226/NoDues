import mongoose from 'mongoose';
import EmailOutbox from '../models/EmailOutbox.js';
import logger from '../utils/logger.js';
import { deliverDirect } from './emailService.js';

const LEASE_TIMEOUT_MS = 90_000;
const BASE_RETRY_DELAY_MS = 15_000;
const QUOTA_RETRY_DELAY_MS = 5 * 60 * 1000;
const WORKER_INTERVAL_MS = 20_000;

let workerTimer = null;
let bootTimer = null;
let workerRunning = false;

const computeNextRunAt = (attempts, code) => {
  const exponential = BASE_RETRY_DELAY_MS * Math.pow(2, Math.max(0, attempts - 1));
  const delayMs = code === 'EMAIL_QUOTA_EXHAUSTED' ? Math.max(exponential, QUOTA_RETRY_DELAY_MS) : exponential;
  return new Date(Date.now() + delayMs);
};

const finalizeClaimedJob = async (job, result) => {
  if (result.ok) {
    const updated = await EmailOutbox.findByIdAndUpdate(
      job._id,
      {
        $set: {
          status: 'sent',
          sentAt: new Date(),
          lockedAt: null,
          lastAccountId: result.accountId || null,
          lastProvider: result.provider || null,
          lastLatencyMs: result.latencyMs ?? null,
          lastErrorCode: null,
          lastError: null,
        },
      },
      { returnDocument: 'after' }
    )
      .select('-html')
      .lean();
    return updated;
  }

  const attempts = job.attempts || 1;
  const maxAttempts = job.maxAttempts || 4;
  const exhausted = !result.retryable || attempts >= maxAttempts;

  const updated = await EmailOutbox.findByIdAndUpdate(
    job._id,
    {
      $set: {
        status: exhausted ? 'dead_letter' : 'pending',
        nextRunAt: computeNextRunAt(attempts, result.code),
        lockedAt: null,
        lastAccountId: result.accountId || null,
        lastProvider: result.provider || null,
        lastLatencyMs: result.latencyMs ?? null,
        lastErrorCode: result.code || 'DELIVERY_FAILED',
        lastError: result.error || 'Email delivery retry failed',
      },
    },
    { returnDocument: 'after' }
  )
    .select('-html')
    .lean();

  if (exhausted) {
    logger.error('email_outbox_dead_letter', {
      action: 'email_outbox_dead_letter',
      resource_id: String(job._id),
      to: job.to,
      mailType: job.mailType,
      attempts,
      error_code: result.code || 'DELIVERY_FAILED',
      error: result.error,
    });
  }

  return updated;
};

/**
 * Recovers stale leases and processes due pending EmailOutbox jobs with exponential backoff.
 */
export const processPendingEmailJobs = async ({ limit = 10 } = {}) => {
  if (mongoose.connection.readyState !== 1) {
    return { processed: 0, sent: 0, deadLettered: 0, retried: 0, skipped: true };
  }
  if (workerRunning) {
    return { processed: 0, sent: 0, deadLettered: 0, retried: 0, skipped: true };
  }

  workerRunning = true;
  let processed = 0;
  let sent = 0;
  let deadLettered = 0;
  let retried = 0;

  try {
    const staleThreshold = new Date(Date.now() - LEASE_TIMEOUT_MS);
    await EmailOutbox.updateMany(
      { status: 'processing', lockedAt: { $lt: staleThreshold } },
      { $set: { status: 'pending', lockedAt: null } }
    );

    for (let i = 0; i < limit; i++) {
      const now = new Date();
      const job = await EmailOutbox.findOneAndUpdate(
        { status: 'pending', nextRunAt: { $lte: now } },
        {
          $set: { status: 'processing', lockedAt: now },
          $inc: { attempts: 1 },
        },
        { sort: { nextRunAt: 1 }, returnDocument: 'after' }
      ).lean();

      if (!job) break;
      processed += 1;

      const result = await deliverDirect({
        to: job.to,
        subject: job.subject,
        html: job.html,
        role: job.role || 'system',
        triggeredBy: job.triggeredBy || 'EMAIL_OUTBOX_WORKER',
      });

      const updated = await finalizeClaimedJob(job, result);
      if (updated?.status === 'sent') sent += 1;
      else if (updated?.status === 'dead_letter') deadLettered += 1;
      else retried += 1;
    }
  } catch (err) {
    logger.error('email_outbox_worker_sweep_failed', {
      action: 'email_outbox_worker_sweep',
      error_code: 'SRV_001',
      error: err.message,
    });
  } finally {
    workerRunning = false;
  }

  return { processed, sent, deadLettered, retried };
};

/**
 * Returns outbox counts and safe sanitized queue items (explicitly omitting HTML bodies).
 */
export const getEmailOutboxStatus = async ({ page = 1, limit = 15, status = 'actionable' } = {}) => {
  if (mongoose.connection.readyState !== 1) {
    return {
      counts: { pending: 0, processing: 0, sent: 0, dead_letter: 0, actionable: 0 },
      items: [],
      pagination: { page: 1, limit, total: 0, pages: 1 },
    };
  }

  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 15));

  const filter = {};
  if (status === 'actionable') {
    filter.status = { $in: ['pending', 'processing', 'dead_letter'] };
  } else if (status && status !== 'all') {
    filter.status = status;
  }

  const [countsAgg, items, total] = await Promise.all([
    EmailOutbox.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    EmailOutbox.find(filter)
      .sort({ status: 1, updatedAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .select('-html')
      .lean(),
    EmailOutbox.countDocuments(filter),
  ]);

  const counts = { pending: 0, processing: 0, sent: 0, dead_letter: 0, actionable: 0 };
  for (const row of countsAgg) {
    if (row._id && row._id in counts) {
      counts[row._id] = row.count;
    }
  }
  counts.actionable = counts.pending + counts.processing + counts.dead_letter;

  return {
    counts,
    items,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      pages: Math.max(1, Math.ceil(total / safeLimit)),
    },
  };
};

/**
 * Admin manual retry for a single failed/pending EmailOutbox entry with immediate delivery attempt.
 */
export const retryOutboxJob = async (id, actor = 'ADMIN_RETRY') => {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return { found: false, code: 'VAL_001', error: 'Invalid outbox entry ID' };
  }

  const existing = await EmailOutbox.findById(id).select('-html').lean();
  if (!existing) {
    return { found: false, code: 'DB_002', error: 'Outbox entry not found' };
  }

  if (existing.status === 'sent') {
    return { found: true, alreadySent: true, delivered: true, job: existing };
  }

  const staleThreshold = new Date(Date.now() - LEASE_TIMEOUT_MS);
  const claimed = await EmailOutbox.findOneAndUpdate(
    {
      _id: id,
      $or: [
        { status: { $in: ['pending', 'dead_letter'] } },
        { status: 'processing', lockedAt: { $lt: staleThreshold } },
      ],
    },
    {
      $set: {
        status: 'processing',
        lockedAt: new Date(),
        nextRunAt: new Date(),
      },
      $inc: { attempts: 1 },
    },
    { returnDocument: 'after' }
  ).lean();

  if (!claimed) {
    return {
      found: true,
      inProgress: true,
      delivered: false,
      job: existing,
    };
  }

  // Ensure manually rescued dead-letter messages still get a fresh maxAttempts window if needed
  const effectiveJob =
    existing.status === 'dead_letter'
      ? { ...claimed, maxAttempts: Math.max(claimed.maxAttempts || 4, (claimed.attempts || 1) + 2) }
      : claimed;

  if (effectiveJob.maxAttempts !== claimed.maxAttempts) {
    await EmailOutbox.findByIdAndUpdate(claimed._id, {
      $set: { maxAttempts: effectiveJob.maxAttempts },
    });
  }

  const result = await deliverDirect({
    to: claimed.to,
    subject: claimed.subject,
    html: claimed.html,
    role: claimed.role || 'system',
    triggeredBy: actor,
  });

  const updated = await finalizeClaimedJob(effectiveJob, result);
  return {
    found: true,
    delivered: Boolean(result.ok),
    job: updated,
    code: result.code || null,
    error: result.error || null,
  };
};

/**
 * Resets all dead-letter and pending items for immediate re-delivery and drains the first batch inline.
 */
export const retryAllFailedOutboxJobs = async () => {
  if (mongoose.connection.readyState !== 1) {
    return { resetCount: 0, processed: 0, sent: 0, deadLettered: 0, retried: 0 };
  }

  const now = new Date();
  const resetRes = await EmailOutbox.updateMany(
    { status: { $in: ['dead_letter', 'pending'] } },
    {
      $set: {
        status: 'pending',
        attempts: 0,
        nextRunAt: now,
        lockedAt: null,
        lastError: null,
        lastErrorCode: null,
      },
    }
  );

  const sweep = await processPendingEmailJobs({ limit: 20 });
  return {
    resetCount: resetRes.modifiedCount || 0,
    ...sweep,
  };
};

export const startEmailWorker = () => {
  if (workerTimer || process.env.NODE_ENV === 'test') return;

  bootTimer = setTimeout(() => {
    processPendingEmailJobs().catch((err) =>
      logger.error('email_worker_boot_sweep_error', { error: err.message })
    );
  }, 4000);
  if (typeof bootTimer.unref === 'function') bootTimer.unref();

  workerTimer = setInterval(() => {
    processPendingEmailJobs().catch((err) =>
      logger.error('email_worker_interval_error', { error: err.message })
    );
  }, WORKER_INTERVAL_MS);

  if (typeof workerTimer.unref === 'function') {
    workerTimer.unref();
  }
  logger.info('Email outbox retry worker started (20s interval).');
};

export const stopEmailWorker = () => {
  if (bootTimer) {
    clearTimeout(bootTimer);
    bootTimer = null;
  }
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
};
