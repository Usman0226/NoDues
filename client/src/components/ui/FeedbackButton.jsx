import React from 'react';
import { MessageSquarePlus } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useLocation } from 'react-router-dom';
import { useUI } from '../../hooks/useUI';
import { useAuth } from '../../hooks/useAuth';

const HIDDEN_PATHS = new Set(['/login', '/unauthorized']);

const FeedbackButton = () => {
  const { isFeedbackOpen, openFeedback } = useUI();
  const { user } = useAuth();
  const location = useLocation();

  if (!user || user.mustChangePassword || isFeedbackOpen || HIDDEN_PATHS.has(location.pathname)) {
    return null;
  }

  return (
    <AnimatePresence>
      <motion.button
        type="button"
        initial={{ scale: 0, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0, opacity: 0 }}
        whileHover={{ scale: 1.08 }}
        whileTap={{ scale: 0.92 }}
        onClick={() => openFeedback({ source: 'floating_button' })}
        className="fixed bottom-5 right-5 z-40 flex h-12 w-12 sm:h-14 sm:w-14 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg shadow-indigo-900/25 ring-4 ring-white transition-colors hover:bg-indigo-700 md:bottom-8 md:right-8 cursor-pointer"
        title="Share Feedback"
        aria-label="Submit Feedback"
      >
        <MessageSquarePlus size={22} className="sm:w-6 sm:h-6" />
      </motion.button>
    </AnimatePresence>
  );
};

export default FeedbackButton;
