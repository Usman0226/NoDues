import React from 'react';
import Modal from './Modal';
import Button from './Button';
import { AlertCircle, AlertTriangle } from 'lucide-react';

const ConfirmModal = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  description,
  confirmText = 'Confirm',
  isDestructive = false,
  loading = false,
  error = '',
}) => {
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="" preventClose={loading}>
      <div className="flex flex-col items-center text-center px-2 sm:px-4 pb-2 sm:pb-4">
        <div className={`p-4 rounded-full mb-5 ${isDestructive ? 'bg-red-50 text-red-500' : 'bg-amber-50 text-amber-500'}`}>
          <AlertCircle size={32} />
        </div>
        <h3 className="text-lg sm:text-xl font-black text-zinc-900 tracking-tight mb-2">{title}</h3>
        <p className="text-xs sm:text-sm text-zinc-500 font-semibold mb-6 max-w-sm leading-relaxed">{description}</p>

        {error && (
          <div
            role="alert"
            className="w-full mb-5 p-3 rounded-xl bg-red-50 border border-red-200 text-left flex items-start gap-2 text-xs font-semibold text-red-700"
          >
            <AlertTriangle size={15} className="shrink-0 mt-0.5 text-red-500" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row justify-center w-full gap-2.5 sm:gap-3 pt-4 border-t border-zinc-100">
          <Button type="button" variant="ghost" onClick={onClose} disabled={loading} className="w-full sm:flex-1">
            Cancel
          </Button>
          <Button
            type="button"
            variant={isDestructive ? 'danger' : 'primary'}
            onClick={onConfirm}
            loading={loading}
            className="w-full sm:flex-1"
          >
            {error ? 'Try Again' : confirmText}
          </Button>
        </div>
      </div>
    </Modal>
  );
};

export default ConfirmModal;
