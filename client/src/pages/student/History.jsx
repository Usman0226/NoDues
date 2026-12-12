import React, { useMemo, useState } from 'react';
import PageWrapper from '../../components/layout/PageWrapper';
import Badge from '../../components/ui/Badge';
import { useApi } from '../../hooks/useApi';
import { getStudentHistory } from '../../api/student';
import { 
  History as HistoryIcon, 
  Calendar, 
  ChevronRight, 
  FileCheck,
  Search,
  AlertCircle
} from 'lucide-react';
import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';

const History = () => {
  const { data, loading, error } = useApi(getStudentHistory);
  const [searchQuery, setSearchQuery] = useState('');
  const records = useMemo(() => data?.data || [], [data?.data]);
  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return records;
    return records.filter((record) => {
      const year = String(record.academicYear || '').toLowerCase();
      const cls = String(record.className || '').toLowerCase();
      const sem = record.semester ? `semester ${record.semester}` : '';
      const status = String(record.status || '').toLowerCase();
      return year.includes(q) || cls.includes(q) || sem.includes(q) || status.includes(q);
    });
  }, [records, searchQuery]);

  if (loading && !data) {
    return (
      <PageWrapper title="History" subtitle="Loading your academic records...">
        <div className="space-y-4 animate-pulse">
          {[1, 2, 3].map(i => (
            <div key={i} className="h-24 bg-zinc-50 rounded-2xl border border-zinc-100" />
          ))}
        </div>
      </PageWrapper>
    );
  }

  if (error && !data) {
    return (
      <PageWrapper title="Clearance History" subtitle="Archive of all academic clearance cycles">
        <div className="p-6 rounded-2xl bg-red-50 border border-red-200 text-center space-y-2">
          <AlertCircle className="mx-auto text-status-due" size={32} />
          <p className="text-sm font-bold text-red-900">{error}</p>
        </div>
      </PageWrapper>
    );
  }

  return (
    <PageWrapper 
      title="Clearance History" 
      subtitle="Archive of all academic clearance cycles"
    >
      <div className="flex-1 flex flex-col pb-6">
        {records.length > 0 && (
          <div className="relative group max-w-md mb-6">
            <div className="absolute inset-y-0 left-4 flex items-center pointer-events-none">
              <Search className="text-indigo-600 group-focus-within:text-indigo-700 transition-colors" size={16} />
            </div>
            <input 
              type="text" 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by session, class, or semester..."
              className="w-full bg-white border-2 border-indigo-200/90 rounded-xl py-3 pl-12 pr-4 text-xs font-bold text-navy placeholder:text-slate-500 focus:outline-none focus:ring-4 focus:ring-indigo-500/15 focus:border-indigo-600 transition-all shadow-xs"
            />
          </div>
        )}

        {filteredRecords.length > 0 ? (
          <div className="grid grid-cols-1 gap-5">
            {filteredRecords.map((record, i) => (
              <motion.div
                key={record.requestId}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.05 }}
              >
                <Link 
                  to={`/student/history/${record.requestId}`}
                  className="block bg-white border border-zinc-100 rounded-2xl p-5 sm:p-7 group hover:shadow-2xl hover:shadow-navy/5 transition-all duration-500 active:scale-[0.98] relative overflow-hidden"
                >
                  {/* Visual Flair */}
                  <div className="absolute top-0 right-0 w-24 h-24 bg-zinc-500/5 blur-2xl rounded-full opacity-0 group-hover:opacity-100 transition-opacity" />
                  
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6">
                    <div className="flex items-center gap-6">
                      <div className="h-14 w-14 bg-zinc-50 rounded-xl flex items-center justify-center text-zinc-300 group-hover:bg-navy/5 group-hover:text-navy transition-all duration-500 shrink-0 border border-zinc-100 shadow-sm">
                        <FileCheck size={26} />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                          <span className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-400">SESSION {record.academicYear || 'N/A'}</span>
                          <div className="h-1 w-1 rounded-full bg-zinc-200" />
                          <span className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-400">{record.className || 'N/A'}</span>
                        </div>
                        <h3 className="text-lg sm:text-xl font-black text-navy tracking-tight truncate mb-1">
                          {record.semester ? `Semester ${record.semester}` : (record.className || 'Academic Cycle')}
                        </h3>
                        <div className="flex items-center gap-2">
                          <Calendar size={12} className="text-zinc-300" />
                          <span className="text-[10px] font-black text-zinc-400 uppercase tracking-widest">
                            Archived {new Date(record.createdAt).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-6 border-t sm:border-t-0 pt-4 sm:pt-0 border-zinc-50">
                      <div className="flex flex-col items-start sm:items-end gap-1.5">
                        <Badge status={record.status} />
                        {record.overrideRemark && (
                          <span className="text-[8px] font-black uppercase tracking-widest text-indigo-500 bg-indigo-50/50 px-2 py-1 rounded-lg border border-indigo-100/50">Dept. Exception</span>
                        )}
                      </div>
                      <div className="h-11 w-11 bg-zinc-50 rounded-xl flex items-center justify-center text-zinc-300 group-hover:bg-navy group-hover:text-white transition-all duration-500 shadow-sm border border-zinc-100">
                        <ChevronRight size={20} />
                      </div>
                    </div>
                  </div>
                </Link>
              </motion.div>
            ))}
          </div>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center py-6 px-4">
            <motion.div 
              initial={{ scale: 0.85, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ duration: 0.3 }}
              className="h-16 w-16 sm:h-20 sm:w-20 rounded-2xl bg-gradient-to-b from-zinc-50 to-zinc-100 flex items-center justify-center mb-5 border border-zinc-200/80 shadow-sm"
            >
              <HistoryIcon size={28} className="text-zinc-400" />
            </motion.div>
            <h2 className="text-xl sm:text-2xl font-black text-navy tracking-tight mb-2">
              {searchQuery.trim() ? 'No Matching Records' : 'No History Found'}
            </h2>
            <p className="max-w-[280px] sm:max-w-[320px] text-xs sm:text-sm font-medium text-muted-foreground mx-auto leading-relaxed">
              {searchQuery.trim()
                ? 'No archived clearance cycles match your search query.'
                : 'Once an academic clearance cycle is completed and archived, it will be cataloged here.'}
            </p>
            {searchQuery.trim() && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="mt-4 px-4 py-2 rounded-full bg-navy/5 hover:bg-navy/10 text-navy text-xs font-black uppercase tracking-wider transition-colors cursor-pointer"
              >
                Clear Search
              </button>
            )}
          </div>
        )}
      </div>
    </PageWrapper>
  );
};

export default History;
