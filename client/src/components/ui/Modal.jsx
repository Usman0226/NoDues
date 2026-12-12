import React, { useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const Modal = ({ isOpen, onClose, title, children, footer, size = 'sm', preventClose = false, bodyClassName = '', className = '' }) => {
  const sizes = { 
    sm: 'max-w-md', 
    md: 'max-w-lg', 
    lg: 'max-w-2xl', 
    xl: 'max-w-4xl',
    '2xl': 'max-w-5xl',
    '3xl': 'max-w-6xl',
    '4xl': 'max-w-7xl'
  };
  const panelRef = React.useRef(null);
  const titleId = React.useId();
  const titleDomId = title ? `modal-title-${titleId}` : undefined;
  const previousActiveRef = React.useRef(null);

  const getFocusable = useCallback(() => {
    const root = panelRef.current;
    if (!root) return [];
    return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      (el) => el.offsetParent !== null || el.getClientRects().length > 0
    );
  }, []);

  // Effect 1: Handle overflow, previous focus save/restore, and initial form focus
  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    previousActiveRef.current = document.activeElement;

    const t = requestAnimationFrame(() => {
      const list = getFocusable();
      if (list.length) list[0].focus();
    });

    return () => {
      cancelAnimationFrame(t);
      document.documentElement.style.overflow = prevOverflow;
      const prev = previousActiveRef.current;
      if (prev && typeof prev.focus === 'function') {
        try {
          prev.focus();
        } catch {
          /* ignore */
        }
      }
    };
  }, [isOpen, getFocusable]);

  // Effect 2: Handle keydown interactions
  useEffect(() => {
    if (!isOpen) return;

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (!preventClose) {
          e.preventDefault();
          onClose();
        }
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;

      const list = getFocusable();
      if (list.length === 0) return;

      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;

      if (!panelRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
        return;
      }

      if (e.shiftKey) {
        if (active === first) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, onClose, getFocusable, preventClose]);

  if (!isOpen) return null;

  const handleBackdropClick = () => {
    if (!preventClose && onClose) {
      onClose();
    }
  };

  const hasExplicitOverflow = /(?:^|\s)overflow-(?:hidden|y-auto|y-scroll)\b/.test(bodyClassName);

  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center p-2 sm:p-4">
      <div 
        className={`absolute inset-0 bg-slate-950/${preventClose ? '95' : '60'} backdrop-blur-${preventClose ? 'md' : 'sm'} transition-all duration-300`} 
        onClick={handleBackdropClick} 
        aria-hidden 
      />
      <div
        ref={panelRef}
        className={`relative w-full ${sizes[size] || size} ${size === '4xl' ? 'max-h-[92dvh] lg:h-[88dvh] lg:max-h-[860px] lg:min-h-[520px]' : 'max-h-[92dvh]'} flex flex-col overflow-hidden rounded-2xl border border-indigo-100 bg-white shadow-[0_24px_80px_rgba(30,41,59,0.22)] ${preventClose ? 'scale-100' : 'fade-up'} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleDomId}
      >
        {title && (
          <div className="flex-shrink-0 flex items-center justify-between gap-2 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-zinc-200 bg-gradient-to-r from-white to-indigo-50/40">
            <h3 id={titleDomId} className="text-base sm:text-lg font-black tracking-tight text-navy min-w-0 truncate">
              {title}
            </h3>
            {!preventClose && (
              <button
                type="button"
                onClick={onClose}
                className="min-h-10 min-w-10 shrink-0 inline-flex items-center justify-center rounded-full hover:bg-zinc-100 transition-colors text-zinc-500 hover:text-zinc-900 sm:min-h-0 sm:min-w-0 sm:p-2"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            )}
          </div>
        )}
        <div className={`flex-1 min-h-0 ${hasExplicitOverflow ? '' : 'overflow-y-auto overflow-x-hidden'} ${bodyClassName.includes('p-') ? '' : 'p-4 sm:p-5 lg:p-6'} ${bodyClassName}`}>
          {children}
        </div>
        {footer && (
          <div className="flex-shrink-0 border-t border-zinc-100 bg-slate-50/50 p-3.5 sm:px-6 sm:py-4 lg:px-8">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
};

export default Modal;

