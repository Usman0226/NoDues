import React, { useState } from 'react';
import Modal from '../ui/Modal';
import FeedbackForm from './FeedbackForm';

const FeedbackModal = ({ isOpen, onClose, context = null }) => {
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleClose = () => {
    if (isSubmitting) return;
    onClose?.();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Share your thoughts"
      size="md"
      preventClose={isSubmitting}
    >
      <FeedbackForm
        context={context}
        onSubmittingChange={setIsSubmitting}
        onSuccess={onClose}
        onCancel={handleClose}
      />
    </Modal>
  );
};

export default FeedbackModal;