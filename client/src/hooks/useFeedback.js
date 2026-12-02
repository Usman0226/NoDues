import { useUI } from './useUI';

export const useFeedback = () => {
  const {
    isFeedbackOpen,
    feedbackContext,
    openFeedback,
    closeFeedback,
    toggleFeedback,
  } = useUI();

  return {
    isFeedbackOpen,
    feedbackContext,
    openFeedback,
    closeFeedback,
    toggleFeedback,
  };
};
