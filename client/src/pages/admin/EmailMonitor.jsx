import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Navigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  Mail,
  Activity,
  CheckCircle2,
  XCircle,
  Server,
  ShieldAlert,
  History,
  RefreshCw,
  Send,
  AlertCircle,
  Clock,
  Layers,
  Eye,
  Users,
  Zap,
} from 'lucide-react';
import toast from 'react-hot-toast';
import PageWrapper from '../../components/layout/PageWrapper';
import Table from '../../components/ui/Table';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import { useAuth } from '../../hooks/useAuth';
import { ROLES } from '../../utils/constants';
import {
  getEmailStatus,
  getEmailLogs,
  runConnectivityTest,
  sendTestEmail,
} from '../../api/email';

const STATUS_TABS = [
  { id: 'all', label: 'All Logs', icon: Layers },
  { id: 'success', label: 'Delivered', icon: CheckCircle2 },
  { id: 'failure', label: 'Failed', icon: XCircle },
];

const formatTimestamp = (value) => {
  if (!value) return '-';
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value));
  } catch {
    return '-';
  }
};

const formatRelativeTime = (isoDate) => {
  if (!isoDate) return 'Not tested yet';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoDate).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  return `${Math.floor(diffSec / 3600)}h ago`;
};

const EmailMonitor = () => {
  const { user } = useAuth();

  // Provider status & connectivity diagnostics
  const [stats, setStats] = useState(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState(null);
  const [diagResults, setDiagResults] = useState({});
  const [lastTestedAt, setLastTestedAt] = useState(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [retestingId, setRetestingId] = useState(null);

  // Logs table, filters & pagination
  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(true);
  const [logsError, setLogsError] = useState(null);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState('all');
  const [providerFilter, setProviderFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [searchValue, setSearchValue] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  // Modals
  const [detailLog, setDetailLog] = useState(null);
  const [showSendTest, setShowSendTest] = useState(false);
  const [testRecipient, setTestRecipient] = useState('');
  const [testAccountId, setTestAccountId] = useState('');
  const [sendingTest, setSendingTest] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev !== searchValue) setPage(1);
        return searchValue;
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [searchValue]);

  const applyConnectivitySnapshot = useCallback((snapshot) => {
    if (!snapshot || !Array.isArray(snapshot.results)) return;
    const mapped = {};
    snapshot.results.forEach((item) => {
      if (item.id) mapped[item.id] = item;
    });
    setDiagResults(mapped);
    if (snapshot.testedAt) setLastTestedAt(snapshot.testedAt);
  }, []);

  const fetchStats = useCallback(async () => {
    try {
      setStatsLoading(true);
      setStatsError(null);
      const res = await getEmailStatus();
      setStats(res.data);
      if (res.data?.lastConnectivityCheck) {
        applyConnectivitySnapshot(res.data.lastConnectivityCheck);
      }
    } catch (err) {
      setStatsError(err?.message || 'Failed to load email provider status');
    } finally {
      setStatsLoading(false);
    }
  }, [applyConnectivitySnapshot]);

  const fetchLogs = useCallback(async () => {
    try {
      setLogsLoading(true);
      setLogsError(null);
      const params = {
        page,
        limit,
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(providerFilter !== 'all' ? { provider: providerFilter } : {}),
        ...(roleFilter !== 'all' ? { role: roleFilter } : {}),
        ...(debouncedSearch.trim() ? { search: debouncedSearch.trim() } : {}),
      };
      const res = await getEmailLogs(params);
      setLogs(Array.isArray(res.data) ? res.data : []);
      setTotal(res.pagination?.total ?? 0);
    } catch (err) {
      setLogsError(err?.message || 'Failed to load email delivery logs');
    } finally {
      setLogsLoading(false);
    }
  }, [page, limit, statusFilter, providerFilter, roleFilter, debouncedSearch]);

  useEffect(() => {
    if (user?.role === ROLES.ADMIN) {
      fetchStats();
    }
  }, [fetchStats, user?.role]);

  useEffect(() => {
    if (user?.role === ROLES.ADMIN) {
      fetchLogs();
    }
  }, [fetchLogs, user?.role]);

  const handleRunConnectivityTest = async (singleAccountId = null) => {
    if (diagLoading || retestingId) return;
    if (singleAccountId) {
      setRetestingId(singleAccountId);
    } else {
      setDiagLoading(true);
    }

    try {
      const res = await runConnectivityTest(singleAccountId);
      const payload = res.data || {};
      const results = Array.isArray(payload.results) ? payload.results : [];

      if (results.length === 0) {
        toast.error('No email accounts are configured to test');
        return;
      }

      setDiagResults((prev) => {
        const next = { ...prev };
        results.forEach((r) => {
          if (r.id) next[r.id] = r;
        });
        return next;
      });
      setLastTestedAt(payload.testedAt || new Date().toISOString());

      const failed = results.filter((r) => r.status === 'error');
      if (failed.length > 0) {
        toast.error(`${failed.length} of ${results.length} account(s) failed connectivity verification`);
      } else {
        toast.success(
          singleAccountId
            ? `${results[0].label} verified (${results[0].latencyMs}ms)`
            : `All ${results.length} email account(s) verified successfully`
        );
      }
    } catch (err) {
      toast.error(err?.message || 'Connectivity diagnostic test failed');
    } finally {
      setDiagLoading(false);
      setRetestingId(null);
    }
  };

  const openSendTestModal = () => {
    setTestRecipient(user?.email || '');
    setTestAccountId('');
    setShowSendTest(true);
  };

  const handleSendTestSubmit = async (e) => {
    e.preventDefault();
    const trimmed = testRecipient.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      toast.error('Please enter a valid recipient email address');
      return;
    }

    setSendingTest(true);
    try {
      const res = await sendTestEmail({
        recipient: trimmed,
        ...(testAccountId ? { accountId: testAccountId } : {}),
      });
      const result = res.data || {};
      toast.success(
        `Test email delivered via ${result.provider === 'BREVO_API' ? 'Brevo API' : 'SMTP'} (${result.latencyMs}ms)`
      );
      setShowSendTest(false);
      await Promise.all([fetchStats(), fetchLogs()]);
    } catch (err) {
      toast.error(err?.message || 'Failed to deliver test email');
      await Promise.all([fetchStats(), fetchLogs()]);
    } finally {
      setSendingTest(false);
    }
  };

  const clearAllFilters = () => {
    setStatusFilter('all');
    setProviderFilter('all');
    setRoleFilter('all');
    setSearchValue('');
    setDebouncedSearch('');
    setPage(1);
  };

  const hasActiveFilters =
    statusFilter !== 'all' ||
    providerFilter !== 'all' ||
    roleFilter !== 'all' ||
    Boolean(debouncedSearch.trim());

  const accounts = useMemo(() => stats?.accounts || [], [stats]);
  const summary = useMemo(() => stats?.summary || {}, [stats]);

  const connectivitySummary = useMemo(() => {
    if (accounts.length === 0) return { tested: 0, connected: 0, failed: 0 };
    let tested = 0;
    let connected = 0;
    let failed = 0;
    accounts.forEach((acc) => {
      const diag = diagResults[acc.id];
      if (diag) {
        tested += 1;
        if (diag.status === 'connected') connected += 1;
        else failed += 1;
      }
    });
    return { tested, connected, failed };
  }, [accounts, diagResults]);

  const columns = useMemo(
    () => [
      {
        key: 'recipient',
        label: 'Recipient',
        render: (v) => (
          <span className="font-bold text-navy truncate block max-w-[220px]" title={v}>
            {v}
          </span>
        ),
      },
      {
        key: 'subject',
        label: 'Subject',
        render: (v, row) => (
          <div className="max-w-[260px]">
            <p className="text-xs font-semibold text-navy truncate" title={v}>
              {v}
            </p>
            <span className="text-[10px] font-black uppercase tracking-wider text-zinc-400">
              {row.role || 'system'}
            </span>
          </div>
        ),
      },
      {
        key: 'accountLabel',
        label: 'Sender Provider',
        render: (v, row) => {
          const isBrevo = row.provider === 'BREVO_API' || row.accountIndex < 0;
          const isNone = row.provider === 'NONE';
          return (
            <div className="flex flex-col">
              <span className="text-[11px] font-bold text-navy">
                {v || (isBrevo ? `Brevo API ${Math.abs(row.accountIndex)}` : `SMTP Account ${row.accountIndex + 1}`)}
              </span>
              <span className="text-[9px] font-black uppercase tracking-widest text-zinc-400">
                {isNone ? 'Unavailable' : isBrevo ? 'Brevo API' : 'SMTP Relay'}
                {typeof row.latencyMs === 'number' ? ` · ${row.latencyMs}ms` : ''}
              </span>
            </div>
          );
        },
      },
      {
        key: 'status',
        label: 'Status',
        render: (v, row) => (
          <div className="flex items-center gap-2">
            <Badge status={v === 'success' ? 'cleared' : 'failed'}>
              {v === 'success' ? 'DELIVERED' : 'FAILED'}
            </Badge>
            {v === 'failure' && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setDetailLog(row);
                }}
                className="p-1 hover:bg-red-50 text-red-500 rounded-full transition-colors cursor-pointer"
                title="Inspect Failure Reason"
                aria-label="Inspect failure reason"
              >
                <ShieldAlert size={14} />
              </button>
            )}
          </div>
        ),
      },
      {
        key: 'timestamp',
        label: 'Sent At',
        render: (v) => (
          <span className="text-[11px] font-semibold text-zinc-500 tabular-nums whitespace-nowrap">
            {formatTimestamp(v)}
          </span>
        ),
      },
      {
        key: 'actions',
        label: '',
        sortable: false,
        align: 'right',
        render: (_, row) => (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setDetailLog(row);
            }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors cursor-pointer"
            title="View Log Details"
            aria-label="View email log details"
          >
            <Eye size={16} />
          </button>
        ),
      },
    ],
    []
  );

  if (!user || user.role !== ROLES.ADMIN) {
    return <Navigate to="/unauthorized" replace />;
  }

  return (
    <PageWrapper
      title="Email System"
      subtitle="Monitor Brevo & SMTP delivery, quota utilization, and live connectivity"
      headerActions={
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={openSendTestModal}
            disabled={statsLoading || accounts.length === 0}
          >
            <Send size={13} /> Send Test Email
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => handleRunConnectivityTest(null)}
            loading={diagLoading}
            disabled={statsLoading}
          >
            <Activity size={13} /> Run Connectivity Test
          </Button>
        </div>
      }
    >
      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-8">
        <div className="surface-panel p-4 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-zinc-400">
              Configured Providers
            </p>
            <p className="text-2xl font-black text-navy mt-1">
              {statsLoading ? '—' : `${summary.activeAccounts ?? 0}/${summary.totalAccounts ?? 0}`}
            </p>
            <p className="text-[10px] font-bold text-zinc-400 mt-0.5">
              {statsLoading
                ? 'Loading...'
                : `${summary.brevoAccounts ?? 0} Brevo · ${summary.smtpAccounts ?? 0} SMTP`}
            </p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <Server size={18} />
          </div>
        </div>

        <div className="surface-panel p-4 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-zinc-400">
              Sent Today
            </p>
            <p className="text-2xl font-black text-navy mt-1">
              {statsLoading ? '—' : (summary.sentTodaySuccess ?? summary.totalSent ?? 0)}
            </p>
            <p className="text-[10px] font-bold text-zinc-400 mt-0.5">
              {statsLoading ? 'Loading...' : `${summary.totalRemaining ?? 0} quota remaining`}
            </p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <Mail size={18} />
          </div>
        </div>

        <div className="surface-panel p-4 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-zinc-400">
              24h Failures
            </p>
            <p className="text-2xl font-black text-navy mt-1">
              {statsLoading ? '—' : (summary.last24hFailed ?? 0)}
            </p>
            <p className="text-[10px] font-bold text-zinc-400 mt-0.5">
              {statsLoading ? 'Loading...' : `${summary.failureRate24h ?? 0}% error rate`}
            </p>
          </div>
          <div className="h-10 w-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
            <ShieldAlert size={18} />
          </div>
        </div>

        <div className="surface-panel p-4 flex items-center justify-between">
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-zinc-400">
              Connectivity
            </p>
            <p className="text-2xl font-black text-navy mt-1">
              {connectivitySummary.tested > 0
                ? `${connectivitySummary.connected}/${connectivitySummary.tested}`
                : 'Untested'}
            </p>
            <p className="text-[10px] font-bold text-zinc-400 mt-0.5">
              {formatRelativeTime(lastTestedAt)}
            </p>
          </div>
          <div
            className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 ${
              connectivitySummary.failed > 0
                ? 'bg-red-50 text-red-600'
                : connectivitySummary.connected > 0
                ? 'bg-emerald-50 text-emerald-600'
                : 'bg-slate-100 text-slate-500'
            }`}
          >
            <Zap size={18} />
          </div>
        </div>
      </div>

      {/* Configured Accounts Section */}
      <div className="flex items-center justify-between gap-4 mb-4">
        <h2 className="text-sm font-black text-navy uppercase tracking-[0.2em] flex items-center gap-2">
          <Server size={14} className="text-gold" /> Configured Email Accounts
        </h2>
        <button
          type="button"
          onClick={fetchStats}
          disabled={statsLoading}
          className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-navy/50 hover:text-navy transition-colors cursor-pointer disabled:opacity-50"
        >
          <RefreshCw size={12} className={statsLoading ? 'animate-spin' : ''} /> Refresh Status
        </button>
      </div>

      {statsError ? (
        <div className="mb-10 text-center py-12 bg-white rounded-2xl border border-red-200 shadow-sm px-6">
          <AlertCircle className="mx-auto text-red-500 mb-3" size={40} />
          <h3 className="text-base font-black text-navy mb-1">Unable to Load Provider Status</h3>
          <p className="text-sm text-muted-foreground font-medium mb-5">{statsError}</p>
          <Button size="sm" onClick={fetchStats}>
            Try Again
          </Button>
        </div>
      ) : statsLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 mb-10">
          {[1, 2, 3].map((idx) => (
            <div key={idx} className="bg-white rounded-2xl p-6 border border-muted shadow-sm animate-pulse space-y-4">
              <div className="flex justify-between">
                <div className="h-4 w-24 bg-zinc-200 rounded" />
                <div className="h-5 w-16 bg-zinc-200 rounded-full" />
              </div>
              <div className="h-4 w-44 bg-zinc-200 rounded" />
              <div className="h-2 w-full bg-zinc-100 rounded-full" />
            </div>
          ))}
        </div>
      ) : accounts.length === 0 ? (
        <div className="mb-10 py-14 px-6 bg-white rounded-2xl border border-dashed border-zinc-300 flex flex-col items-center justify-center text-center">
          <ShieldAlert size={44} className="text-navy/20 mb-3" />
          <p className="text-navy font-black text-base">No Email Providers Configured</p>
          <p className="text-xs text-muted-foreground mt-2 max-w-md leading-relaxed">
            Configure <code className="px-1.5 py-0.5 bg-zinc-100 rounded font-mono">BREVO_API_KEY</code> for HTTPS delivery (recommended for Render/cloud) or{' '}
            <code className="px-1.5 py-0.5 bg-zinc-100 rounded font-mono">SMTP_USER</code> /{' '}
            <code className="px-1.5 py-0.5 bg-zinc-100 rounded font-mono">SMTP_PASS</code> for SMTP failover.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 mb-10">
          {accounts.map((acc) => {
            const diag = diagResults[acc.id];
            const pct = acc.limit > 0 ? Math.min((acc.sent / acc.limit) * 100, 100) : 0;
            const barColor =
              acc.exhausted
                ? 'bg-red-500'
                : pct >= 75
                ? 'bg-amber-500'
                : 'bg-emerald-500';

            return (
              <div
                key={acc.id}
                className="bg-white rounded-2xl p-6 border border-zinc-200/80 shadow-sm flex flex-col justify-between gap-4 hover:border-indigo-200 transition-colors"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-4">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded-md bg-navy/5 text-navy text-[9px] font-black uppercase tracking-wider">
                        #{acc.priority}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider ${
                          acc.provider === 'BREVO_API'
                            ? 'bg-indigo-50 text-indigo-700 border border-indigo-100'
                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                        }`}
                      >
                        {acc.provider === 'BREVO_API' ? 'Brevo API' : 'SMTP'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                      <Badge status={acc.exhausted ? 'exhausted' : 'cleared'}>
                        {acc.exhausted ? 'EXHAUSTED' : 'ACTIVE'}
                      </Badge>
                    </div>
                  </div>

                  <p className="text-[10px] font-black text-navy/40 uppercase tracking-widest mb-1">
                    {acc.label}
                  </p>
                  <p className="text-sm font-bold text-navy truncate" title={acc.user}>
                    {acc.user}
                  </p>
                  <p className="text-[11px] font-medium text-zinc-500 mt-1 truncate">
                    {acc.provider === 'BREVO_API'
                      ? `Sender: ${acc.senderName || 'No-Due Portal'}${diag?.plan ? ` · Plan: ${diag.plan}` : ''}`
                      : `${acc.host}:${acc.port} (${acc.secure ? 'TLS' : 'STARTTLS'})`}
                  </p>
                </div>

                <div className="space-y-3">
                  {/* Connectivity Diagnostic Result */}
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-100">
                    <div className="flex items-center gap-2">
                      {diag ? (
                        <Badge status={diag.status === 'connected' ? 'connected' : 'failed'}>
                          {diag.status === 'connected'
                            ? `CONNECTED · ${diag.latencyMs}ms`
                            : 'CONN FAILED'}
                        </Badge>
                      ) : (
                        <Badge status="untested">UNTESTED</Badge>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRunConnectivityTest(acc.id)}
                      disabled={diagLoading || retestingId === acc.id}
                      className="text-[10px] font-black uppercase tracking-widest text-indigo-600 hover:text-indigo-800 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
                    >
                      <RefreshCw
                        size={11}
                        className={retestingId === acc.id ? 'animate-spin' : ''}
                      />
                      {retestingId === acc.id ? 'Testing' : 'Test'}
                    </button>
                  </div>

                  {diag?.status === 'error' && (
                    <div className="rounded-xl bg-red-50 border border-red-200/80 px-3 py-2 text-[11px] text-red-800">
                      <span className="font-black uppercase tracking-wider text-[9px] block text-red-600 mb-0.5">
                        {diag.code || 'CONNECTION_ERROR'}
                      </span>
                      <p className="font-medium leading-snug break-words">{diag.error}</p>
                    </div>
                  )}

                  {/* Daily Quota Bar */}
                  <div className="space-y-1.5">
                    <div className="flex justify-between items-end">
                      <span className="text-[10px] font-bold text-muted-foreground uppercase tracking-tight">
                        Daily Quota
                      </span>
                      <span className="text-xs font-black text-navy tabular-nums">
                        {acc.sent} / {acc.limit}
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-zinc-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all duration-700 ${barColor}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Email History Section */}
      <div className="mb-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-navy/5 flex items-center justify-center shrink-0">
            <History size={16} className="text-navy" />
          </div>
          <div>
            <h2 className="text-base font-black text-navy tracking-tight">Email Delivery History</h2>
            <p className="text-[11px] font-medium text-zinc-500">
              Audit trail of outbound credentials, notifications, and diagnostic emails
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Status Filter Tabs */}
          <div className="overflow-x-auto no-scrollbar">
            <div className="h-10 flex items-center gap-1 bg-white border border-zinc-200/80 p-1 rounded-full w-fit shadow-sm">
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
                    className={`h-8 px-3.5 rounded-full text-[10px] font-black uppercase tracking-[0.14em] transition-all relative whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
                      active ? 'text-white' : 'text-zinc-500 hover:text-indigo-600'
                    }`}
                  >
                    {active && (
                      <motion.div
                        layoutId="activeEmailLogStatusFilter"
                        className="absolute inset-0 bg-indigo-600 rounded-full shadow-sm"
                        transition={{ type: 'spring', bounce: 0.2, duration: 0.4 }}
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-1.5">
                      <Icon size={12} />
                      <span>{tab.label}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Provider Filter */}
          <div className="h-10 inline-flex items-center gap-2 px-3.5 bg-white rounded-full border border-zinc-200/80 shadow-sm">
            <Server size={13} className="text-zinc-400 shrink-0" />
            <select
              value={providerFilter}
              onChange={(e) => {
                setProviderFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by provider"
              className="text-[10px] font-black uppercase tracking-widest text-navy bg-transparent outline-none cursor-pointer"
            >
              <option value="all">All Providers</option>
              <option value="BREVO_API">Brevo API</option>
              <option value="SMTP">SMTP</option>
              <option value="NONE">Unrouted</option>
            </select>
          </div>

          {/* Role Filter */}
          <div className="h-10 inline-flex items-center gap-2 px-3.5 bg-white rounded-full border border-zinc-200/80 shadow-sm">
            <Users size={13} className="text-zinc-400 shrink-0" />
            <select
              value={roleFilter}
              onChange={(e) => {
                setRoleFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by role"
              className="text-[10px] font-black uppercase tracking-widest text-navy bg-transparent outline-none cursor-pointer"
            >
              <option value="all">All Roles</option>
              <option value="faculty">Faculty</option>
              <option value="student">Student</option>
              <option value="admin">Admin</option>
              <option value="system">System</option>
            </select>
          </div>

          <button
            type="button"
            onClick={fetchLogs}
            disabled={logsLoading}
            title="Refresh email logs"
            aria-label="Refresh email logs"
            className="h-10 w-10 rounded-full bg-white border border-zinc-200/80 text-zinc-500 hover:text-indigo-600 hover:border-indigo-200 flex items-center justify-center transition-all shadow-sm cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={16} className={logsLoading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {logsError ? (
        <div className="text-center py-16 bg-white rounded-2xl border border-zinc-200/80 shadow-sm px-6">
          <AlertCircle className="mx-auto text-red-500 mb-3" size={40} />
          <h3 className="text-base font-black text-navy mb-1">Unable to Load Email History</h3>
          <p className="text-sm text-muted-foreground font-medium mb-5">{logsError}</p>
          <Button size="sm" onClick={fetchLogs}>
            Try Again
          </Button>
        </div>
      ) : logs.length === 0 && !logsLoading ? (
        <div className="text-center py-16 bg-white rounded-2xl border border-zinc-200/80 shadow-sm px-6">
          <Mail className="mx-auto text-slate-300 mb-3" size={40} />
          <h3 className="text-base font-black text-navy mb-1">No Email Logs Found</h3>
          <p className="text-sm text-muted-foreground font-medium max-w-sm mx-auto">
            {hasActiveFilters
              ? 'No email delivery events match your current filters or search query.'
              : 'Outbound email attempts and diagnostic tests will appear here.'}
          </p>
          {hasActiveFilters && (
            <Button variant="ghost" size="sm" className="mt-4" onClick={clearAllFilters}>
              Clear All Filters
            </Button>
          )}
        </div>
      ) : (
        <Table
          columns={columns}
          data={logs}
          loading={logsLoading}
          skeletonRows={8}
          searchable
          searchPlaceholder="Search recipient, subject, or actor..."
          searchValue={searchValue}
          onSearchChange={setSearchValue}
          onRowClick={(row) => setDetailLog(row)}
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

      {/* Email Log Detail / Failure Modal */}
      <Modal
        isOpen={Boolean(detailLog)}
        onClose={() => setDetailLog(null)}
        title={detailLog?.status === 'failure' ? 'Email Delivery Failure' : 'Email Delivery Details'}
        size="md"
      >
        {detailLog && (
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-3">
              <Badge status={detailLog.status === 'success' ? 'cleared' : 'failed'}>
                {detailLog.status === 'success' ? 'DELIVERED' : 'FAILED'}
              </Badge>
              <span className="text-xs font-semibold text-zinc-500 flex items-center gap-1.5">
                <Clock size={13} />
                {formatTimestamp(detailLog.timestamp)}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 rounded-xl border border-slate-200/80 p-4">
              <div className="sm:col-span-2">
                <p className="text-[10px] font-black uppercase tracking-wider text-zinc-400">Recipient</p>
                <p className="font-bold text-navy mt-0.5 break-all">{detailLog.recipient}</p>
              </div>
              <div className="sm:col-span-2">
                <p className="text-[10px] font-black uppercase tracking-wider text-zinc-400">Subject</p>
                <p className="font-semibold text-slate-800 mt-0.5">{detailLog.subject}</p>
              </div>
              <div>
                <p className="text-[10px] font-black uppercase tracking-wider text-zinc-400">Provider / Account</p>
                <p className="font-bold text-navy mt-0.5">
                  {detailLog.accountLabel ||
                    (detailLog.accountIndex < 0
                      ? `Brevo API ${Math.abs(detailLog.accountIndex)}`
                      : `SMTP Account ${detailLog.accountIndex + 1}`)}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-black uppercase tracking-wider text-zinc-400">Role / Triggered By</p>
                <p className="font-bold text-navy mt-0.5 capitalize">
                  {detailLog.role || 'system'} · <span className="font-mono text-[11px]">{detailLog.triggeredBy || 'SYSTEM'}</span>
                </p>
              </div>
            </div>

            {detailLog.status === 'failure' && (
              <div className="space-y-3">
                <div className="bg-red-50 p-4 rounded-xl border border-red-200">
                  <p className="text-[10px] font-black text-red-700 uppercase tracking-widest mb-1.5">
                    Diagnostic Error {detailLog.error?.code ? `(${detailLog.error.code})` : ''}
                  </p>
                  <p className="text-xs font-bold text-red-900 leading-relaxed font-mono break-words">
                    {detailLog.error?.message || 'Unknown delivery error'}
                  </p>
                </div>

                {detailLog.error?.stack && (
                  <div className="bg-zinc-900 p-4 rounded-xl overflow-x-auto">
                    <p className="text-[10px] font-black text-white/40 uppercase tracking-widest mb-2">
                      Trace Log
                    </p>
                    <pre className="text-[10px] text-indigo-200/80 font-mono leading-relaxed whitespace-pre-wrap">
                      {detailLog.error.stack}
                    </pre>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-zinc-100">
              <Button variant="secondary" size="sm" onClick={() => setDetailLog(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Send Test Email Modal */}
      <Modal
        isOpen={showSendTest}
        onClose={() => {
          if (!sendingTest) setShowSendTest(false);
        }}
        title="Send Diagnostic Test Email"
        size="sm"
      >
        <form onSubmit={handleSendTestSubmit} className="space-y-4">
          <p className="text-xs text-zinc-500 leading-relaxed">
            Dispatches a real verification email to confirm end-to-end provider authentication, sender reputation, and quota availability.
          </p>

          <div>
            <label
              htmlFor="test-email-recipient"
              className="block text-[10px] font-black uppercase tracking-[0.18em] text-navy/60 mb-1.5"
            >
              Recipient Email
            </label>
            <input
              id="test-email-recipient"
              type="email"
              required
              value={testRecipient}
              onChange={(e) => setTestRecipient(e.target.value)}
              placeholder="admin@institution.edu"
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-zinc-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400 font-medium text-navy"
            />
          </div>

          <div>
            <label
              htmlFor="test-email-account"
              className="block text-[10px] font-black uppercase tracking-[0.18em] text-navy/60 mb-1.5"
            >
              Delivery Route
            </label>
            <select
              id="test-email-account"
              value={testAccountId}
              onChange={(e) => setTestAccountId(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-zinc-200 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400 font-semibold text-navy"
            >
              <option value="">Auto Failover (Recommended)</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.label} — {acc.user} ({acc.provider === 'BREVO_API' ? 'Brevo' : 'SMTP'})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-zinc-100">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={sendingTest}
              onClick={() => setShowSendTest(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={sendingTest}>
              <Send size={13} /> Send Test Email
            </Button>
          </div>
        </form>
      </Modal>
    </PageWrapper>
  );
};

export default EmailMonitor;
