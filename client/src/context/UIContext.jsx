/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useState, useCallback, useRef } from 'react';
import { getTasks, deleteTask, clearTasks } from '../api/tasks';
import { getNotifications, markNotificationRead, deleteNotification } from '../api/notifications';
import { useAuth } from '../hooks/useAuth';

export const UIContext = createContext();

export const UIProvider = ({ children }) => {
  const [isGlobalLoading, setIsGlobalLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('');
  const [backgroundTasks, setBackgroundTasks] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const [feedbackContext, setFeedbackContext] = useState(null);
  const timeoutRef = useRef(null);
  const pollIntervalRef = useRef(null);
  const notifPollIntervalRef = useRef(null);
  const { user } = useAuth();

  const fetchTasks = useCallback(async () => {
    if (!user) return;
    try {
      const res = await getTasks();
      if (res.data?.success) {
        setBackgroundTasks(res.data.data);
      }
    } catch (err) {
      console.error('Failed to sync background tasks:', err);
    }
  }, [user]);

  const fetchNotifications = useCallback(async () => {
    if (!user) return;
    try {
      const res = await getNotifications();
      if (res.data?.success) {
        setNotifications(res.data.data);
      }
    } catch (err) {
      console.error('Failed to sync notifications:', err);
    }
  }, [user]);

  const isStaffUser = Boolean(user && user.role !== 'student');

  // Sync on mount or auth change (staff only, slightly deferred so primary portal data wins first)
  React.useEffect(() => {
    if (isStaffUser) {
      const timer = setTimeout(() => {
        fetchTasks();
        fetchNotifications();
      }, 150);
      return () => clearTimeout(timer);
    }
    setBackgroundTasks([]);
    setNotifications([]);
    if (!user) {
      setIsFeedbackOpen(false);
      setFeedbackContext(null);
    }
    return undefined;
  }, [fetchTasks, fetchNotifications, isStaffUser, user]);

  // Polling for active tasks & staff notifications
  React.useEffect(() => {
    const hasActiveTasks = isStaffUser && backgroundTasks.some(t => t.status === 'processing');
    
    if (hasActiveTasks && !pollIntervalRef.current) {
      pollIntervalRef.current = setInterval(fetchTasks, 3000);
    } else if (!hasActiveTasks && pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }

    // Polling for notifications (staff only, less frequent)
    if (isStaffUser && !notifPollIntervalRef.current) {
      notifPollIntervalRef.current = setInterval(fetchNotifications, 15000);
    } else if (!isStaffUser && notifPollIntervalRef.current) {
      clearInterval(notifPollIntervalRef.current);
      notifPollIntervalRef.current = null;
    }

    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
      if (notifPollIntervalRef.current) {
        clearInterval(notifPollIntervalRef.current);
        notifPollIntervalRef.current = null;
      }
    };
  }, [backgroundTasks, fetchTasks, fetchNotifications, isStaffUser, user]);

  const addBackgroundTask = useCallback((task) => {
    // Optimistically add task (will be overwritten by backend sync)
    const newTask = {
      _id: `temp-${Date.now()}`,
      timestamp: new Date().toISOString(),
      status: 'processing',
      progress: 0,
      ...task
    };
    setBackgroundTasks(prev => [newTask, ...prev].slice(0, 50));
    return newTask._id;
  }, []);

  const clearFinishedTasksState = useCallback(async () => {
    try {
      await clearTasks();
      fetchTasks();
    } catch (err) {
      console.error('Clear tasks failed:', err);
    }
  }, [fetchTasks]);

  const removeTaskState = useCallback(async (id) => {
    if (id.startsWith('temp-')) {
      setBackgroundTasks(prev => prev.filter(t => t._id !== id));
      return;
    }
    try {
      await deleteTask(id);
      fetchTasks();
    } catch (err) {
      console.error('Remove task failed:', err);
    }
  }, [fetchTasks]);

  const updateBackgroundTask = useCallback((id, updates) => {
    setBackgroundTasks(prev => prev.map(task => 
      task._id === id ? { ...task, ...updates } : task
    ));
    // If it's a real task id, we just wait for polling or call fetchTasks
  }, []);

  const markNotifRead = useCallback(async (id) => {
    try {
      await markNotificationRead(id);
      fetchNotifications();
    } catch (err) {
      console.error('Mark read failed:', err);
    }
  }, [fetchNotifications]);

  const removeNotificationState = useCallback(async (id) => {
    try {
      await deleteNotification(id);
      fetchNotifications();
    } catch (err) {
      console.error('Delete notification failed:', err);
    }
  }, [fetchNotifications]);

  const showGlobalLoader = useCallback((message = 'Syncing Records...', minDuration = 1500) => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    
    const startTime = Date.now();
    setLoadingMessage(message);
    setIsGlobalLoading(true);

    return () => {
      const elapsed = Date.now() - startTime;
      const remaining = Math.max(0, minDuration - elapsed);

      timeoutRef.current = setTimeout(() => {
        setIsGlobalLoading(false);
      }, remaining);
    };
  }, []);

  const hideGlobalLoader = useCallback(() => {
    setIsGlobalLoading(false);
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
  }, []);

  const openFeedback = useCallback((context = null) => {
    setFeedbackContext(context);
    setIsFeedbackOpen(true);
  }, []);

  const closeFeedback = useCallback(() => {
    setIsFeedbackOpen(false);
    setFeedbackContext(null);
  }, []);

  const toggleFeedback = useCallback(() => {
    setIsFeedbackOpen((prev) => {
      if (prev) setFeedbackContext(null);
      return !prev;
    });
  }, []);

  return (
    <UIContext.Provider value={{ 
      isGlobalLoading, 
      loadingMessage, 
      backgroundTasks,
      notifications,
      addBackgroundTask,
      updateBackgroundTask,
      removeTask: removeTaskState,
      clearFinishedTasks: clearFinishedTasksState,
      markNotificationRead: markNotifRead,
      removeNotification: removeNotificationState,
      refreshTasks: fetchTasks,
      refreshNotifications: fetchNotifications,
      showGlobalLoader, 
      hideGlobalLoader,
      sidebarCollapsed,
      setSidebarCollapsed,
      isFocusMode,
      setIsFocusMode,
      isFeedbackOpen,
      feedbackContext,
      openFeedback,
      closeFeedback,
      toggleFeedback
    }}>
      {children}
    </UIContext.Provider>
  );
};

