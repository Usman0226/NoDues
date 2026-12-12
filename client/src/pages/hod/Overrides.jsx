import React, { useState, useEffect, useMemo } from 'react';
import PageWrapper from '../../components/layout/PageWrapper';
import Table from '../../components/ui/Table';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import {
  Shield,
  Search,
  Clock,
  FileText,
  RefreshCw,
} from 'lucide-react';
import { useApi } from '../../hooks/useApi';
import { getHodDues } from '../../api/hod';
import { useUI } from '../../hooks/useUI';
import { toast } from 'react-hot-toast';

const sanitizeCsvCell = (value) => {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
};

const COLUMNS = [
  {
    key: 'rollNo',
    label: 'Roll No',
    render: (v) => <span className="font-mono text-[10px] font-black text-navy">{v}</span>,
  },
  {
    key: 'name',
    label: 'Student Name',
    render: (v) => <span className="font-bold text-xs">{v}</span>,
  },
  {
    key: 'className',
    label: 'Class',
    render: (v) => <span className="text-xs">{v || '—'}</span>,
  },
  {
    key: 'dueCount',
    label: 'Cleared Dues',
    render: (v) => (
      <span className="text-xs font-bold text-muted-foreground">
        {v} {v === 1 ? 'due' : 'dues'} cleared
      </span>
    ),
  },
  {
    key: 'overrideRemark',
    label: 'Override Log',
    render: (v, row) => (
      <div className="flex flex-col gap-0.5">
        <span className="text-xs text-blue-600 font-medium italic truncate max-w-[240px]" title={v || ''}>
          "{v || 'Manual clearance override'}"
        </span>
        <span className="text-[9px] font-bold tracking-widest uppercase text-muted-foreground flex items-center gap-1">
          <Clock size={8} /> {row.overriddenAt ? new Date(row.overriddenAt).toLocaleDateString() : '—'}
        </span>
      </div>
    ),
  },
  {
    key: 'status',
    label: 'Result',
    render: () => <Badge status="hod_override" />,
  },
];

const Overrides = () => {
  const [searchValue, setSearchValue] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [exporting, setExporting] = useState(false);
  const { showGlobalLoader } = useUI();

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchValue.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchValue]);

  const queryParams = useMemo(
    () => ({
      status: 'hod_override',
      page,
      limit,
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
    }),
    [page, limit, debouncedSearch]
  );

  const {
    data: response,
    loading,
    error,
    request: fetchOverrides,
  } = useApi(getHodDues, {
    queryKey: ['hod-overrides', queryParams],
    params: queryParams,
    immediate: true,
  });

  const total = response?.pagination?.total || 0;

  const overrides = useMemo(() => {
    if (!response?.data) return [];
    return response.data.map((req) => ({
      id: req.requestId,
      rollNo: req.rollNo,
      name: req.name,
      className: req.className,
      dueCount: req.dues?.length || 1,
      overrideRemark: req.overrideRemark,
      overriddenAt: req.overriddenAt,
      status: 'hod_override',
    }));
  }, [response?.data]);

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const exportLimit = Math.min(Math.max(total || 100, 100), 1000);
      const res = await getHodDues({
        status: 'hod_override',
        page: 1,
        limit: exportLimit,
        ...(debouncedSearch ? { search: debouncedSearch } : {}),
      });
      const rows = res?.data || overrides;
      if (!rows.length) {
        toast.error('No override records available to export');
        return;
      }

      const headers = ['Roll No', 'Student Name', 'Class', 'Cleared Dues', 'Override Remark', 'Overridden At', 'Result'];
      const lines = [
        headers.map(sanitizeCsvCell).join(','),
        ...rows.map((r) =>
          [
            r.rollNo,
            r.name,
            r.className || '',
            r.dues?.length ?? r.dueCount ?? 1,
            r.overrideRemark || '',
            r.overriddenAt ? new Date(r.overriddenAt).toISOString() : '',
            'HoD Cleared',
          ]
            .map(sanitizeCsvCell)
            .join(',')
        ),
      ];

      const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `hod-override-audit-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      toast.success(`Exported ${rows.length} override audit record${rows.length === 1 ? '' : 's'}`);
    } catch (err) {
      toast.error(err?.message || 'Failed to export override audit CSV');
    } finally {
      setExporting(false);
    }
  };

  return (
    <PageWrapper
      title="Override History"
      subtitle="Audit log of all department-level manual clearances"
    >
      <div className="bg-blue-50 border border-blue-100 rounded-xl p-6 mb-8 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-5">
          <div className="h-12 w-12 rounded-xl bg-blue-100 flex items-center justify-center shrink-0">
            <Shield size={24} className="text-blue-600" />
          </div>
          <div>
            <h2 className="text-blue-900 font-bold mb-0.5">Override Audit Summary</h2>
            <p className="text-blue-700 text-xs">
              Total of <span className="font-bold underline">{total}</span> manual department override{total === 1 ? '' : 's'} recorded.
            </p>
          </div>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={handleExportCsv}
          loading={exporting}
          disabled={loading || total === 0}
        >
          <FileText size={14} /> Export Audit CSV
        </Button>
      </div>

      {error && (
        <div className="mb-6 p-4 rounded-xl bg-red-50/50 border border-red-100 flex items-center justify-between">
          <p className="text-sm text-red-600 font-medium">{error}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={async () => {
              const hide = showGlobalLoader('Refreshing Overrides Log...');
              await fetchOverrides();
              hide();
            }}
          >
            <RefreshCw size={14} className="mr-2" /> Retry
          </Button>
        </div>
      )}

      <div className="sticky top-0 z-30 bg-offwhite/95 backdrop-blur-md py-2 -mx-1 px-1 mb-4 flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="relative w-full sm:max-w-xs group">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-indigo-600 pointer-events-none" />
          <input
            type="text"
            placeholder="Search by student or roll no..."
            className="w-full h-11 pl-10 pr-4 text-sm bg-white text-navy placeholder:text-slate-500 border-2 border-indigo-200/90 rounded-full focus:outline-none focus:border-indigo-600 focus:ring-4 focus:ring-indigo-500/15 transition-all shadow-xs font-semibold"
            value={searchValue}
            onChange={(e) => setSearchValue(e.target.value)}
          />
        </div>
      </div>

      <Table
        columns={COLUMNS}
        data={overrides}
        loading={loading}
        searchable={false}
        showCount={true}
        emptyMessage="No department overrides match your current filter."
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
    </PageWrapper>
  );
};

export default Overrides;
