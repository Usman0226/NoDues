import React, { useState, useCallback, useMemo, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import PageWrapper from '../../components/layout/PageWrapper';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Table from '../../components/ui/Table';
import { DUE_TYPES } from '../../utils/constants';
import { useApi } from '../../hooks/useApi';
import useSSE from '../../hooks/useSSE';
import { useAuth } from '../../hooks/useAuth';
import { 
  getPendingApprovals, 
  approveRecord, 
  updateApproval,
  bulkApproveRecords 
} from '../../api/approvals';
import { getSSEConnectUrl } from '../../api/sse';
import { getMyBatches } from '../../api/faculty';
import Modal from '../../components/ui/Modal';
import SearchableSelect from '../../components/ui/SearchableSelect';
import BackHeader from '../../components/ui/BackHeader';
import {
  Check,
  X,
  RefreshCw,
  AlertTriangle,
  Edit2,
  Clock,
  Loader2,
  Settings2,
  Eye,
  FileText,
  UserCheck,
  ExternalLink,
  PlaneTakeoff,
  Filter,
  Lock
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import { useUI } from '../../hooks/useUI';
import { useFocusMode } from '../../hooks/useFocusMode';
import { motion, AnimatePresence } from 'framer-motion';
import GuidedTour from '../../components/ui/GuidedTour';
import { Sparkles, Layers, CheckCircle2 } from 'lucide-react';

const container = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: {
      staggerChildren: 0.1
    }
  }
};

const item = {
  hidden: { y: 20, opacity: 0 },
  show: { y: 0, opacity: 1 }
};

const FILTERS = ['all', 'pending', 'approved', 'due_marked'];



const getApprovalLabel = (item) => {
  if (item.approvalType === 'classTeacher') return 'Class Teacher';
  if (item.approvalType === 'mentor') return 'Mentor Approval';
  if (item.approvalType === 'coCurricular') return item.itemTypeName || 'Co-Curricular';
  const code = item.subjectCode || null;
  return item.subjectName
    ? `${item.subjectName}${code ? ` (${code})` : ''}`
    : '—';
};

const DueModalContent = ({ item, onClose, onSubmit, loading }) => {
  const [dueType, setDueType] = useState('');
  const [remarks, setRemarks] = useState('');
  const [submitError, setSubmitError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!dueType) {
      const msg = 'Please select a deficiency category.';
      setSubmitError(msg);
      toast.error(msg);
      return;
    }
    if (!remarks.trim()) {
      const msg = 'Please enter specific remarks explaining the deficiency.';
      setSubmitError(msg);
      toast.error(msg);
      return;
    }
    setSubmitError('');
    try {
      await onSubmit({ dueType, remarks: remarks.trim() });
    } catch (err) {
      setSubmitError(err?.message || 'Failed to flag deficiency. Please try again.');
    }
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      <div>
        <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground/60 mb-2">Student</p>
        <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-100">
           <p className="text-sm font-black text-zinc-900">{item.studentRollNo} · {item.studentName}</p>
           <p className="text-[10px] font-bold text-indigo-600 uppercase tracking-widest mt-1">{getApprovalLabel(item)}</p>
        </div>
      </div>

      {submitError && (
        <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700">
          {submitError}
        </div>
      )}

      <div className="space-y-4">
        <div>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-900 mb-2 block">Due Category <span className="text-red-500">*</span></label>
          <SearchableSelect 
            options={DUE_TYPES.map(type => ({
              value: type.value,
              label: type.label,
              subLabel: 'Category'
            }))}
            value={dueType}
            onChange={(val) => { setDueType(val); if (submitError) setSubmitError(''); }}
            placeholder="Select Category"
          />
        </div>

        <div>
          <label className="text-[10px] font-black uppercase tracking-widest text-zinc-900 mb-2 block">Specific Remarks <span className="text-red-500">*</span></label>
          <textarea 
            value={remarks}
            onChange={(e) => { setRemarks(e.target.value); if (submitError) setSubmitError(''); }}
            required
            rows={4}
            placeholder="Explain why the clearance is blocked (e.g., 'Internal exams fee pending', 'Lab equipment damaged')"
            className="w-full bg-white border border-zinc-200 text-sm font-medium text-zinc-900 px-4 py-3 rounded-xl outline-none focus:ring-2 focus:ring-red-100 transition-all resize-none"
          />
        </div>
      </div>

      <div className="flex flex-col-reverse sm:flex-row items-center gap-2.5 sm:gap-3 pt-4">
        <Button type="button" variant="ghost" className="w-full sm:flex-1" onClick={onClose} disabled={loading}>Cancel</Button>
        <Button type="submit" variant="danger" className="w-full sm:flex-1" loading={loading}>
          {submitError ? 'Retry Flag' : 'Confirm Flag'}
        </Button>
      </div>
    </form>
  );
};

