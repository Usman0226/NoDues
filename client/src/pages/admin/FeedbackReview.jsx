import React, { useState, useEffect, useMemo, useCallback } from 'react';
import PageWrapper from '../../components/layout/PageWrapper';
import Table from '../../components/ui/Table';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import ConfirmModal from '../../components/ui/ConfirmModal';
import {
  Star,
  MessageSquare,
  Trash2,
  CheckCircle2,
  Clock,
  RefreshCw,
  AlertCircle,
  Inbox,
  Layers,
  RotateCcw,
  Eye,
  Users,
} from 'lucide-react';
import { motion } from 'framer-motion';
import { useApi } from '../../hooks/useApi';
import { getFeedback, updateFeedback, deleteFeedback } from '../../api/feedback';
import { toast } from 'react-hot-toast';
import { useAuth } from '../../hooks/useAuth';
import { Navigate } from 'react-router-dom';
import { ROLES } from '../../utils/constants';

const STATUS_TABS = [
  { id: 'all', label: 'All', icon: Layers },
  { id: 'open', label: 'Open', icon: MessageSquare },
  { id: 'in-review', label: 'In Review', icon: Clock },
  { id: 'closed', label: 'Resolved', icon: CheckCircle2 },
];

const formatDate = (value, includeTime = false) => {
  if (!value) return '-';
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
      ...(includeTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    }).format(new Date(value));
  } catch {
    return '-';
  }
};

