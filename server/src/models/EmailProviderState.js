import mongoose from 'mongoose';

const emailProviderStateSchema = new mongoose.Schema(
  {
    accountId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    provider: {
      type: String,
      enum: ['BREVO_API', 'SMTP'],
      required: true,
    },
    circuitState: {
      type: String,
      enum: ['CLOSED', 'OPEN', 'HALF_OPEN'],
      default: 'CLOSED',
      index: true,
    },
    consecutiveFailures: {
      type: Number,
      default: 0,
      min: 0,
    },
    openUntil: {
      type: Date,
      default: null,
    },
    lastStatus: {
      type: String,
      enum: ['connected', 'error', 'untested'],
      default: 'untested',
    },
    lastCheckedAt: {
      type: Date,
      default: null,
    },
    lastLatencyMs: {
      type: Number,
      default: null,
    },
    lastErrorCode: {
      type: String,
      default: null,
    },
    lastErrorMessage: {
      type: String,
      default: null,
    },
    plan: {
      type: String,
      default: null,
    },
    credits: {
      type: Number,
      default: null,
    },
    user: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

const EmailProviderState = mongoose.model('EmailProviderState', emailProviderStateSchema);
export default EmailProviderState;
