import { useEffect, useCallback, useMemo } from 'react';
import { useUI } from './useUI';

const DEFAULT_SCROLL_THRESHOLD = 60;
const VIEWPORT_ID = 'main-content-viewport';

/**
 * Enables distraction-free focus mode on dense workspace pages:
 * collapses the sidebar and shrinks the page header when scrolling
 * or hovering over the main content area, resetting cleanly on unmount.
 */
export const useFocusMode = (scrollThreshold = DEFAULT_SCROLL_THRESHOLD) => {
  const { setIsFocusMode, setSidebarCollapsed } = useUI();

  useEffect(() => {
    const handleScroll = (e) => {
      const scrollY = e.target.scrollTop;
      if (scrollY > scrollThreshold) {
        setIsFocusMode(true);
        setSidebarCollapsed(true);
      } else {
        setIsFocusMode(false);
      }
    };

    const mainContent = document.getElementById(VIEWPORT_ID);
    if (mainContent) {
      mainContent.addEventListener('scroll', handleScroll, { passive: true });
      if (mainContent.scrollTop > scrollThreshold) {
        setIsFocusMode(true);
        setSidebarCollapsed(true);
      }
    }

    return () => {
      if (mainContent) {
        mainContent.removeEventListener('scroll', handleScroll);
      }
      setIsFocusMode(false);
      setSidebarCollapsed(false);
    };
  }, [setIsFocusMode, setSidebarCollapsed, scrollThreshold]);

  const onMouseEnter = useCallback(() => {
    setIsFocusMode(true);
    setSidebarCollapsed(true);
  }, [setIsFocusMode, setSidebarCollapsed]);

  const onMouseLeave = useCallback(() => {
    const mainContent = document.getElementById(VIEWPORT_ID);
    if (!mainContent || mainContent.scrollTop <= scrollThreshold) {
      setIsFocusMode(false);
    }
  }, [setIsFocusMode, scrollThreshold]);

  return useMemo(() => ({ onMouseEnter, onMouseLeave }), [onMouseEnter, onMouseLeave]);
};
