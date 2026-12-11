import mongoose from 'mongoose';

const emailLogSchema = new mongoose.Schema({
  recipient: {
    type: String,
    required: true,
    index: true
  },
  subject: {
    type: String,
    required: true
  },
  role: {
    type: String,
    enum: ['student', 'faculty', 'admin', 'system'],
    default: 'system'
  },
  status: {
    type: String,
    enum: ['success', 'failure'],
    required: true,
    index: true
  },
  error: {
    message: String,
    code: String,
    stack: String
  },
  accountIndex: {
    type: Number,
    required: true
  },
  provider: {
    type: String,
    enum: ['BREVO_API', 'SMTP', 'NONE'],
    default: 'SMTP',
    index: true
  },
  accountLabel: {
    type: String,
    default: null
  },
  latencyMs: {
    type: Number,
    default: null
  },
  timestamp: {
    type: Date,
    default: Date.now,
    index: true
  },
  triggeredBy: {
    type: String,
    default: 'SYSTEM'
  }
}, {
  timestamps: true
});

// Index for date-based lookups (quota calculation)
// redundant: already indexed in field definition

const EmailLog = mongoose.model('EmailLog', emailLogSchema);

export default EmailLog;