const FeedbackReview = () => {
  const { user } = useAuth();

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [statusFilter, setStatusFilter] = useState('all');
  const [ratingFilter, setRatingFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [searchValue, setSearchValue] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [selectedFeedback, setSelectedFeedback] = useState(null);
  const [detailFeedback, setDetailFeedback] = useState(null);
  const [showDelete, setShowDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev !== searchValue) setPage(1);
        return searchValue;
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [searchValue]);

  const queryParams = useMemo(() => ({
    page,
    limit,
    status: statusFilter !== 'all' ? statusFilter : undefined,
    rating: ratingFilter || undefined,
    role: roleFilter !== 'all' ? roleFilter : undefined,
    search: debouncedSearch.trim() || undefined,
  }), [page, limit, statusFilter, ratingFilter, roleFilter, debouncedSearch]);

  const { data: response, loading, error, request: fetchFeedback } = useApi(getFeedback, {
    immediate: false,
    silent: true,
  });

  const feedbackList = useMemo(() => {
    if (Array.isArray(response)) return response;
    if (Array.isArray(response?.data)) return response.data;
    return [];
  }, [response]);

  const total = useMemo(() => {
    if (Array.isArray(response)) return response.length;
    return response?.pagination?.total ?? 0;
  }, [response]);

  const stats = useMemo(() => ({
    totalAll: response?.stats?.totalAll ?? total,
    avgRating: response?.stats?.avgRating ?? 0,
    openCount: response?.stats?.openCount ?? 0,
    inReviewCount: response?.stats?.inReviewCount ?? 0,
    closedCount: response?.stats?.closedCount ?? 0,
  }), [response, total]);

  const refreshList = useCallback(() => {
    if (user?.role === ROLES.ADMIN) {
      return fetchFeedback(queryParams);
    }
    return Promise.resolve();
  }, [fetchFeedback, queryParams, user?.role]);

  useEffect(() => {
    refreshList();
  }, [refreshList]);

  if (!user || user.role !== ROLES.ADMIN) {
    return <Navigate to="/unauthorized" replace />;
  }

  const handleStatusUpdate = async (id, newStatus) => {
    if (actionLoadingId) return;
    setActionLoadingId(id);
    try {
      await updateFeedback(id, { status: newStatus });
      toast.success(newStatus === 'closed' ? 'Feedback marked as resolved' : `Feedback marked as ${newStatus}`);
      if (detailFeedback?._id === id) {
        setDetailFeedback((prev) => (prev ? { ...prev, status: newStatus } : prev));
      }
      await refreshList();
    } catch (err) {
      toast.error(err?.message || 'Failed to update feedback');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!selectedFeedback || deleting) return;
    setDeleting(true);
    try {
      await deleteFeedback(selectedFeedback._id);
      toast.success('Feedback deleted');
      setShowDelete(false);
      if (detailFeedback?._id === selectedFeedback._id) {
        setDetailFeedback(null);
      }
      setSelectedFeedback(null);

      if (feedbackList.length === 1 && page > 1) {
        setPage((p) => p - 1);
      } else {
        await refreshList();
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to delete feedback');
    } finally {
      setDeleting(false);
    }
  };

  const clearAllFilters = () => {
    setStatusFilter('all');
    setRatingFilter('');
    setRoleFilter('all');
    setSearchValue('');
    setDebouncedSearch('');
    setPage(1);
  };

  const hasActiveFilters =
    statusFilter !== 'all' || Boolean(ratingFilter) || roleFilter !== 'all' || Boolean(debouncedSearch.trim());

  const getTabCount = (id) => {
    if (id === 'all') return stats.totalAll;
    if (id === 'open') return stats.openCount;
    if (id === 'in-review') return stats.inReviewCount;
    if (id === 'closed') return stats.closedCount;
    return 0;
  };

  const columns = [
    {
      key: 'rating',
      label: 'Rating',
      width: '125px',
      render: (v) => (
        <div className="flex items-center gap-1" title={`${v}/5 Stars`}>
          {[1, 2, 3, 4, 5].map((star) => (
            <Star
              key={star}
              size={13}
              className={star <= v ? 'fill-amber-400 text-amber-400' : 'text-slate-200'}
            />
          ))}
        </div>
      ),
    },
    {
      key: 'description',
      label: 'Feedback',
      render: (v, row) => (
        <div className="max-w-md space-y-1">
          <p className="text-xs font-medium text-navy leading-relaxed line-clamp-2">{v}</p>
          <span className="inline-block text-[10px] font-mono text-zinc-400">{row.page}</span>
        </div>
      ),
    },
    {
      key: 'submittedBy',
      label: 'User',
      width: '210px',
      render: (v) => (
        <div className="flex flex-col">
          <span className="text-xs font-bold text-navy">{v?.name || 'Unknown User'}</span>
          <span className="text-[10px] text-muted-foreground uppercase tracking-tight">
            {v?.role || 'N/A'} · {v?.identifier || 'N/A'}
          </span>
        </div>
      ),
    },
    {
      key: 'createdAt',
      label: 'Date',
      width: '120px',
      render: (v) => <span className="text-[11px] font-medium text-slate-500">{formatDate(v)}</span>,
    },
    {
      key: 'status',
      label: 'Status',
      width: '120px',
      render: (v) => <Badge status={v || 'open'} />,
    },
    {
      key: 'actions',
      label: '',
      width: '150px',
      align: 'right',
      render: (_, row) => {
        const busy = actionLoadingId === row._id;
        return (
          <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setDetailFeedback(row)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
              title="View Details"
              aria-label="View feedback details"
            >
              <Eye size={16} />
            </button>
            {row.status !== 'closed' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStatusUpdate(row._id, 'closed')}
                className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 transition-colors disabled:opacity-40 cursor-pointer"
                title="Mark as Resolved"
                aria-label="Mark feedback as resolved"
              >
                <CheckCircle2 size={16} />
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStatusUpdate(row._id, 'open')}
                className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition-colors disabled:opacity-40 cursor-pointer"
                title="Reopen Feedback"
                aria-label="Reopen feedback"
              >
                <RotateCcw size={15} />
              </button>
            )}
            {row.status === 'open' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStatusUpdate(row._id, 'in-review')}
                className="p-1.5 rounded-lg text-amber-600 hover:bg-amber-50 transition-colors disabled:opacity-40 cursor-pointer"
                title="Mark as In Review"
                aria-label="Mark feedback as in review"
              >
                <Clock size={16} />
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setSelectedFeedback(row);
                setShowDelete(true);
              }}
              className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-40 cursor-pointer"
              title="Delete"
              aria-label="Delete feedback"
            >
              <Trash2 size={16} />
            </button>
          </div>
        );
      },
    },
  ];

  return (
    <PageWrapper title="User Feedback" subtitle="Review system ratings, issues, and portal suggestions">
      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-6">
        <div className="surface-panel p-4 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-zinc-400">Total Feedback</p>
            <p className="text-2xl font-black text-navy mt-1">{stats.totalAll}</p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <MessageSquare size={18} />
          </div>
        </div>

        <div className="surface-panel p-4 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-zinc-400">Average Rating</p>
            <p className="text-2xl font-black text-navy mt-1">
              {stats.avgRating || '—'}
              <span className="text-xs font-bold text-zinc-400 ml-1">/ 5</span>
            </p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-amber-50 text-amber-500 flex items-center justify-center">
            <Star size={18} className="fill-amber-400 text-amber-400" />
          </div>
        </div>

        <div className="surface-panel p-4 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-zinc-400">Needs Attention</p>
            <p className="text-2xl font-black text-navy mt-1">{stats.openCount + stats.inReviewCount}</p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center">
            <Clock size={18} />
          </div>
        </div>

        <div className="surface-panel p-4 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-zinc-400">Resolved</p>
            <p className="text-2xl font-black text-navy mt-1">{stats.closedCount}</p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <CheckCircle2 size={18} />
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="mb-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="overflow-x-auto no-scrollbar pb-1 -mx-2 px-2 lg:mx-0 lg:px-0">
          <div className="h-11 flex items-center gap-1 bg-white border border-zinc-100 p-1 rounded-full w-fit shadow-sm shadow-zinc-200/50">
            {STATUS_TABS.map((tab) => {
              const active = statusFilter === tab.id;
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setStatusFilter(tab.id);
                    setPage(1);
                  }}
                  className={`h-9 px-4 rounded-full text-[10px] font-black uppercase tracking-[0.15em] transition-all duration-300 relative whitespace-nowrap inline-flex items-center gap-2 cursor-pointer ${
                    active ? 'text-white' : 'text-zinc-500 hover:text-indigo-600 hover:bg-indigo-50/50'
                  }`}
                >
                  {active && (
                    <motion.div
                      layoutId="activeFeedbackStatusFilter"
                      className="absolute inset-0 bg-indigo-600 shadow-[0_4px_12px_rgba(79,70,229,0.3)] rounded-full"
                      transition={{ type: 'spring', bounce: 0.2, duration: 0.5 }}
                    />
                  )}
                  <span className="relative z-10 flex items-center gap-2">
                    <Icon size={13} className={active ? 'text-white' : 'text-zinc-400'} />
                    <span>{tab.label}</span>
                    <span
                      className={`flex h-4 min-w-[16px] items-center justify-center px-1 rounded-full text-[8px] font-black ${
                        active ? 'bg-white/20 text-white' : 'bg-zinc-100 text-zinc-500'
                      }`}
                    >
                      {getTabCount(tab.id)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap sm:flex-nowrap">
          <div className="h-11 inline-flex items-center gap-2 px-4 bg-white rounded-full border border-zinc-200/80 shadow-sm">
            <Star size={14} className="text-zinc-400 shrink-0" />
            <select
              value={ratingFilter}
              onChange={(e) => {
                setRatingFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by rating"
              className="text-[10px] font-black uppercase tracking-widest text-navy bg-transparent outline-none cursor-pointer"
            >
              <option value="">All Ratings</option>
              <option value="5">5 Stars</option>
              <option value="4">4 Stars</option>
              <option value="3">3 Stars</option>
              <option value="2">2 Stars</option>
              <option value="1">1 Star</option>
            </select>
          </div>

          <div className="h-11 inline-flex items-center gap-2 px-4 bg-white rounded-full border border-zinc-200/80 shadow-sm">
            <Users size={14} className="text-zinc-400 shrink-0" />
            <select
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by user role"
              className="text-[10px] font-black uppercase tracking-widest text-navy bg-transparent outline-none cursor-pointer"
            >
              <option value="all">All Roles</option>
              <option value="student">Students</option>
              <option value="faculty">Faculty</option>
              <option value="hod">HoDs</option>
              <option value="ao">AOs</option>
              <option value="admin">Admins</option>
            </select>
          </div>

          <button
            type="button"
            onClick={refreshList}
            disabled={loading}
            title="Refresh feedback feed"
            aria-label="Refresh feedback feed"
            className="h-11 w-11 rounded-full bg-white border border-zinc-200/80 text-zinc-500 hover:text-indigo-600 hover:border-indigo-200 flex items-center justify-center transition-all shadow-sm cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {error ? (
        <div className="text-center py-20 bg-white rounded-2xl border border-zinc-200/80 shadow-sm px-6">
          <AlertCircle className="mx-auto text-red-500 mb-4" size={44} />
          <h3 className="text-base font-black text-navy mb-1">Unable to Load Feedback</h3>
          <p className="text-sm text-muted-foreground font-medium mb-6">{error}</p>
          <Button size="sm" onClick={refreshList}>
            Try Again
          </Button>
        </div>
      ) : feedbackList.length === 0 && !loading ? (
        <div className="text-center py-20 bg-white rounded-2xl border border-zinc-200/80 shadow-sm px-6">
          <Inbox className="mx-auto text-slate-300 mb-4" size={44} />
          <h3 className="text-base font-black text-navy mb-1">No Feedback Found</h3>
          <p className="text-sm text-muted-foreground font-medium max-w-sm mx-auto">
            {hasActiveFilters
              ? 'No feedback entries match your current filter or search criteria.'
              : 'User ratings and suggestions will appear here once submitted.'}
          </p>
          {hasActiveFilters && (
            <Button variant="ghost" size="sm" className="mt-5" onClick={clearAllFilters}>
              Clear All Filters
            </Button>
          )}
        </div>
      ) : (
        <Table
          columns={columns}
          data={feedbackList}
          loading={loading}
          searchable
          searchPlaceholder="Search comments, user, roll no, or page..."
          searchValue={searchValue}
          onSearchChange={setSearchValue}
          onRowClick={(row) => setDetailFeedback(row)}
          pagination={{
            total,
            page,
            limit,
            onPageChange: (p) => setPage(p),
            onLimitChange: (l) => {
              setLimit(l);
              setPage(1);
            },
          }}
        />
      )}

      {/* Feedback Details Modal */}
      <Modal
        isOpen={Boolean(detailFeedback)}
        onClose={() => setDetailFeedback(null)}
        title="Feedback Details"
        size="md"
      >
        {detailFeedback && (
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-1.5">
                {[1, 2, 3, 4, 5].map((star) => (
                  <Star
                    key={star}
                    size={18}
                    className={star <= detailFeedback.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-200'}
                  />
                ))}
                <span className="ml-2 text-xs font-black text-navy">{detailFeedback.rating} / 5</span>
              </div>
              <Badge status={detailFeedback.status || 'open'} />
            </div>

            <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4">
              <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                {detailFeedback.description}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-white rounded-xl border border-zinc-100 p-4">
              <div>
                <p className="text-[10px] font-black uppercase tracking-wider text-zinc-400">Submitted By</p>
                <p className="font-bold text-navy mt-0.5">{detailFeedback.submittedBy?.name || 'Unknown'}</p>
                <p className="text-zinc-500">
                  {detailFeedback.submittedBy?.role || 'N/A'} · {detailFeedback.submittedBy?.identifier || 'N/A'}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-black uppercase tracking-wider text-zinc-400">Timestamp</p>
                <p className="font-bold text-navy mt-0.5">{formatDate(detailFeedback.createdAt, true)}</p>
              </div>
              <div className="sm:col-span-2">
                <p className="text-[10px] font-black uppercase tracking-wider text-zinc-400">Page Path</p>
                <p className="font-mono text-zinc-700 mt-0.5 break-all">{detailFeedback.page}</p>
              </div>
              {detailFeedback.userAgent && (
                <div className="sm:col-span-2">
                  <p className="text-[10px] font-black uppercase tracking-wider text-zinc-400">Device / Browser</p>
                  <p className="text-[11px] text-zinc-500 mt-0.5 break-all">{detailFeedback.userAgent}</p>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-zinc-100">
              {detailFeedback.status === 'open' && (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={actionLoadingId === detailFeedback._id}
                  onClick={() => handleStatusUpdate(detailFeedback._id, 'in-review')}
                >
                  Mark In Review
                </Button>
              )}
              {detailFeedback.status !== 'closed' ? (
                <Button
                  size="sm"
                  loading={actionLoadingId === detailFeedback._id}
                  onClick={() => handleStatusUpdate(detailFeedback._id, 'closed')}
                >
                  Mark Resolved
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  loading={actionLoadingId === detailFeedback._id}
                  onClick={() => handleStatusUpdate(detailFeedback._id, 'open')}
                >
                  Reopen
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      <ConfirmModal
        isOpen={showDelete}
        onClose={() => {
          if (!deleting) {
            setShowDelete(false);
            setSelectedFeedback(null);
          }
        }}
        onConfirm={handleDeleteConfirm}
        title="Delete Feedback"
        description="Are you sure you want to delete this feedback? This action cannot be undone."
        confirmText="Delete"
        isDestructive={true}
        loading={deleting}
      />
    </PageWrapper>
  );
};

export default FeedbackReview;
