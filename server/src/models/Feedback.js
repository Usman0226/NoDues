import mongoose from 'mongoose';

const feedbackSchema = new mongoose.Schema({
  rating: {
    type: Number,
    required: [true, 'Please provide a rating'],
    min: [1, 'Rating must be at least 1'],
    max: [5, 'Rating cannot exceed 5'],
    validate: {
      validator: Number.isInteger,
      message: 'Rating must be a whole number between 1 and 5'
    }
  },
  description: {
    type: String,
    required: [true, 'Please provide feedback description'],
    trim: true,
    minlength: [1, 'Description cannot be empty'],
    maxLength: [1000, 'Description cannot exceed 1000 characters']
  },
  submittedBy: {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: 'submittedBy.roleModel',
      required: true
    },
    roleModel: {
      type: String,
      required: true,
      enum: ['Student', 'Faculty', 'Admin']
    },
    name: { type: String, trim: true },
    role: String, // student, faculty, hod, ao, admin (lowercase for logic)
    identifier: { type: String, trim: true } // RollNo or Email
  },
  page: {
    type: String,
    required: [true, 'Page path is required'],
    trim: true,
    maxLength: [255, 'Page path cannot exceed 255 characters']
  },
  userAgent: {
    type: String,
    maxLength: [500, 'User agent cannot exceed 500 characters']
  },
  status: {
    type: String,
    enum: ['open', 'in-review', 'closed'],
    default: 'open'
  }
}, {
  timestamps: true
});

feedbackSchema.index({ createdAt: -1 });
feedbackSchema.index({ status: 1, createdAt: -1 });
feedbackSchema.index({ rating: 1, createdAt: -1 });
feedbackSchema.index({ status: 1, rating: 1, createdAt: -1 });
feedbackSchema.index({ 'submittedBy.user': 1 });

const Feedback = mongoose.model('Feedback', feedbackSchema);

export default Feedback;
