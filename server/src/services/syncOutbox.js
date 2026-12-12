import SyncJob from '../models/SyncJob.js';
import logger from '../utils/logger.js';
import {
  reconcileBatch,
  reconcileClassActiveBatch,
  reconcileDepartmentActiveBatches,
  reconcileStudentActiveBatches,
  reconcileAllActiveBatches,
  syncFacultyRename,
  syncSubjectMetadataUpdate,
} from '../utils/batchSync.js';

const LEASE_TIMEOUT_MS = 60_000;
const BASE_RETRY_DELAY_MS = 5_000;
const WORKER_INTERVAL_MS = 30_000;

let workerTimer = null;
let workerRunning = false;

const executeJob = async (job) => {
  const { scope, targetId, reason, payload = {} } = job;
  switch (scope) {
    case 'batch':
      return reconcileBatch(targetId, { reason });
    case 'class':
      return reconcileClassActiveBatch(targetId, { reason });
    case 'department':
      return reconcileDepartmentActiveBatches(targetId, { reason });
    case 'student':
      return reconcileStudentActiveBatches(targetId, { reason });
    case 'faculty':
      return syncFacultyRename(targetId, payload?.name);
    case 'subject':
      return syncSubjectMetadataUpdate(targetId, payload || {});
    case 'all':
      return reconcileAllActiveBatches({
        departmentId: payload?.departmentId || null,
        reason,
      });
    default:
      throw new Error(`Unsupported SyncJob scope: ${scope}`);
  }
};

const markJobSuccess = async (jobId, meta, durationMs) => {
  await SyncJob.findByIdAndUpdate(jobId, {
    $set: {
      status: 'done',
      lockedAt: null,
      lastError: null,
      lastDurationMs: durationMs,
      completedAt: new Date(),
      meta: meta || null,
    },
  });
};

const markJobFailure = async (job, err, durationMs) => {
  const nextAttempts = (job.attempts || 0) + 1;
  const maxAttempts = job.maxAttempts || 5;
  const exhausted = nextAttempts >= maxAttempts;
  const delayMs = BASE_RETRY_DELAY_MS * Math.pow(2, Math.max(0, nextAttempts - 1));

  await SyncJob.findByIdAndUpdate(job._id, {
    $set: {
      status: exhausted ? 'failed' : 'pending',
      attempts: nextAttempts,
      nextRunAt: new Date(Date.now() + delayMs),
      lockedAt: null,
      lastError: err?.message || 'Unknown sync error',
      lastDurationMs: durationMs,
    },
  });

  logger.error('sync_outbox_job_failed', {
    dedupeKey: job.dedupeKey,
    scope: job.scope,
    targetId: job.targetId,
    reason: job.reason,
    attempts: nextAttempts,
    exhausted,
    error: err?.message,
  });
};

/**
 * Enqueues an idempotent active-batch sync job into the MongoDB SyncJob outbox
 * and optionally executes it inline for immediate read-your-writes consistency.
 * If inline execution fails transiently, the job stays queued for background retry.
 */
export const enqueueAndRunSync = async ({
  scope,
  targetId,
  reason = 'MUTATION_SYNC',
  payload = {},
  inline = true,
}) => {
  const normalizedTarget = targetId ? String(targetId) : 'all';
  const dedupeKey = `${scope}:${normalizedTarget}`;
  const now = new Date();

  let job;
  try {
    job = await SyncJob.findOneAndUpdate(
      { dedupeKey },
      {
        $set: {
          scope,
          targetId: normalizedTarget,
          reason,
          payload,
          status: 'pending',
          attempts: 0,
          nextRunAt: now,
          lockedAt: null,
          lastError: null,
        },
      },
      { upsert: true, returnDocument: 'after' }
    );
  } catch (err) {
    logger.error('sync_outbox_enqueue_failed', {
      dedupeKey,
      reason,
      error: err.message,
    });
    return null;
  }

  if (!inline) {
    return { queued: true, dedupeKey };
  }

  // Acquire atomic lease to execute inline
  const claimed = await SyncJob.findOneAndUpdate(
    { _id: job._id, status: 'pending' },
    { $set: { status: 'processing', lockedAt: new Date() } },
    { returnDocument: 'after' }
  );

  if (!claimed) {
    return { queued: true, dedupeKey, inProgressElsewhere: true };
  }

  const startedAt = Date.now();
  try {
    const result = await executeJob(claimed);
    const durationMs = Date.now() - startedAt;
    await markJobSuccess(claimed._id, result, durationMs);
    return result;
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    await markJobFailure(claimed, err, durationMs);
    return null;
  }
};

/**
 * Recovers stale leases and processes due pending SyncJobs.
 * Safe for concurrent execution across multiple Render/Azure instances.
 */
export const processPendingSyncJobs = async ({ limit = 10 } = {}) => {
  if (workerRunning) return { processed: 0, skipped: true };
  workerRunning = true;

  let processed = 0;
  let failed = 0;

  try {
    const staleThreshold = new Date(Date.now() - LEASE_TIMEOUT_MS);
    await SyncJob.updateMany(
      { status: 'processing', lockedAt: { $lt: staleThreshold } },
      { $set: { status: 'pending', lockedAt: null } }
    );

    for (let i = 0; i < limit; i++) {
      const now = new Date();
      const job = await SyncJob.findOneAndUpdate(
        { status: 'pending', nextRunAt: { $lte: now } },
        { $set: { status: 'processing', lockedAt: now } },
        { sort: { nextRunAt: 1 }, returnDocument: 'after' }
      );

      if (!job) break;

      const startedAt = Date.now();
      try {
        const result = await executeJob(job);
        await markJobSuccess(job._id, result, Date.now() - startedAt);
        processed++;
      } catch (err) {
        await markJobFailure(job, err, Date.now() - startedAt);
        failed++;
      }
    }
  } catch (err) {
    logger.error('sync_outbox_worker_sweep_failed', { error: err.message });
  } finally {
    workerRunning = false;
  }

  return { processed, failed };
};

export const getSyncOutboxStatus = async () => {
  const [countsAgg, recentJobs] = await Promise.all([
    SyncJob.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    SyncJob.find()
      .sort({ updatedAt: -1 })
      .limit(10)
      .select('dedupeKey scope targetId reason status attempts lastError lastDurationMs completedAt updatedAt meta')
      .lean(),
  ]);

  const counts = { pending: 0, processing: 0, done: 0, failed: 0 };
  for (const row of countsAgg) {
    if (row._id && row._id in counts) counts[row._id] = row.count;
  }

  return { counts, recentJobs };
};

export const startSyncWorker = () => {
  if (workerTimer || process.env.NODE_ENV === 'test') return;

  // Run an initial recovery sweep shortly after boot (catches jobs interrupted by deploy/restart)
  const bootTimer = setTimeout(() => {
    processPendingSyncJobs().catch((err) =>
      logger.error('sync_worker_boot_sweep_error', { error: err.message })
    );
  }, 3000);
  if (typeof bootTimer.unref === 'function') bootTimer.unref();

  workerTimer = setInterval(() => {
    processPendingSyncJobs().catch((err) =>
      logger.error('sync_worker_interval_error', { error: err.message })
    );
  }, WORKER_INTERVAL_MS);

  if (typeof workerTimer.unref === 'function') {
    workerTimer.unref();
  }
  logger.info('Active batch sync outbox worker started (30s interval).');
};

export const stopSyncWorker = () => {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
};