const PENDING_CTX_KEY = 'pending_nav_ctx';

const Pending = () => {
  const location = useLocation();

  // Resolve initial state: prefer live navigation state, fall back to sessionStorage (survives refresh)
  const resolveInitial = (field, fallback) => {
    if (location.state?.[field] !== undefined && location.state[field] !== null) {
      return location.state[field];
    }
    try {
      const saved = JSON.parse(sessionStorage.getItem(PENDING_CTX_KEY) || 'null');
      return saved?.[field] ?? fallback;
    } catch { return fallback; }
  };

  const [selectedBatch, setSelectedBatch] = useState(() => resolveInitial('classId', 'all'));
  const [approvalType, setApprovalType]   = useState(() => resolveInitial('approvalType', null));
  const [itemTypeId, setItemTypeId]       = useState(() => resolveInitial('itemTypeId', null));
  const [facultyId, setFacultyId]         = useState(() => resolveInitial('facultyId', null));
  const [filter, setFilter]               = useState('pending');

  // When navigation state arrives (My Classes click), persist it to sessionStorage
  useEffect(() => {
    if (location.state?.classId || location.state?.facultyId) {
      // Save the navigation context so refresh can restore it
      sessionStorage.setItem(PENDING_CTX_KEY, JSON.stringify({
        classId:      location.state.classId      ?? null,
        approvalType: location.state.approvalType ?? null,
        itemTypeId:   location.state.itemTypeId   ?? null,
        facultyId:    location.state.facultyId    ?? null,
      }));

      if (location.state.classId)      setSelectedBatch(location.state.classId);
      if (location.state.approvalType) setApprovalType(location.state.approvalType);
      if (location.state.itemTypeId)   setItemTypeId(location.state.itemTypeId);
      if (location.state.facultyId)    setFacultyId(location.state.facultyId);
      if (location.state.from)         setFilter('pending');
    } else if (!location.state) {
      // User navigated here fresh (not from My Classes) — clear the persisted context
      sessionStorage.removeItem(PENDING_CTX_KEY);
    }
  }, [location.key, location.state]);
  const [selection, setSelection]         = useState([]);
  const [actionLoading, setActionLoading] = useState(null); 
  const [dueModal, setDueModal]           = useState(null); 
  const [reviewModal, setReviewModal]     = useState(null);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [searchValue, setSearchValue] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const { showGlobalLoader } = useUI();
  const focusHandlers = useFocusMode();
  const { user } = useAuth();

  const requestTypeOptions = useMemo(() => {
    const baseOptions = [
      { id: 'subject', name: 'Subject' },
      { id: 'mentor', name: 'Mentor' },
      { id: 'classTeacher', name: 'Class Teacher' },
      { id: 'coCurricular', name: 'Co-Curricular' }
    ];
    if (user?.role === 'ao' || user?.role === 'admin') {
      baseOptions.push({ id: 'office', name: 'Office' });
    }
    return baseOptions;
  }, [user?.role]);
  const { data: response, loading, error, request: fetchApprovals, setData: setResponse } =
    useApi(getPendingApprovals, { immediate: false });
  const isInitialLoading = response === undefined && !error;

  const [isTourActive, setIsTourActive] = useState(false);

  useEffect(() => {
    const hasSeenTour = localStorage.getItem('tour_completed_faculty_pending');
    if (!hasSeenTour && !loading && response) {
      const timer = setTimeout(() => setIsTourActive(true), 1500);
      return () => clearTimeout(timer);
    }
  }, [loading, response]);

  const tourSteps = [
    {
      targetId: 'tour-filters',
      title: 'Status Filters',
      content: 'Easily switch between Pending requests, Approved records, and students with Dues marked.'
    },
    {
      targetId: 'tour-class-select',
      title: 'Class Filtering',
      content: 'Focus on a specific academic batch by selecting it from this dropdown.'
    },
    {
      targetId: 'tour-search',
      title: 'Quick Search',
      content: 'Instantly find students by their Roll Number or Name.'
    },
    {
      targetId: 'tour-table',
      title: 'Approvals Table',
      content: 'Review student details and take actions directly from here.'
    },
    {
      targetId: 'tour-bulk-actions',
      title: 'Bulk Approval',
      content: 'Select multiple students and approve them all at once to save time.'
    }
  ];


  const { data: batchesData, request: fetchBatches } = useApi(getMyBatches, { immediate: true });
  const batchesList = useMemo(() => batchesData?.data || [], [batchesData?.data]);

  const currentSelectedBatch = useMemo(() => {
    if (selectedBatch === 'all') return null;
    return batchesList.find(b => b._id === selectedBatch || b.classId === selectedBatch) || null;
  }, [selectedBatch, batchesList]);

  const isBatchClosed = Boolean(
    currentSelectedBatch?.status === 'closed' || 
    response?.meta?.isBatchClosed
  );

  const baseTotal = response?.pagination?.total || 0;

  const baseApprovals = useMemo(() => {
    if (Array.isArray(response)) return response;
    return Array.isArray(response?.data) ? response.data : [];
  }, [response]);

  const useDummyData = isTourActive && baseApprovals.length === 0;

  const approvals = useDummyData ? [
    {
      _id: 'dummy-1',
      studentId: { rollNumber: 'CS24-001', name: 'Alex Johnson', department: 'Computer Science' },
      className: 'Computer Science - Year 4',
      approvalType: 'subject',
      action: 'pending',
      dues: [],
      updatedAt: new Date().toISOString()
    },
    {
      _id: 'dummy-2',
      studentId: { rollNumber: 'CS24-002', name: 'Sarah Williams', department: 'Computer Science' },
      className: 'Computer Science - Year 4',
      approvalType: 'mentor',
      action: 'pending',
      dues: [],
      updatedAt: new Date().toISOString()
    }
  ] : baseApprovals;

  const total = useDummyData ? 2 : baseTotal;

  // Force selection for tour if empty
  const activeSelection = useDummyData ? ['dummy-1', 'dummy-2'] : selection;

  const sseUrl = getSSEConnectUrl();
  
  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchValue);
      setPage(1);
    }, 500);
    return () => clearTimeout(timer);
  }, [searchValue]);

  useEffect(() => {
    fetchApprovals({ 
      page, 
      limit, 
      search: debouncedSearch,
      batchId: selectedBatch !== 'all' ? selectedBatch : undefined,
      action: filter,
      approvalType: approvalType || undefined,
      itemTypeId: itemTypeId || undefined,
      facultyId: facultyId || undefined
    });
  }, [fetchApprovals, page, limit, debouncedSearch, selectedBatch, filter, approvalType, itemTypeId, facultyId]);

  const sseEvents = React.useMemo(() => ['APPROVAL_UPDATED', 'PENDING_LIST_UPDATE'], []);
  
  useSSE(
    sseUrl,
    (eventObj) => {
      const { event: eventName, data: eventData } = eventObj;
      if (eventName !== 'APPROVAL_UPDATED' && eventName !== 'PENDING_LIST_UPDATE') return;

      const { approvalId, action: incomingAction, bulk } = eventData || {};
      if (approvalId && incomingAction && !bulk) {
        setResponse((prev) => {
          const rows = Array.isArray(prev) ? prev : (prev?.data || []);
          const target = rows.find((a) => a._id === approvalId);
          if (!target || target.action === incomingAction) return prev;

          const update = (a) =>
            a._id === approvalId
              ? { ...a, action: incomingAction, dueType: eventData.dueType ?? null, remarks: eventData.remarks ?? null }
              : a;

          if (Array.isArray(prev)) return prev.map(update);
          if (prev?.data) return { ...prev, data: prev.data.map(update) };
          return prev;
        });
      } else {
        fetchApprovals({ page, limit, search: debouncedSearch, batchId: selectedBatch !== 'all' ? selectedBatch : undefined, action: filter });
        fetchBatches();
      }
    },
    sseEvents
  );

  const handleUndo = async (id) => {
    setActionLoading(id);
    try {
      await updateApproval(id, { action: 'pending', dueType: null, remarks: null });
      // Optimistic in-place reset — avoids a no-arg refetch that ignores current filter/page/search
      setResponse((prev) => {
        const update = (a) =>
          a._id === id ? { ...a, action: 'pending', dueType: null, remarks: null } : a;
        if (Array.isArray(prev)) return prev.map(update);
        if (prev?.data) return { ...prev, data: prev.data.map(update) };
        return prev;
      });
      toast.success('Action reversed. Record is back in Pending.', { id: `undo-${id}` });
    } catch (err) {
      toast.error(err?.message || 'Failed to reverse action');
    } finally {
      setActionLoading(null);
    }
  };

  const handleApprove = async (id) => {
    setActionLoading(id);
    try {
      await approveRecord(id);
      setResponse((prev) => {
        const update = (a) => (a._id === id ? { ...a, action: 'approved', dueType: null, remarks: null } : a);
        if (Array.isArray(prev)) return prev.map(update);
        if (prev?.data) return { ...prev, data: prev.data.map(update) };
        return prev;
      });
      toast((t) => (
        <div className="flex items-center justify-between gap-4 w-full">
          <span className="font-medium flex items-center gap-1.5"><Check size={16} className="text-emerald-500" /> Approval recorded</span>
          <button 
            onClick={() => {
              toast.dismiss(t.id);
              handleUndo(id);
            }}
            className="text-[10px] font-black uppercase tracking-widest bg-zinc-100 hover:bg-zinc-200 text-zinc-600 px-3 py-1.5 rounded-lg transition-colors border border-zinc-200"
          >
            Undo
          </button>
        </div>
      ), { duration: 5000 });
    } finally {
      setActionLoading(null);
    }
  };

  const handleBulkApprove = useCallback(async () => {
    if (!selection.length) return;
    
    // Prevent API calls with dummy data during tour
    if (useDummyData || selection.some(id => id.toString().startsWith('dummy-'))) {
      toast.error('Actions are disabled in Test Flight mode');
      return;
    }

    setActionLoading('bulk');
    const approvedIds = new Set(selection);
    try {
      const res = await bulkApproveRecords(selection);
      toast.success(`Successfully approved ${res.data.processed} students`);
      
      // Optimistic update for all selected rows
      setResponse((prev) => {
        const update = (a) =>
          approvedIds.has(a._id) ? { ...a, action: 'approved', dueType: null, remarks: null } : a;
        if (Array.isArray(prev)) return prev.map(update);
        if (prev?.data) return { ...prev, data: prev.data.map(update) };
        return prev;
      });
      setSelection([]);
    } catch (err) {
      toast.error(err?.message || 'Bulk approval failed');
    } finally {
      setActionLoading(null);
    }
  }, [selection, setResponse, useDummyData]);

  const handleUpdate = async (id, data) => {
    setActionLoading(id);
    try {
      await updateApproval(id, data);
      // Optimistic in-place update — avoids the no-arg fetchApprovals() silent no-op
      setResponse((prev) => {
        const update = (a) =>
          a._id === id
            ? {
                ...a,
                action: data.action ?? a.action,
                dueType: data.action === 'pending' ? null : (data.dueType ?? a.dueType),
                remarks: data.action === 'pending' ? null : (data.remarks ?? a.remarks),
              }
            : a;
        if (Array.isArray(prev)) return prev.map(update);
        if (prev?.data) return { ...prev, data: prev.data.map(update) };
        return prev;
      });

      if (data.action === 'due_marked') {
        toast((t) => (
          <div className="flex items-center justify-between gap-4 w-full">
            <span className="font-medium text-red-600 flex items-center gap-1.5"><AlertTriangle size={16} /> Deficiency Flagged</span>
            <button 
              onClick={() => {
                toast.dismiss(t.id);
                handleUndo(id);
              }}
              className="text-[10px] font-black uppercase tracking-widest bg-red-50 hover:bg-red-100 text-red-600 px-3 py-1.5 rounded-lg transition-colors border border-red-100"
            >
              Undo
            </button>
          </div>
        ), { duration: 6000 });
      } else {
        toast.success(data.action === 'pending' ? 'Record reset to pending' : 'Record updated');
      }
    } catch (err) {
      toast.error(err?.message || 'Action failed');
      throw err;
    } finally {
      setActionLoading(null);
    }
  };

  // ── Table Configuration ──────────────────────────────────────────────────────
  const columns = [
    {
      key: 'studentRollNo',
      label: 'Roll No',
      sortable: true,
      render: (val) => (
        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-zinc-900/[0.04] text-zinc-900 border border-zinc-900/10 font-mono text-xs sm:text-sm font-black tracking-widest">
          {val}
        </span>
      ),
    },
    {
      key: 'studentName',
      label: 'Student Name',
      sortable: true,
    },
    {
      key: 'className',
      label: 'Class',
      sortable: true,
      render: (val) => <span className="text-zinc-500">{val || '—'}</span>,
    },
    {
      key: 'approvalType',
      label: 'Request Type',
      render: (_, row) => (
        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] uppercase font-black tracking-widest text-gold/80">
            {getApprovalLabel(row)}
          </span>
          {user?.userId !== row.facultyId && row.facultyName && (
             <span className="text-[9px] font-bold text-zinc-400 whitespace-nowrap">
               Assigned to: {row.facultyName}
             </span>
          )}
        </div>
      ),
    },
    {
      key: 'action',
      label: 'Status',
      render: (val) => <Badge status={val} />,
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (_, row) => {
        const isActioning = actionLoading === row._id;
        const isCoCurricular = row.approvalType === 'coCurricular';
        const rowClosed = isBatchClosed || row.isBatchClosed;
        
        if (rowClosed) {
          return (
            <div className="flex items-center gap-1.5">
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-100 text-zinc-400 text-[10px] font-bold uppercase tracking-wider border border-zinc-200/60">
                <Lock size={10} /> Closed
              </span>
              {row.action === 'due_marked' && row.dueType && (
                <span className="text-[10px] font-bold text-red-500 bg-red-50 px-2 py-0.5 rounded border border-red-100">
                  {row.dueType}
                </span>
              )}
            </div>
          );
        }

        if (row.action === 'pending' || row.action === 'not_submitted') {
          return (
            <div className="flex items-center gap-1.5">
              {isCoCurricular && (
                <button
                  onClick={(e) => { e.stopPropagation(); setReviewModal(row); }}
                  className="p-1.5 rounded-lg bg-zinc-100 text-zinc-600 hover:bg-zinc-200 transition-all shadow-sm"
                  title="Review Submission"
                >
                  <Eye size={14} />
                </button>
              )}
              <button
                onClick={(e) => { e.stopPropagation(); handleApprove(row._id); }}
                disabled={isActioning}
                className="p-1.5 rounded-lg bg-indigo-50 text-indigo-600 hover:bg-indigo-600 hover:text-white transition-all shadow-sm"
                title="Approve"
              >
                {isActioning ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); setDueModal(row); }}
                disabled={isActioning}
                className="p-1.5 rounded-lg bg-red-50 text-red-600 hover:bg-red-600 hover:text-white transition-all shadow-sm"
                title="Mark Due / Reject"
              >
                <X size={14} />
              </button>
            </div>
          );
        }

        if (row.action === 'due_marked') {
          return (
            <div className="flex items-center gap-1.5">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleUpdate(row._id, { action: 'approved', remarks: 'Deficiency cleared by faculty' });
                }}
                disabled={isActioning}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-600 hover:text-white text-[10px] font-black uppercase tracking-wider transition-all border border-emerald-200/60 shadow-sm"
                title="Resolve Deficiency & Grant Clearance"
              >
                {isActioning ? <Loader2 size={10} className="animate-spin" /> : <CheckCircle2 size={11} />}
                Clear & Approve
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); handleUpdate(row._id, { action: 'pending' }); }}
                disabled={isActioning}
                className="flex items-center gap-1 px-2 py-1 rounded bg-zinc-100 text-zinc-500 hover:bg-zinc-200 text-[10px] font-bold uppercase transition-colors"
                title="Reset back to pending"
              >
                <RefreshCw size={10} /> Reset
              </button>
            </div>
          );
        }

        return (
          <button
            onClick={(e) => { e.stopPropagation(); handleUpdate(row._id, { action: 'pending' }); }}
            disabled={isActioning}
            className="flex items-center gap-1 px-2 py-1 rounded bg-zinc-100 text-zinc-500 hover:bg-zinc-200 text-[10px] font-bold uppercase transition-colors"
          >
            <RefreshCw size={10} /> Reset
          </button>
        );
      },
    },
  ];

  const batchOptions = useMemo(() => {
    const active = [];
    batchesList.forEach((b) => {
      if (b.status !== 'active') return;
      const semStr = b.semester ? `Sem ${b.semester}` : '';
      const yrStr = b.academicYear ? `${b.academicYear}` : '';
      const tag = [semStr, yrStr].filter(Boolean).join(' · ');
      const label = `${b.name}${tag ? ` (${tag})` : ''}`;
      active.push({
        id: b._id,
        classId: b.classId,
        name: label,
        status: b.status,
        isClosed: false,
        subLabel: b.pendingCount > 0 ? `${b.pendingCount} pending` : 'All clear',
        group: 'Active Classes'
      });
    });

    return [
      { id: 'all', name: 'All Active Batches', subLabel: 'Combined Queue' },
      ...active
    ];
  }, [batchesList]);

  const bulkActionsList = useMemo(() => [
    {
      label: 'Approve Selection',
      icon: Check,
      onClick: handleBulkApprove,
      variant: 'primary'
    }
  ], [handleBulkApprove]);

  return (
    <PageWrapper 
      title="Pending Approvals" 
      backFallback={location.state?.from === 'faculty-my-classes' ? '/faculty/classes' : undefined}
      backTitle={location.state?.from === 'faculty-my-classes' ? 'My Classes' : undefined}
      headerActions={
        <button 
          onClick={() => setIsTourActive(true)}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-zinc-200 text-zinc-500 hover:text-indigo-600 hover:border-indigo-100 transition-all text-[10px] font-black uppercase tracking-widest"
        >
          <PlaneTakeoff size={14} /> Test Flight
        </button>
      }
    >
      <AnimatePresence>
        {isTourActive && (
          <GuidedTour 
            steps={tourSteps} 
            onComplete={() => {
              setIsTourActive(false);
              setSelection([]);
            }}
            onSkip={() => {
              setIsTourActive(false);
              setSelection([]);
            }}
            onStepChange={(index) => {
              // Step 4 is Bulk Actions - ensure something is selected so the bar appears
              if (index === 4 && selection.length === 0 && approvals.length > 0) {
                setSelection([approvals[0]._id]);
              }
            }}
            tourId="faculty_pending"
          />
        )}
      </AnimatePresence>
      <motion.div 
        variants={container} 
        initial="hidden" 
        animate="show" 
        className="space-y-6"
        {...focusHandlers}
      >
        

        {/* Header Filters */}
        <motion.div variants={item} className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          {/* Status Filters Capsule */}
          <div className="overflow-x-auto no-scrollbar pb-1 -mx-2 px-2 lg:mx-0 lg:px-0">
            <div id="tour-filters" className="h-11 flex items-center gap-1 bg-white border border-zinc-100 p-1 rounded-full w-fit shadow-sm shadow-zinc-200/50">
              {FILTERS.map((f) => {
                const count = approvals.filter((a) => f === 'all' || (f === 'pending' ? (a.action === 'pending' || a.action === 'not_submitted') : a.action === f)).length;
                const active = filter === f;
                
                // Map icons to filters
                const Icon = f === 'all' ? Layers : 
                           f === 'pending' ? Clock : 
                           f === 'approved' ? CheckCircle2 : AlertTriangle;

                return (
                  <button
                    key={f}
                    onClick={() => { setFilter(f); setSelection([]); setPage(1); }}
                    className={`h-9 px-4 rounded-full text-[10px] font-black uppercase tracking-[0.15em] transition-all duration-500 relative whitespace-nowrap inline-flex items-center gap-2.5
                      ${active ? 'text-white' : 'text-zinc-500 hover:text-indigo-600 hover:bg-indigo-50/50'}`}
                  >
                    {active && (
                      <motion.div 
                        layoutId="activeFilter"
                        className="absolute inset-0 bg-indigo-600 shadow-[0_4px_12px_rgba(79,70,229,0.3)] rounded-full"
                        transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-2">
                      <Icon size={14} className={active ? 'text-white' : 'text-zinc-400'} />
                      {f === 'all' ? 'All' : f === 'due_marked' ? 'DUES' : f.toUpperCase()}
                      {active ? (
                        <span className="flex h-4 min-w-[16px] items-center justify-center px-1 rounded-full bg-white/20 text-[8px] font-black text-white backdrop-blur-sm">
                          {total}
                        </span>
                      ) : (
                        <span className="text-[9px] opacity-40 font-bold bg-zinc-100 px-1.5 py-0.5 rounded-md group-hover:bg-indigo-100 transition-colors">{count}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-3 flex-wrap sm:flex-nowrap">
            <div id="tour-request-type-select" className="flex-1 sm:flex-initial h-11 flex items-center gap-2 bg-white/60 backdrop-blur-sm border border-zinc-200/50 rounded-full shadow-sm hover:shadow-md transition-all group">
               <div className="pl-3.5 text-zinc-400 group-hover:text-indigo-500 transition-colors shrink-0">
                <Filter size={14} />
               </div>
               <SearchableSelect 
                options={requestTypeOptions}
                value={approvalType || ''}
                onChange={(val) => { setApprovalType(val || null); setSelection([]); setPage(1); }}
                placeholder="Request Type"
                labelKey="name"
                idKey="id"
                variant="ghost"
                size="sm"
                className="min-w-[150px] w-full sm:w-[150px]"
                clearable={!!approvalType}
              />
            </div>
            <div id="tour-class-select" className="flex-1 sm:flex-initial h-11 flex items-center gap-2 bg-white/60 backdrop-blur-sm border border-zinc-200/50 rounded-full shadow-sm hover:shadow-md transition-all group">
               <div className="pl-3.5 text-zinc-400 group-hover:text-indigo-500 transition-colors shrink-0">
                <Settings2 size={14} />
               </div>
               <SearchableSelect 
                options={batchOptions}
                value={selectedBatch}
                onChange={(val) => { setSelectedBatch(val || 'all'); setSelection([]); setPage(1); }}
                placeholder="Filter by Batch / Class"
                labelKey="name"
                idKey="id"
                variant="ghost"
                size="sm"
                className="min-w-[200px] w-full sm:w-[200px]"
                clearable={selectedBatch !== 'all'}
              />
            </div>

            <button
              onClick={async () => {
                const hide = showGlobalLoader('Fetching latest records...');
                await Promise.all([fetchApprovals(), fetchBatches()]);
                hide();
              }}
              className={`h-11 w-11 p-0 inline-flex items-center justify-center shrink-0 rounded-full bg-white border border-zinc-200 text-zinc-400 hover:text-indigo-600 hover:border-indigo-100 hover:shadow-lg hover:shadow-indigo-500/5 transition-all ${loading ? 'opacity-50' : ''}`}
            >
              <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </motion.div>

        <div>
          {isBatchClosed && (
            <div className="rounded-2xl border border-amber-200/80 bg-gradient-to-r from-amber-50/90 to-amber-100/40 p-4 sm:p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm mb-6">
              <div className="flex items-center gap-3.5">
                <div className="h-10 w-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-700 shrink-0">
                  <Lock size={18} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h4 className="text-sm font-black text-amber-950 uppercase tracking-wide">Batch Closed</h4>
                    <span className="px-2 py-0.5 rounded-full bg-amber-200/80 text-[9px] font-black uppercase tracking-wider text-amber-900 border border-amber-300/50">
                      Read-Only
                    </span>
                  </div>
                  <p className="text-xs text-amber-800/80 mt-0.5 font-medium">
                    This batch is closed. Approvals and dues can no longer be modified.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                <span className="text-[10px] font-bold text-amber-800 uppercase tracking-widest bg-white/80 px-3 py-1.5 rounded-lg border border-amber-200/60 shadow-xs">
                  {currentSelectedBatch?.name || 'Class Batch'} {currentSelectedBatch?.semester ? `· Sem ${currentSelectedBatch.semester}` : ''} {currentSelectedBatch?.academicYear ? `(${currentSelectedBatch.academicYear})` : ''}
                </span>
              </div>
            </div>
          )}

          {error ? (
            <div className="surface-panel p-20 text-center">
              <AlertTriangle className="mx-auto text-status-due mb-4" size={48} />
              <h2 className="text-xl font-black text-navy mb-2">Sync Interrupted</h2>
              <p className="text-muted-foreground mb-6 max-w-sm mx-auto">{error}</p>
              <Button variant="primary" onClick={() => fetchApprovals()}>Retry Sync</Button>
            </div>
          ) : approvals.length === 0 && !loading && !isInitialLoading ? (
            <div className="bg-white border border-dashed border-zinc-200 rounded-2xl p-16 text-center">
              <div className="bg-zinc-50 h-20 w-20 rounded-full flex items-center justify-center mx-auto mb-6">
                {searchValue || selectedBatch !== 'all' ? (
                  <Eye className="text-zinc-300" size={40} />
                ) : (
                  <Check className="text-zinc-300" size={40} />
                )}
              </div>
              <h3 className="text-navy font-brand text-xl mb-2">
                {searchValue || selectedBatch !== 'all' ? 'No Matching Records' : 'Queue Fully Processed'}
              </h3>
              <p className="text-sm text-zinc-500 max-w-sm mx-auto">
                {searchValue || selectedBatch !== 'all' 
                  ? "We couldn't find any students matching your current search or filter criteria. Try adjusting your search or clearing filters."
                  : `No student clearance requests are pending for the selected ${selectedBatch === 'all' ? 'active batches' : 'class'}. Check individual status or history for previously actioned records.`
                }
              </p>
              {(searchValue || selectedBatch !== 'all') && (
                <Button 
                  variant="ghost" 
                  className="mt-6 text-indigo-600 font-bold"
                  onClick={() => {
                    setSearchValue('');
                    setSelectedBatch('all');
                    setApprovalType(null);
                    setItemTypeId(null);
                    setFacultyId(null);
                    sessionStorage.removeItem(PENDING_CTX_KEY);
                  }}
                >
                  Clear All Filters
                </Button>
              )}
            </div>
          ) : (
            <div id="tour-table">
              <Table
                columns={columns}
                data={approvals}
                loading={loading || isInitialLoading}
                pagination={{
                  total,
                  page,
                  limit,
                  onPageChange: (p) => setPage(p),
                  onLimitChange: (l) => { setLimit(l); setPage(1); }
                }}
                searchable
                searchValue={searchValue}
                onSearchChange={setSearchValue}
                searchPlaceholder="Search by roll number or name..."
                selectable={!isBatchClosed && filter === 'pending'} // Only allow selection in pending view for active batches
                isRowSelectable={(r) => (r.action === 'pending' || r.action === 'not_submitted') && !r.isBatchClosed && !isBatchClosed}
                selection={activeSelection}
                onSelectionChange={setSelection}
                bulkActions={isBatchClosed ? [] : bulkActionsList}
                showCount
                searchId="tour-search"
                bulkActionsId="tour-bulk-actions"
              />
            </div>
          )}

        </div>
      </motion.div>
      <Modal
        isOpen={!!dueModal}
        onClose={() => setDueModal(null)}
        title="Flag Clearance Deficiency"
        size="sm"
        preventClose={Boolean(dueModal && actionLoading === dueModal._id)}
      >
        {dueModal && (
          <DueModalContent 
            item={dueModal} 
            onClose={() => setDueModal(null)}
            onSubmit={async (data) => {
              await handleUpdate(dueModal._id, {
                action: 'due_marked',
                ...data
              });
              setDueModal(null);
            }}
            loading={actionLoading === dueModal._id}
          />
        )}
      </Modal>
      <Modal
        isOpen={!!reviewModal}
        onClose={() => setReviewModal(null)}
        title="Review Clearance Submission"
        size="md"
        preventClose={Boolean(reviewModal && actionLoading === reviewModal._id)}
      >
        {reviewModal && (
          <div className="space-y-6">
             <div className="flex items-start gap-4 p-4 rounded-2xl bg-zinc-50 border border-zinc-100">
                <div className="h-12 w-12 rounded-xl bg-white border border-zinc-200 flex items-center justify-center text-zinc-400 shrink-0">
                   <UserCheck size={24} />
                </div>
                <div className="min-w-0">
                   <p className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-400 mb-1">Student</p>
                   <h3 className="text-lg font-black text-navy leading-none mb-1">{reviewModal.studentName}</h3>
                   <p className="text-xs font-bold text-zinc-500 font-mono tracking-tighter">{reviewModal.studentRollNo} · {reviewModal.className}</p>
                </div>
             </div>

             <div className="space-y-4">
                <div className="flex items-center gap-2">
                   <FileText size={16} className="text-indigo-600" />
                   <h4 className="text-[10px] font-black uppercase tracking-widest text-navy">Submission Details</h4>
                </div>
                
                <div className="grid grid-cols-1 gap-3">
                   {!reviewModal.submission ? (
                      <div className="p-8 text-center bg-offwhite rounded-2xl border border-dashed border-muted/50">
                         <Clock className="mx-auto text-muted-foreground/30 mb-2" size={32} />
                         <p className="text-sm font-bold text-muted-foreground">No documentation submitted yet.</p>
                      </div>
                   ) : (
                      Object.entries(reviewModal.submission.data || {}).map(([key, value]) => (
                        <div key={key} className="p-4 rounded-xl bg-white border border-zinc-100 shadow-sm">
                           <p className="text-[9px] font-black uppercase tracking-wider text-zinc-400 mb-1">{key.replace(/_/g, ' ')}</p>
                           <p className="text-sm font-bold text-navy break-all">
                              {value?.toString().match(/^https?:\/\//) ? (
                                <a href={value} target="_blank" rel="noopener noreferrer" className="text-indigo-600 hover:underline inline-flex items-center gap-1">
                                   View Document <ExternalLink size={12} />
                                </a>
                              ) : value || '—'}
                           </p>
                        </div>
                      ))
                   )}
                </div>
             </div>

             <div className="flex flex-col-reverse sm:flex-row items-center gap-2.5 sm:gap-3 pt-6 border-t border-zinc-100">
                <Button 
                   type="button"
                   variant="danger" 
                   className="w-full sm:flex-1" 
                   disabled={actionLoading === reviewModal._id}
                   onClick={() => {
                      const target = reviewModal;
                      setReviewModal(null);
                      setDueModal(target);
                   }}
                >
                   Reject Submission
                </Button>
                <Button 
                   type="button"
                   variant="primary" 
                   className="w-full sm:flex-1" 
                   onClick={async () => {
                      try {
                        await handleApprove(reviewModal._id);
                        setReviewModal(null);
                      } catch (err) {
                        toast.error(err?.message || 'Approval failed. Please try again.');
                      }
                   }}
                   loading={actionLoading === reviewModal._id}
                >
                   Approve
                </Button>
             </div>
          </div>
        )}
      </Modal>
    </PageWrapper>
  );
};

export default Pending;
