import React, { useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import PageWrapper from '../../components/layout/PageWrapper';
import Button from '../../components/ui/Button';
import Badge from '../../components/ui/Badge';
import ConfirmModal from '../../components/ui/ConfirmModal';
import { useApi } from '../../hooks/useApi';
import { getSystemHealth } from '../../api/system';
import { getSyncStatus, syncActiveBatches } from '../../api/batch';
import { getEmailStatus } from '../../api/email';
import { auditMasterContamination, repairMasterContamination } from '../../api/students';
import {
  Activity,
  Database,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Mail,
  Wrench,
  Clock,
  Layers,
  Server,
  ArrowUpRight,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'react-hot-toast';

const formatUptime = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const days = Math.floor(seconds / 86400);
  const hrs = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
};

const SYNC_STATUS_BADGE = {
  done: 'cleared',
  processing: 'in-review',
  pending: 'pending',
  failed: 'failed',
};

const SystemHealth = () => {
  const [syncingAll, setSyncingAll] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [showRepairModal, setShowRepairModal] = useState(false);

  const {
    data: healthRes,
    loading: healthLoading,
    request: fetchHealth,
  } = useApi(getSystemHealth, { queryKey: ['system-health'], silent: true });

  const {
    data: syncRes,
    loading: syncLoading,
    request: fetchSyncStatus,
  } = useApi(getSyncStatus, { queryKey: ['system-sync-status'], silent: true });

  const {
    data: emailRes,
    loading: emailLoading,
    request: fetchEmailStatus,
  } = useApi(getEmailStatus, { queryKey: ['system-email-status'], silent: true });

  const {
    data: repairRes,
    loading: repairLoading,
    request: fetchRepairAudit,
  } = useApi(auditMasterContamination, { queryKey: ['system-master-audit'], silent: true });

  const health = healthRes?.data || null;
  const dbHealthy = healthRes?.checks?.db === 'ok' || health?.status === 'healthy';
  const syncData = syncRes?.data || { counts: { pending: 0, processing: 0, done: 0, failed: 0 }, recentJobs: [] };
  const emailSummary = emailRes?.data?.summary || null;
  const repairAudit = repairRes?.data || null;

  const isRefreshing = healthLoading || syncLoading || emailLoading || repairLoading;

  const handleRefreshAll = useCallback(async () => {
    await Promise.allSettled([
      fetchHealth(),
      fetchSyncStatus(),
      fetchEmailStatus(),
      fetchRepairAudit(),
    ]);
  }, [fetchHealth, fetchSyncStatus, fetchEmailStatus, fetchRepairAudit]);

  const handleSyncActiveBatches = async () => {
    setSyncingAll(true);
    try {
      const res = await syncActiveBatches();
      const d = res?.data || {};
      const updates =
        (d.requestsCreated || 0) +
        (d.requestsUpdated || 0) +
        (d.requestsRemoved || 0) +
        (d.approvalsInserted || 0) +
        (d.approvalsUpdated || 0) +
        (d.approvalsRemoved || 0);
      const checked = d.batchesChecked ?? 0;
      toast.success(
        updates > 0
          ? `Synced ${checked} active batch(es) · ${updates} change(s) converged`
          : checked > 0
            ? `All ${checked} active batch(es) are already synchronized`
            : 'Active batch sync completed'
      );
      await fetchSyncStatus();
    } catch (err) {
      toast.error(err?.message || 'Failed to run active batch reconciliation');
    } finally {
      setSyncingAll(false);
    }
  };

  const handleConfirmRepair = async () => {
    setRepairing(true);
    try {
      const res = await repairMasterContamination();
      const { repaired = 0, unresolvable = [] } = res?.data || {};
      const repairedCount = Array.isArray(repaired) ? repaired.length : Number(repaired) || 0;
      if (repairedCount > 0) {
        toast.success(
          `Moved ${repairedCount} student${repairedCount === 1 ? '' : 's'} to operational classes`
        );
      } else if (unresolvable.length > 0) {
        toast.error(`${unresolvable.length} student(s) could not be matched cleanly`);
      } else {
        toast.success('No contaminated records required changes');
      }
      setShowRepairModal(false);
      await fetchRepairAudit();
    } catch (err) {
      toast.error(err?.message || 'Master curriculum repair failed');
    } finally {
      setRepairing(false);
    }
  };

  return (
    <PageWrapper
      title="System Health & Sync"
      subtitle="Runtime telemetry, persistent batch reconciliation outbox, and data integrity controls"
      headerActions={
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleRefreshAll}
            loading={isRefreshing}
          >
            <RefreshCw size={14} className={isRefreshing ? 'animate-spin' : ''} />
            Refresh Telemetry
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleSyncActiveBatches}
            loading={syncingAll}
          >
            <Layers size={14} />
            Sync Active Batches
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* Top Summary Telemetry Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-white rounded-2xl border border-muted/60 p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="w-10 h-10 rounded-xl bg-navy/5 text-navy flex items-center justify-center">
                <Database size={18} />
              </div>
              <Badge status={healthLoading && !health ? 'untested' : dbHealthy ? 'connected' : 'failed'}>
                {healthLoading && !health ? 'Checking' : dbHealthy ? 'Connected' : 'Down'}
              </Badge>
            </div>
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">API & Database</p>
              <p className="text-xl font-black text-navy tracking-tight mt-0.5">
                {health ? `${formatUptime(health.uptimeSec)} Uptime` : 'Checking...'}
              </p>
              <p className="text-[11px] font-medium text-muted-foreground mt-1">
                {health ? `${health.provider} · ${health.env}` : 'Polling /api/health'}
              </p>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-muted/60 p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                <Activity size={18} />
              </div>
              <Badge
                status={
                  syncData.counts.failed > 0
                    ? 'failed'
                    : syncData.counts.pending > 0 || syncData.counts.processing > 0
                      ? 'pending'
                      : 'cleared'
                }
              >
                {syncData.counts.failed > 0
                  ? `${syncData.counts.failed} Failed`
                  : syncData.counts.pending + syncData.counts.processing > 0
                    ? `${syncData.counts.pending + syncData.counts.processing} Queued`
                    : 'Healthy'}
              </Badge>
            </div>
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Batch Sync Outbox</p>
              <p className="text-xl font-black text-navy tracking-tight mt-0.5">
                {syncData.counts.done ?? 0} Completed
              </p>
              <p className="text-[11px] font-medium text-muted-foreground mt-1">
                {syncData.counts.pending} pending · {syncData.counts.processing} running · {syncData.counts.failed} failed
              </p>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-muted/60 p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <Mail size={18} />
              </div>
              <Badge
                status={
                  !emailSummary
                    ? 'untested'
                    : emailSummary.activeAccounts > 0
                      ? 'connected'
                      : 'exhausted'
                }
              >
                {!emailSummary
                  ? 'Loading'
                  : emailSummary.activeAccounts > 0
                    ? `${emailSummary.activeAccounts}/${emailSummary.totalAccounts} Active`
                    : 'Exhausted'}
              </Badge>
            </div>
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Email Delivery Pool</p>
              <p className="text-xl font-black text-navy tracking-tight mt-0.5">
                {emailSummary ? `${emailSummary.totalRemaining ?? 0} Remaining` : 'Checking...'}
              </p>
              <div className="flex items-center justify-between mt-1">
                <p className="text-[11px] font-medium text-muted-foreground">
                  {emailSummary ? `${emailSummary.failureRate24h ?? 0}% 24h fail rate` : 'Quota telemetry'}
                </p>
                <Link
                  to="/admin/email-monitor"
                  className="text-[10px] font-black uppercase tracking-wider text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-0.5"
                >
                  Inspect <ArrowUpRight size={12} />
                </Link>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-muted/60 p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                <ShieldCheck size={18} />
              </div>
              <Badge
                status={
                  !repairAudit
                    ? 'untested'
                    : repairAudit.total > 0
                      ? 'pending'
                      : 'cleared'
                }
              >
                {!repairAudit ? 'Auditing' : repairAudit.total > 0 ? 'Needs Repair' : 'Clean'}
              </Badge>
            </div>
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Master Blueprint Audit</p>
              <p className="text-xl font-black text-navy tracking-tight mt-0.5">
                {repairAudit ? `${repairAudit.total ?? 0} Misplaced` : 'Scanning...'}
              </p>
              <div className="flex items-center justify-between mt-1 gap-2">
                <p className="text-[11px] font-medium text-muted-foreground truncate">
                  {repairAudit?.total > 0
                    ? 'Students enrolled in master blueprint'
                    : 'All students in operational classes'}
                </p>
                {repairAudit?.total > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowRepairModal(true)}
                    className="text-[10px] font-black uppercase tracking-wider text-amber-700 hover:text-amber-900 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Wrench size={11} /> Repair
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Persistent Sync Outbox Log */}
        <div className="bg-white rounded-2xl border border-muted/60 shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-muted/40 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-navy/5 text-navy flex items-center justify-center">
                <Server size={16} />
              </div>
              <div>
                <h2 className="text-sm font-black text-navy uppercase tracking-wider">Recent Batch Reconciliation Jobs</h2>
                <p className="text-[11px] font-medium text-muted-foreground">
                  Coalesced background & manual outbox tasks synchronizing structural changes into active batches
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 text-[11px] font-bold text-muted-foreground">
              <Clock size={13} />
              <span>Showing latest {syncData.recentJobs?.length || 0} jobs</span>
            </div>
          </div>

          {syncLoading && (!syncData.recentJobs || syncData.recentJobs.length === 0) ? (
            <div className="p-8 space-y-3 animate-pulse">
              {[1, 2, 3].map((row) => (
                <div key={row} className="h-12 bg-zinc-100 rounded-xl" />
              ))}
            </div>
          ) : !syncData.recentJobs || syncData.recentJobs.length === 0 ? (
            <div className="py-12 px-6 text-center space-y-2">
              <CheckCircle2 className="mx-auto text-emerald-500" size={32} />
              <p className="text-sm font-black text-navy">No Sync Jobs Recorded Yet</p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Curriculum, faculty, and student updates automatically enqueue coalesced reconciliation jobs here while batches are active.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-muted/40 bg-zinc-50/70 text-[10px] font-black uppercase tracking-widest text-muted-foreground">
                    <th className="py-3 px-6">Scope / Key</th>
                    <th className="py-3 px-4">Trigger Reason</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Attempts</th>
                    <th className="py-3 px-4">Duration</th>
                    <th className="py-3 px-6 text-right">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-muted/30 text-xs">
                  {syncData.recentJobs.map((job) => (
                    <tr key={job._id || job.dedupeKey} className="hover:bg-zinc-50/60 transition-colors">
                      <td className="py-3.5 px-6 font-bold text-navy">
                        <div className="truncate max-w-[220px]" title={job.dedupeKey}>
                          {job.dedupeKey || `${job.scope}:${job.targetId}`}
                        </div>
                        {job.lastError && (
                          <div className="text-[11px] font-medium text-red-600 mt-0.5 flex items-center gap-1">
                            <AlertTriangle size={11} className="shrink-0" />
                            <span className="truncate max-w-[240px]" title={job.lastError}>{job.lastError}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-zinc-700">
                        {job.reason || 'AUTO_RECONCILE'}
                      </td>
                      <td className="py-3.5 px-4">
                        <Badge status={SYNC_STATUS_BADGE[job.status] || 'pending'}>
                          {job.status}
                        </Badge>
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-zinc-600 tabular-nums">
                        {job.attempts ?? 0}
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-zinc-600 tabular-nums">
                        {Number.isFinite(job.lastDurationMs) ? `${job.lastDurationMs} ms` : '—'}
                      </td>
                      <td className="py-3.5 px-6 text-right text-muted-foreground whitespace-nowrap">
                        {job.updatedAt ? new Date(job.updatedAt).toLocaleString() : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        isOpen={showRepairModal}
        onClose={() => setShowRepairModal(false)}
        onConfirm={handleConfirmRepair}
        title="Repair Master Curriculum Enrollments"
        description={`Move ${repairAudit?.total ?? 0} student${(repairAudit?.total ?? 0) === 1 ? '' : 's'} assigned to Curriculum Master blueprints into their matching operational classes (same department and semester). Active batch clearances remain intact.`}
        confirmText="Run Safe Repair"
        loading={repairing}
      />
    </PageWrapper>
  );
};

export default SystemHealth;
