import React, { useState, useEffect, useRef } from 'react';
import { Star, Send, CheckCircle2 } from 'lucide-react';
import { motion } from 'framer-motion';
import { useAuth } from '../../hooks/useAuth';
import { useApi } from '../../hooks/useApi';
import { submitFeedback } from '../../api/feedback';
import Button from '../ui/Button';
import { toast } from 'react-hot-toast';

const MAX_DESCRIPTION_LENGTH = 1000;
const RATING_LABELS = {
  1: 'Needs Work',
  2: 'Fair',
  3: 'Good',
  4: 'Very Good',
  5: 'Excellent',
};

const FeedbackForm = ({ onSuccess, onCancel, onSubmittingChange, context = null }) => {
  const { user } = useAuth();
  const [rating, setRating] = useState(() => context?.defaultRating || 0);
  const [hoverRating, setHoverRating] = useState(0);
  const [description, setDescription] = useState('');
  const [formError, setFormError] = useState('');
  const [isSuccess, setIsSuccess] = useState(false);
  const autoCloseTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (autoCloseTimerRef.current) {
        clearTimeout(autoCloseTimerRef.current);
        autoCloseTimerRef.current = null;
      }
    };
  }, []);

  const { loading, request } = useApi(submitFeedback, {
    immediate: false,
    silent: true,
    onSuccess: () => {
      try {
        if (user?.userId || user?._id) {
          localStorage.setItem(`nds_feedback_last_prompt_${user.userId || user._id}`, String(Date.now()));
        }
      } catch {
        // Ignore storage errors in private browsing
      }
      setIsSuccess(true);
      autoCloseTimerRef.current = setTimeout(() => {
        autoCloseTimerRef.current = null;
        onSuccess?.();
      }, 2000);
    },
    onError: (err) => {
      const msg = err?.message || 'Unable to submit feedback right now';
      setFormError(msg);
      toast.error(msg);
    },
  });

  useEffect(() => {
    onSubmittingChange?.(loading);
    return () => onSubmittingChange?.(false);
  }, [loading, onSubmittingChange]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (loading || isSuccess) return;

    const trimmed = description.trim();
    if (rating < 1 || rating > 5) {
      setFormError('Please select a star rating');
      toast.error('Please select a rating');
      return;
    }
    if (!trimmed) {
      setFormError('Please share a brief description');
      toast.error('Please provide some details');
      return;
    }
    if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
      setFormError(`Description cannot exceed ${MAX_DESCRIPTION_LENGTH} characters`);
      return;
    }

    setFormError('');
    request({
      rating,
      description: trimmed,
      page: window.location.pathname || '/',
      userAgent: navigator.userAgent,
    });
  };

  const getRoleMessage = () => {
    if (context?.promptText) return context.promptText;
    if (user?.role === 'student') {
      return 'Help us improve your clearance experience.';
    }
    return 'Help us optimize the platform to provide you a better experience.';
  };

  const activeRatingDisplay = hoverRating || rating;

  if (isSuccess) {
    return (
      <motion.div
        initial={{ opacity: 0, scale: 0.94 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ type: 'spring', stiffness: 320, damping: 24 }}
        className="flex flex-col items-center justify-center py-10 text-center"
      >
        <motion.div
          initial={{ scale: 0, rotate: -20 }}
          animate={{ scale: 1, rotate: 0 }}
          transition={{ type: 'spring', stiffness: 380, damping: 20, delay: 0.05 }}
          className="mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 shadow-sm"
        >
          <CheckCircle2 size={40} />
        </motion.div>
        <h3 className="text-2xl font-bold text-slate-900">Thank You!</h3>
        <p className="mt-2 text-sm text-slate-500 max-w-xs leading-relaxed">
          Your feedback has been recorded. We&apos;re working hard to make NoDues better for you.
        </p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-6"
          onClick={() => {
            if (autoCloseTimerRef.current) {
              clearTimeout(autoCloseTimerRef.current);
              autoCloseTimerRef.current = null;
            }
            onSuccess?.();
          }}
        >
          Done
        </Button>
      </motion.div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6" noValidate>
      <div className="text-center">
        <p className="text-slate-500 text-sm font-medium">{getRoleMessage()}</p>
      </div>

      {/* Star Rating */}
      <div className="flex flex-col items-center gap-2">
        <label className="text-sm font-semibold text-slate-700">Overall Rating</label>
        <div className="flex gap-2" role="radiogroup" aria-label="Overall rating">
          {[1, 2, 3, 4, 5].map((star) => (
            <motion.button
              key={star}
              type="button"
              whileHover={{ scale: 1.15 }}
              whileTap={{ scale: 0.9 }}
              onClick={() => {
                setRating(star);
                if (formError) setFormError('');
              }}
              onMouseEnter={() => setHoverRating(star)}
              onMouseLeave={() => setHoverRating(0)}
              disabled={loading}
              aria-label={`Rate ${star} out of 5 stars (${RATING_LABELS[star]})`}
              aria-pressed={rating === star}
              className="p-1 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer disabled:opacity-50"
            >
              <Star
                size={32}
                className={`transition-colors ${
                  star <= activeRatingDisplay
                    ? 'fill-amber-400 text-amber-400'
                    : 'text-slate-200'
                }`}
              />
            </motion.button>
          ))}
        </div>
        <span className="h-4 text-xs font-semibold text-indigo-600">
          {activeRatingDisplay ? RATING_LABELS[activeRatingDisplay] : ''}
        </span>
      </div>

      {/* Description */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label htmlFor="feedback-description" className="text-sm font-semibold text-slate-700">
            Tell us more
          </label>
          <span
            className={`text-[11px] font-semibold ${
              description.length > MAX_DESCRIPTION_LENGTH * 0.9 ? 'text-amber-600' : 'text-slate-400'
            }`}
          >
            {description.length} / {MAX_DESCRIPTION_LENGTH}
          </span>
        </div>
        <textarea
          id="feedback-description"
          rows={4}
          maxLength={MAX_DESCRIPTION_LENGTH}
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            if (formError) setFormError('');
          }}
          placeholder="What worked well, or what can we improve?"
          className="w-full rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:bg-white focus:ring-4 focus:ring-indigo-500/10 transition-all outline-none resize-none"
          disabled={loading}
        />
        {formError && (
          <p className="text-xs font-semibold text-red-600" role="alert">
            {formError}
          </p>
        )}
      </div>

      <div className="flex gap-3">
        <Button
          type="button"
          variant="ghost"
          className="flex-1"
          onClick={onCancel}
          disabled={loading}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          className="flex-1"
          loading={loading}
          disabled={loading}
          icon={<Send size={16} />}
        >
          Submit
        </Button>
      </div>
    </form>
  );
};

export default FeedbackForm;
