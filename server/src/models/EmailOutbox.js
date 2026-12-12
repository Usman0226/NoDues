import mongoose from 'mongoose';

const emailOutboxSchema = new mongoose.Schema(
  {
    dedupeKey: {
      type: String,
      default: undefined,
    },
    to: {
      type: String,
      required: true,
      trim: true,
    },
    subject: {
      type: String,
      required: true,
      trim: true,
    },
    html: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      enum: ['student', 'faculty', 'admin', 'system'],
      default: 'system',
    },
    mailType: {
      type: String,
      enum: ['credential', 'feedback', 'diagnostic', 'generic'],
      default: 'generic',
    },
    triggeredBy: {
      type: String,
      default: 'SYSTEM',
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'sent', 'dead_letter'],
      default: 'pending',
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 4,
      min: 1,
    },
    nextRunAt: {
      type: Date,
      default: Date.now,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    sentAt: {
      type: Date,
      default: null,
    },
    lastAccountId: {
      type: String,
      default: null,
    },
    lastProvider: {
      type: String,
      default: null,
    },
    lastErrorCode: {
      type: String,
      default: null,
    },
    lastError: {
      type: String,
      default: null,
    },
    lastLatencyMs: {
      type: Number,
      default: null,
    },
  },
  { timestamps: true }
);

emailOutboxSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });
emailOutboxSchema.index({ status: 1, nextRunAt: 1 });
emailOutboxSchema.index({ createdAt: -1 });
// Auto-purge delivered HTML payloads after 30 days; compact EmailLog preserves long-term history
emailOutboxSchema.index({ sentAt: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });

const EmailOutbox = mongoose.model('EmailOutbox', emailOutboxSchema);
export default EmailOutbox;
