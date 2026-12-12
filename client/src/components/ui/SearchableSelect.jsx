import React, { useState, useMemo, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Search, ChevronDown, Check, X, Loader2 } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';

const SearchableSelect = ({
  options = [],
  value,
  onChange,
  placeholder = 'Select an option...',
  labelKey = 'label',
  subLabelKey = 'subLabel',
  idKey = 'value',
  loading = false,
  disabled = false,
  className = '',
  size = 'md', // 'sm' | 'md'
  variant = 'outline', // 'outline' | 'ghost'
  clearable = true,
  onSearch = null,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchValue, setSearchValue] = useState('');

  // Debounce API search if provided - Only call if searchValue is NOT empty
  useEffect(() => {
    if (!onSearch || !isOpen) return;
    
    if (!searchValue) {
      onSearch(''); // Call with empty string to notify parent to reset, but parent will handle the 'no-call' logic
      return;
    }

    const handler = setTimeout(() => {
      onSearch(searchValue);
    }, 400);
    return () => clearTimeout(handler);
  }, [searchValue, onSearch, isOpen]);
  const [coords, setCoords] = useState({ top: 0, left: 0, width: 0, openUpward: false, listMaxHeight: 240 });
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const dropdownRef = useRef(null);

  // Update viewport-clamped position when opening or on scroll/resize
  const updatePosition = () => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const margin = 8;

    const width = Math.min(Math.max(rect.width, 200), viewportWidth - margin * 2);
    const left = Math.max(margin, Math.min(rect.left, viewportWidth - width - margin));

    const spaceBelow = viewportHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const openUpward = spaceBelow < 240 && spaceAbove > spaceBelow;
    const availableSpace = Math.max(140, openUpward ? spaceAbove : spaceBelow);
    const listMaxHeight = Math.min(240, Math.max(110, availableSpace - 104));

    setCoords({
      top: openUpward ? Math.max(margin, rect.top - Math.min(availableSpace, listMaxHeight + 104) - 4) : rect.bottom + 4,
      left,
      width,
      openUpward,
      listMaxHeight,
    });
  };

  useEffect(() => {
    if (isOpen) {
      updatePosition();
      window.addEventListener('scroll', updatePosition, true);
      window.addEventListener('resize', updatePosition);
    }
    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target) &&
        (!dropdownRef.current || !dropdownRef.current.contains(e.target))
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const selectedOption = useMemo(() => 
    options.find(opt => opt[idKey] === value),
    [options, value, idKey]
  );

  const filteredOptions = useMemo(() => {
    if (onSearch) return options; // Server handles filtering if onSearch is provided
    if (!searchValue) return options;
    const q = searchValue.toLowerCase();
    return options.filter(opt => 
      String(opt[labelKey] || '').toLowerCase().includes(q) ||
      String(opt[subLabelKey] || '').toLowerCase().includes(q)
    );
  }, [options, searchValue, labelKey, subLabelKey, onSearch]);

  const triggerClasses = useMemo(() => {
    const hasCustomRadius = /\brounded-/.test(className);
    const radiusClass = hasCustomRadius ? 'rounded-[inherit]' : 'rounded-xl';
    const base = `w-full flex items-center justify-between transition-all duration-300 ${radiusClass} group`;
    const sizing = size === 'sm' ? 'h-9 px-3 text-xs' : 'h-11 px-4 text-sm';
    
    if (variant === 'ghost') {
      return `${base} ${sizing} border border-transparent bg-transparent hover:bg-zinc-100/50 ${isOpen ? 'bg-zinc-100' : ''}`;
    }
    
    return `${base} ${sizing} border ${disabled ? 'bg-zinc-50 border-zinc-200 opacity-60' : 'bg-white border-zinc-200 hover:border-indigo-300 focus:ring-4 focus:ring-indigo-100'} ${isOpen ? 'border-indigo-500 ring-4 ring-indigo-100' : ''}`;
  }, [size, variant, disabled, isOpen, className]);

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      <div
        ref={triggerRef}
        role="button"
        tabIndex={disabled || loading ? -1 : 0}
        aria-disabled={disabled || loading}
        onClick={() => {
          if (!disabled && !loading) {
            setIsOpen(!isOpen);
          }
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !disabled && !loading) {
            e.preventDefault();
            setIsOpen(!isOpen);
          }
        }}
        className={`${triggerClasses} cursor-pointer select-none`}
      >
        <div className="flex items-center overflow-hidden min-w-0 flex-1">
          {selectedOption ? (
            <span
              className={`${size === 'sm' ? 'text-xs' : 'text-sm'} font-bold truncate w-full ${variant === 'ghost' ? 'text-navy' : 'text-zinc-900 group-hover:text-indigo-600'}`}
              title={selectedOption[subLabelKey] ? `${selectedOption[labelKey]} · ${selectedOption[subLabelKey]}` : selectedOption[labelKey]}
            >
              {selectedOption[labelKey]}
            </span>
          ) : (
            <span className={`${size === 'sm' ? 'text-xs' : 'text-sm'} text-zinc-400 font-medium truncate`}>
              {placeholder}
            </span>
          )}
        </div>
        
        <div className={`flex items-center ml-2 shrink-0 ${size === 'sm' ? 'gap-1' : 'gap-1.5'}`}>
          {loading && <Loader2 size={size === 'sm' ? 12 : 16} className="animate-spin text-indigo-500" />}
          {selectedOption && !disabled && clearable && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onChange?.(null);
                setSearchValue('');
              }}
              className="p-0.5 hover:bg-zinc-100 rounded-full text-zinc-400 hover:text-zinc-600 transition-colors"
            >
              <X size={size === 'sm' ? 12 : 14} />
            </button>
          )}
          <ChevronDown 
            size={size === 'sm' ? 14 : 16} 
            className={`text-zinc-400 transition-transform duration-300 ${isOpen ? 'rotate-180 text-indigo-500' : 'group-hover:text-zinc-600'}`} 
          />
        </div>
      </div>

      {isOpen && createPortal(
        <div
          ref={dropdownRef}
          style={{
            position: 'fixed',
            top: coords.top,
            left: coords.left,
            width: coords.width,
            zIndex: 1100,
          }}
        >
          <AnimatePresence>
            <motion.div
              initial={{ opacity: 0, y: coords.openUpward ? 6 : -6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: coords.openUpward ? 6 : -6, scale: 0.97 }}
              className="bg-white rounded-2xl border border-zinc-200 shadow-[0_20px_50px_rgba(0,0,0,0.18)] overflow-hidden w-full"
            >
              <div className="p-3 border-b border-zinc-100 bg-zinc-50/50">
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    autoFocus
                    type="text"
                    placeholder="Filter lookup..."
                    value={searchValue}
                    onChange={(e) => setSearchValue(e.target.value)}
                    className="w-full pl-9 pr-4 py-2 text-sm rounded-xl border border-zinc-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-300 transition-all font-semibold"
                  />
                </div>
              </div>

              <div
                style={{ maxHeight: coords.listMaxHeight }}
                className="overflow-y-auto p-1 scrollbar-thin scrollbar-thumb-zinc-200 scrollbar-track-transparent"
              >
                {filteredOptions.length === 0 ? (
                  <div className="py-8 text-center">
                    <span className="text-xs font-bold text-zinc-400 uppercase tracking-widest">No results found</span>
                  </div>
                ) : (
                  filteredOptions.map((opt) => (
                    <button
                      key={opt[idKey]}
                      type="button"
                      onClick={() => {
                        onChange?.(opt[idKey]);
                        setIsOpen(false);
                        setSearchValue('');
                      }}
                      className={`
                        w-full flex items-center justify-between px-3 py-2.5 rounded-xl transition-all duration-200 group
                        ${value === opt[idKey] ? 'bg-indigo-50 text-indigo-700' : 'hover:bg-zinc-50 text-zinc-700'}
                      `}
                    >
                      <div className="flex flex-col items-start text-left overflow-hidden">
                        <span className={`text-[13px] font-bold truncate w-full ${value === opt[idKey] ? 'text-indigo-700' : 'text-zinc-900 group-hover:text-indigo-600'}`}>
                          {opt[labelKey]}
                        </span>
                        {opt[subLabelKey] && (
                          <span className="text-[9px] font-black uppercase tracking-widest opacity-60 truncate w-full">
                            {opt[subLabelKey]}
                          </span>
                        )}
                      </div>
                      {value === opt[idKey] && <Check size={14} className="text-indigo-600 shrink-0" />}
                    </button>
                  ))
                )}
              </div>
              
              <div className="p-2 bg-zinc-50 border-t border-zinc-100 flex items-center justify-between">
                 <span className="text-[9px] font-black uppercase tracking-[0.2em] text-zinc-400 px-2">
                   {filteredOptions.length} Results
                 </span>
                 <button 
                   type="button"
                   onClick={() => setIsOpen(false)}
                   className="text-[9px] font-black uppercase tracking-widest text-indigo-600 hover:text-indigo-800 px-2 py-1 transition-colors"
                 >
                   Close
                 </button>
              </div>
            </motion.div>
          </AnimatePresence>
        </div>,
        document.body
      )}
    </div>
  );
};

export default SearchableSelect;
