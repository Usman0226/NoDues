import mongoose from 'mongoose';

const syncJobSchema = new mongoose.Schema(
  {
    dedupeKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    scope: {
      type: String,
      enum: ['batch', 'class', 'department', 'student', 'faculty', 'subject', 'all'],
      required: true,
      index: true,
    },
    targetId: {
      type: String,
      required: true,
    },
    reason: {
      type: String,
      required: true,
      default: 'MANUAL_SYNC',
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'done', 'failed'],
      default: 'pending',
      index: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    maxAttempts: {
      type: Number,
      default: 5,
    },
    nextRunAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    lastError: {
      type: String,
      default: null,
    },
    lastDurationMs: {
      type: Number,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    meta: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

syncJobSchema.index({ status: 1, nextRunAt: 1 });
syncJobSchema.index({ status: 1, lockedAt: 1 });

const SyncJob = mongoose.model('SyncJob', syncJobSchema);

export default SyncJob;
