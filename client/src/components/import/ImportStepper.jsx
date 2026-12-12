import React, { useState, useCallback, useMemo, useEffect } from 'react';
import { 
  Check, 
  Upload, 
  Eye, 
  FileText, 
  AlertCircle, 
  ArrowRight,
  Download,
  AlertTriangle,
  Loader2,
  RefreshCw,
  Search,
  CheckCircle2,
  X,
  Sparkles,
  Users,
  ChevronDown
} from 'lucide-react';
import Button from '../ui/Button';
import FileDropzone from '../ui/FileDropzone';
import Table from '../ui/Table';
import SearchableSelect from '../ui/SearchableSelect';
import ClassPickerCombobox from './ClassPickerCombobox';
import { previewImport, commitImport, getTemplate } from '../../api/import';
import { getClasses, createClass } from '../../api/classes';
import { toast } from 'react-hot-toast';
import { useUI } from '../../hooks/useUI';

const STEPS = [
  { label: 'Upload', icon: Upload },
  { label: 'Preview', icon: Eye },
  { label: 'Confirm', icon: Check },
];

const TYPE_CONFIG = {
  students: {
    title: 'Upload Student List',
    description: 'Upload an Excel or CSV file to add or update students.',
    columns: [
      { name: 'Roll No', required: true },
      { name: 'Full Name', required: true },
      { name: 'Email', required: false },
    ],
    rangeHint: 'Tip: Roll ranges like 25MRA01-60 are expanded automatically.'
  },
  faculty: {
    title: 'Upload Faculty List',
    description: 'Upload an Excel or CSV file with your faculty details.',
    columns: [
      { name: 'Employee ID', required: true },
      { name: 'Full Name', required: true },
      { name: 'Email', required: true },
      { name: 'Department', required: false },
    ]
  },
  subjects: {
    title: 'Upload Subject List',
    description: 'Upload an Excel or CSV file to add courses to the catalog.',
    columns: [
      { name: 'Subject Code', required: true },
      { name: 'Subject Name', required: true },
      { name: 'Semester', required: true },
      { name: 'Elective', required: false },
    ]
  },
  electives: {
    title: 'Upload Student Electives',
    description: 'Upload an Excel or CSV file assigning students to electives.',
    columns: [
      { name: 'Roll No', required: true },
      { name: 'Subject Code', required: true },
    ]
  },
  mentors: {
    title: 'Upload Mentor List',
    description: 'Upload an Excel or CSV file matching students with mentors.',
    columns: [
      { name: 'Roll No', required: true },
      { name: 'Mentor ID', required: true },
    ]
  }
};

const AuxiliarySheetsDropdown = ({ sheets = [], activeSheetName, onSelect }) => {
  const [open, setOpen] = useState(false);
  const ref = React.useRef(null);

  React.useEffect(() => {
    if (!open) return;
    const clickOutside = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', clickOutside);
    return () => document.removeEventListener('mousedown', clickOutside);
  }, [open]);

  if (!sheets.length) return null;

  const activeAux = sheets.find((s) => s.sheetName === activeSheetName);

  return (
    <div className="relative inline-block" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`h-7 px-2.5 rounded-lg text-xs font-semibold border transition-all flex items-center gap-1.5 cursor-pointer select-none ${
          activeAux
            ? 'bg-zinc-800 text-white border-zinc-900 shadow-2xs'
            : 'bg-white text-zinc-600 border-zinc-200 hover:border-zinc-300 hover:text-zinc-900 shadow-2xs'
        }`}
      >
        <span>{activeAux ? `Sheet: ${activeAux.sheetName}` : `Other Sheets (${sheets.length})`}</span>
        <ChevronDown size={11} className={`text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute left-0 mt-1 w-52 rounded-xl bg-white border border-zinc-200/90 shadow-xl z-[1200] overflow-hidden p-1 text-left animate-in fade-in zoom-in-95 duration-100">
          <div className="px-2 py-1 text-[9px] font-black uppercase tracking-wider text-zinc-400">
            Other Sheets
          </div>
          {sheets.map((s) => {
            const count = s.rows?.length || s.valid?.length || s.summary?.total || 0;
            return (
              <button
                key={s.sheetName}
                type="button"
                onClick={() => {
                  onSelect(s.sheetName);
                  setOpen(false);
                }}
                className={`w-full px-2 py-1.5 rounded-md text-xs flex items-center justify-between text-left transition-colors cursor-pointer ${
                  s.sheetName === activeSheetName
                    ? 'bg-indigo-50 text-indigo-950 font-bold'
                    : 'hover:bg-zinc-50 text-zinc-700'
                }`}
              >
                <span className="truncate">{s.sheetName}</span>
                <span className="text-[10px] text-zinc-400 font-mono">{count} rows</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

const ImportStepper = ({ type = 'students', classId: propClassId, classes: propClasses = [], contextLabel, onComplete }) => {
  const { addBackgroundTask, updateBackgroundTask } = useUI();
  const [currentStep, setCurrentStep] = useState(0);
  const [currentFile, setCurrentFile] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState(null);

  // Target class state for student roster ingestion
  const [selectedClassId, setSelectedClassId] = useState(propClassId || null);
  const [availableClasses, setAvailableClasses] = useState(propClasses);
  const [loadingClasses, setLoadingClasses] = useState(false);

  // Multi-sheet and batch state
  const [activeSheetName, setActiveSheetName] = useState(null);
  const [sheetClassOverrides, setSheetClassOverrides] = useState({});
  const [selectedSheetNames, setSelectedSheetNames] = useState(new Set());
  const [isBatchMode, setIsBatchMode] = useState(false);

  // Preview filtering state
  const [filterTab, setFilterTab] = useState('all'); // 'all' | 'valid' | 'errors'
  const [searchQuery, setSearchQuery] = useState('');

  const config = TYPE_CONFIG[type] || TYPE_CONFIG.students;

  // Auto-fetch active classes if importing students and availableClasses is empty
  useEffect(() => {
    if (type === 'students' && (!availableClasses || availableClasses.length === 0)) {
      setLoadingClasses(true);
      getClasses({ limit: 150 })
        .then((res) => {
          const cls = (res?.data || []).filter((c) => !c.isMaster);
          setAvailableClasses(cls);
          if (cls.length === 1 && !selectedClassId) {
            setSelectedClassId(cls[0]._id);
          }
        })
        .catch((err) => {
          console.warn('Failed to fetch classes for import stepper', err);
        })
        .finally(() => setLoadingClasses(false));
    }
  }, [type, availableClasses, selectedClassId]);

  useEffect(() => {
    if (propClasses && propClasses.length > 0) {
      const filtered = propClasses.filter((c) => !c.isMaster);
      setAvailableClasses(filtered);
      if (filtered.length === 1 && !selectedClassId) {
        setSelectedClassId(filtered[0]._id);
      }
    }
  }, [propClasses, selectedClassId]);

  useEffect(() => {
    if (propClassId) {
      setSelectedClassId(propClassId);
    }
  }, [propClassId]);

  const effectiveClassId = propClassId || selectedClassId;

  const currentClassObj = useMemo(() => {
    return (
      availableClasses.find((c) => c._id === effectiveClassId) ||
      (previewData?.targetClass?._id === effectiveClassId ? previewData.targetClass : null)
    );
  }, [availableClasses, effectiveClassId, previewData]);

  // Multi-sheet resolution: resolve current active sheet object
  const activeSheetObj = useMemo(() => {
    if (!previewData?.sheets || previewData.sheets.length === 0) {
      return previewData;
    }
    const found = previewData.sheets.find(
      (s) => s.sheetName.toLowerCase() === (activeSheetName || previewData.activeSheet || '').toLowerCase()
    );
    return found || previewData.sheets[0] || previewData;
  }, [previewData, activeSheetName]);

  const rosterSheets = useMemo(() => {
    return (previewData?.sheets || []).filter((s) => s.sheetType === 'roster');
  }, [previewData]);

  const auxiliarySheetsWithRows = useMemo(() => {
    return (previewData?.sheets || []).filter(
      (s) =>
        s.sheetType !== 'roster' &&
        ((s.rows && s.rows.length > 0) || (s.valid && s.valid.length > 0) || (s.summary && s.summary.total > 0))
    );
  }, [previewData]);

  const selectedRosterSheets = useMemo(() => {
    return rosterSheets.filter((s) => selectedSheetNames.has(s.sheetName));
  }, [rosterSheets, selectedSheetNames]);

  const totalBatchValidCount = useMemo(() => {
    return selectedRosterSheets.reduce((sum, s) => sum + (s.valid?.length || s.summary?.valid || 0), 0);
  }, [selectedRosterSheets]);

  const handleFileUpload = useCallback(async (uploadedFile) => {
    if (!uploadedFile) {
      setCurrentFile(null);
      setPreviewData(null);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    setCurrentFile(uploadedFile);

    const formData = new FormData();
    formData.append('file', uploadedFile);

    try {
      const params = {
        ...(type === 'students' && effectiveClassId ? { classId: effectiveClassId } : {}),
      };
      const response = await previewImport(type, formData, params);
      setPreviewData(response.data);

      if (response.data?.sheets) {
        const initialActive = response.data.activeSheet || response.data.sheets[0]?.sheetName;
        setActiveSheetName(initialActive);

        // Select all valid roster sheets by default
        const initialSelected = new Set(
          response.data.sheets
            .filter((s) => s.sheetType === 'roster' && (s.summary?.valid > 0 || s.valid?.length > 0))
            .map((s) => s.sheetName)
        );
        setSelectedSheetNames(initialSelected);

        // Pre-populate sheet class overrides from detected classes
        const initialOverrides = {};
        for (const s of response.data.sheets) {
          if (s.targetClass?._id) {
            initialOverrides[s.sheetName] = s.targetClass._id;
          }
        }
        setSheetClassOverrides(initialOverrides);

        // Merge any detected target classes into availableClasses if not yet present
        setAvailableClasses((prev) => {
          const existingIds = new Set(prev.map((c) => c._id));
          const newClasses = [];
          for (const s of response.data.sheets) {
            if (s.targetClass?._id && !existingIds.has(s.targetClass._id)) {
              existingIds.add(s.targetClass._id);
              newClasses.push(s.targetClass);
            }
          }
          return newClasses.length > 0 ? [...prev, ...newClasses] : prev;
        });
      }

      if (response.data?.targetClass?._id) {
        setSelectedClassId(response.data.targetClass._id);
      }
      setCurrentStep(1);
      setFilterTab('all');
      setSearchQuery('');
    } catch (err) {
      setError(err?.message || 'Failed to parse file. Please verify the template headers.');
      toast.error('File Analysis Failed');
    } finally {
      setLoading(false);
    }
  }, [type, effectiveClassId]);

  const handleSelectSheet = useCallback((selectedSheet) => {
    setActiveSheetName(selectedSheet);
    setFilterTab('all');
    setSearchQuery('');
    setError(null);
  }, []);

  const handleQuickCreateClass = useCallback(
    async ({ name, semester, departmentCode }) => {
      try {
        const matchingDeptClass =
          availableClasses.find((c) => {
            const cDeptCode = String(c.departmentId?.code || '').toUpperCase();
            const cDeptName = String(c.departmentId?.name || '').toUpperCase();
            const cName = String(c.name || '').toUpperCase();
            const dCode = String(departmentCode || '').toUpperCase();
            return dCode && (cDeptCode === dCode || cDeptName.includes(dCode) || cName.includes(dCode));
          }) || availableClasses[0];

        const departmentId = matchingDeptClass?.departmentId?._id || matchingDeptClass?.departmentId;
        const academicYear = matchingDeptClass?.academicYear || '2026-27';

        if (!departmentId) {
          toast.error('Unable to auto-detect department for section creation.');
          return null;
        }

        const res = await createClass({
          name,
          semester: Number(semester) || 1,
          departmentId,
          academicYear,
        });

        const newCls = res?.data || res;
        if (newCls?._id) {
          setAvailableClasses((prev) => {
            const exists = prev.some((c) => c._id === newCls._id);
            return exists ? prev : [...prev, newCls];
          });
          toast.success(`Created section "${newCls.name}" (Sem ${newCls.semester})`);
          return newCls._id;
        }
      } catch (err) {
        toast.error(err?.message || 'Failed to create section');
      }
      return null;
    },
    [availableClasses]
  );

  const handleCommit = useCallback(async (isBatch = false) => {
    if (type === 'students' && isBatch && selectedRosterSheets.length > 0) {
      // Validate all selected roster sheets have target classes
      for (const s of selectedRosterSheets) {
        const cId = sheetClassOverrides[s.sheetName] || s.targetClass?._id || (rosterSheets.length === 1 ? effectiveClassId : null);
        if (!cId) {
          setError(`Please select a target class for sheet "${s.sheetName}" before committing.`);
          toast.error(`Target class required for ${s.sheetName}`);
          return;
        }
      }

      const batch = selectedRosterSheets.map((s) => {
        const cId = sheetClassOverrides[s.sheetName] || s.targetClass?._id || effectiveClassId;
        const cObj = availableClasses.find((c) => c._id === cId) || s.targetClass;
        return {
          classId: cId,
          sheetName: s.sheetName,
          students: s.valid,
          targetClassName: cObj?.name || 'Class'
        };
      });

      const taskLabel = `Importing ${totalBatchValidCount} students across ${batch.length} classes`;
      const taskId = addBackgroundTask({
        label: taskLabel,
        type: `import_${type}`,
        message: `Initializing batch sync for ${batch.length} classes...`
      });

      // Dismiss modal immediately and notify user to inspect progress in Activity Center
      onComplete?.();
      toast.success(`Batch sync started in background for ${totalBatchValidCount} students (${batch.length} classes)`);

      // Run network commit asynchronously in the background
      (async () => {
        try {
          const res = await commitImport('students', { batch });
          const serverTaskId = res.data?.taskId;

          if (serverTaskId) {
            updateBackgroundTask(taskId, {
              _id: serverTaskId,
              status: 'success',
              message: res.data?.message || `Imported ${totalBatchValidCount} students across ${batch.length} classes.`
            });
          } else {
            updateBackgroundTask(taskId, {
              status: 'success',
              message: res.data?.message || `Batch import completed successfully (${batch.length} classes).`
            });
          }

          toast.success(`Successfully imported ${totalBatchValidCount} students across ${batch.length} classes!`);
          window.dispatchEvent(new CustomEvent('import-complete', { detail: { type: 'students', batch: true } }));
        } catch (err) {
          const errorMsg = err?.message || 'Batch import failed';
          updateBackgroundTask(taskId, {
            status: 'error',
            message: errorMsg
          });
          toast.error(`Batch import failed: ${errorMsg}`);
        }
      })();
      return;
    }

    // Single class commit
    const singleCId = sheetClassOverrides[activeSheetObj?.sheetName] || activeSheetObj?.targetClass?._id || effectiveClassId;
    if (type === 'students' && !singleCId) {
      setError('Please select a target class/section before committing.');
      toast.error('Class selection required');
      return;
    }

    const singleStudents = activeSheetObj?.valid || previewData?.valid || [];
    const taskLabel = `Importing ${singleStudents.length} ${type}`;

    const taskId = addBackgroundTask({
      label: taskLabel,
      type: `import_${type}`,
      message: 'Initializing background sync...'
    });

    // Dismiss modal immediately and notify user
    onComplete?.();
    toast.success(`Sync started in background for ${singleStudents.length} ${type}`);

    // Run commit asynchronously in background
    (async () => {
      try {
        const payload = type === 'students'
          ? { students: singleStudents, classId: singleCId }
          : { [type]: singleStudents };

        const res = await commitImport(type, payload);
        const serverTaskId = res.data?.taskId;

        if (serverTaskId) {
          updateBackgroundTask(taskId, {
            _id: serverTaskId,
            status: 'success',
            message: res.data?.message || 'Started on server'
          });
        } else {
          updateBackgroundTask(taskId, {
            status: 'success',
            message: res.data?.message || 'Import completed successfully'
          });
        }

        toast.success(`${type.charAt(0).toUpperCase() + type.slice(1)} import completed successfully`);
        window.dispatchEvent(new CustomEvent('import-complete', { detail: { type, classId: singleCId } }));
      } catch (err) {
        const errorMsg = err?.message || 'Connection lost during sync';
        updateBackgroundTask(taskId, {
          status: 'error',
          message: errorMsg
        });
        toast.error(`${type} sync failed: ${errorMsg}`);
      }
    })();
  }, [type, selectedRosterSheets, sheetClassOverrides, effectiveClassId, availableClasses, totalBatchValidCount, activeSheetObj, previewData, onComplete, addBackgroundTask, updateBackgroundTask, rosterSheets.length]);

  const handleDownloadTemplate = useCallback(async () => {
    setDownloading(true);
    try {
      const blob = await getTemplate(type);
      const url = window.URL.createObjectURL(new Blob([blob]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `${type}_template.xlsx`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      toast.error('Failed to download template.');
      console.warn(err);
    } finally {
      setDownloading(false);
    }
  }, [type]);

  const validCount = activeSheetObj?.summary?.valid !== undefined 
    ? activeSheetObj.summary.valid 
    : (activeSheetObj?.valid?.length || previewData?.summary?.valid || 0);
  const errorCount = activeSheetObj?.summary?.errors !== undefined 
    ? activeSheetObj.summary.errors 
    : (activeSheetObj?.errors?.length || previewData?.summary?.errors || 0);
  const totalCount = activeSheetObj?.summary?.total || (validCount + errorCount);

  // Flattened data rows with standard keys for table sorting & rendering
  const dataRows = useMemo(() => {
    const validItems = activeSheetObj?.valid || previewData?.valid || [];
    const errorItems = activeSheetObj?.errors || previewData?.errors || [];
    const vCount = validItems.length;

    return [
      ...validItems.map((item, idx) => {
        const id = item.rollNo || item.employeeId || item.code || item.identity || item['Roll No'] || '—';
        const nm = item.name || item.studentName || item.facultyName || item.Name || '—';
        return { 
          ...item, 
          identity: id,
          name: nm,
          status: 'Compliant',
          isValid: true, 
          displayIndex: idx + 1,
          errors: [] 
        };
      }),
      ...errorItems.map((err, idx) => {
        const rowData = err.data || {};
        const id = rowData.rollNo || rowData.employeeId || rowData.code || rowData.identity || rowData['Roll No'] || '—';
        const nm = rowData.name || rowData.studentName || rowData.facultyName || rowData.Name || '—';
        return { 
          ...rowData, 
          identity: id,
          name: nm,
          status: err.reason || 'Error',
          isValid: false, 
          displayIndex: vCount + idx + 1,
          rowNumber: err.row, 
          errors: [err.reason] 
        };
      })
    ];
  }, [activeSheetObj, previewData]);

  // Filtered rows for the interactive data grid
  const filteredRows = useMemo(() => {
    let rows = dataRows;
    if (filterTab === 'valid') {
      rows = rows.filter(r => r.isValid);
    } else if (filterTab === 'errors') {
      rows = rows.filter(r => !r.isValid);
    }

    if (!searchQuery.trim()) return rows;
    const query = searchQuery.toLowerCase().trim();
    return rows.filter(r => {
      const id = (r.rollNo || r.employeeId || r.code || r.identity || r['Roll No'] || '').toString().toLowerCase();
      const name = (r.name || r.studentName || r.facultyName || r.Name || '').toString().toLowerCase();
      const email = (r.email || r.Email || '').toString().toLowerCase();
      const err = (r.errors?.[0] || '').toString().toLowerCase();
      return id.includes(query) || name.includes(query) || email.includes(query) || err.includes(query);
    });
  }, [dataRows, filterTab, searchQuery]);

  const tableColumns = useMemo(() => {
    const baseCols = [
      { 
        key: 'displayIndex', 
        label: '#', 
        width: '40px',
        render: (_, row) => (
          <span className="text-[10px] font-mono font-medium text-slate-400">
            {row.displayIndex}
          </span>
        )
      },
      { 
        key: 'identity', 
        label: 'Identifier', 
        render: (_, row) => {
          const id = row.rollNo || row.employeeId || row.code || row.identity || row['Roll No'] || '—';
          return (
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-1.5">
                <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${row.isValid ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                <span className={`font-mono text-xs font-bold tracking-tight ${row.isValid ? 'text-navy' : 'text-rose-600 line-through'}`}>
                  {id}
                </span>
                {row.isExpanded && (
                  <span className="px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-600 text-[8px] font-black uppercase tracking-wider border border-indigo-100">Range</span>
                )}
              </div>
              {row.isExpanded && row.originalRange && (
                <span className="text-[8px] text-muted-foreground/60 font-medium ml-3 italic">Range: {row.originalRange}</span>
              )}
            </div>
          );
        }
      },
    ];

    if (type === 'students' || type === 'faculty') {
      baseCols.push({ 
        key: 'name', 
        label: 'Full Name',
        render: (_, row) => (
          <span className="text-xs font-bold text-slate-800">
            {row.name || row.studentName || row.facultyName || row.Name || '—'}
          </span>
        )
      });
    } else if (type === 'electives') {
      baseCols.push({ key: 'studentName', label: 'Student' });
      baseCols.push({ key: 'subjectCode', label: 'Subject' });
      baseCols.push({ key: 'facultyName', label: 'Faculty' });
    } else if (type === 'mentors') {
      baseCols.push({ key: 'studentName', label: 'Student' });
      baseCols.push({ key: 'facultyName', label: 'Mentor' });
    } else if (type === 'subjects') {
      baseCols.push({ key: 'name', label: 'Subject Name' });
      baseCols.push({ key: 'code', label: 'Code' });
      baseCols.push({ key: 'semester', label: 'Semester' });
    }

    baseCols.push({ 
      key: 'status', 
      label: 'Validation Status', 
      render: (_, row) => (
        <div className="flex flex-col gap-0.5">
          {row.isValid ? (
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-100/80 text-emerald-700 text-[9px] font-bold w-fit">
              <CheckCircle2 size={10} className="text-emerald-500" /> Valid
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-rose-50 border border-rose-100 text-rose-700 text-[9px] font-bold w-fit" title={row.errors?.[0]}>
              <AlertTriangle size={10} className="text-rose-500 shrink-0" />
              <span className="truncate max-w-[170px]">{row.errors?.[0] || 'Needs Fix'}</span>
            </span>
          )}
          {row.isExpanded && row.isValid && (
            <span className="text-[8px] font-bold text-indigo-400 uppercase tracking-wider ml-1">Range expanded</span>
          )}
        </div>
      )
    });

    return baseCols;
  }, [type]);

  return (
    <div className="w-full lg:h-full lg:flex-1 lg:min-h-0 flex flex-col">
      {/* Compact Stepper Header */}
      <div className="shrink-0 mb-4 pb-3 border-b border-zinc-100 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 sm:gap-2">
          {STEPS.map((step, i) => {
            const isActive = i === currentStep;
            const isCompleted = i < currentStep;

            return (
              <React.Fragment key={i}>
                {i > 0 && (
                  <div className={`h-0.5 w-3 sm:w-5 rounded-full transition-colors ${isCompleted ? 'bg-indigo-600' : 'bg-zinc-200'}`} />
                )}
                <div 
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold transition-all ${
                    isActive 
                      ? 'bg-navy text-white shadow-xs' 
                      : isCompleted 
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' 
                        : 'bg-zinc-100 text-zinc-500'
                  }`}
                >
                  <span className="flex items-center justify-center w-3.5 h-3.5 rounded-full text-[10px] font-black">
                    {isCompleted ? <Check size={11} strokeWidth={3} /> : i + 1}
                  </span>
                  <span className="tracking-tight text-[11px]">{step.label}</span>
                </div>
              </React.Fragment>
            );
          })}
        </div>

        {(rosterSheets.length > 1 || currentClassObj || contextLabel) && (
          <div className="text-[11px] font-semibold text-zinc-500 truncate max-w-full">
            {rosterSheets.length > 1
              ? `${rosterSheets.length} classes detected · ${totalBatchValidCount} students`
              : currentClassObj
                ? `Class: ${currentClassObj.name}${currentClassObj.semester ? ` (Sem ${currentClassObj.semester})` : ''}`
                : contextLabel}
          </div>
        )}
      </div>

      <div className="lg:flex-1 lg:min-h-0 flex flex-col">
        {/* STEP 0: Clean, clutter-free upload workspace (upload first on mobile) */}
        {currentStep === 0 && (
          <div className="animate-in fade-in duration-200">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-6 items-stretch">

              {/* RIGHT ON DESKTOP / FIRST ON MOBILE: Primary Action (Class Picker + Upload Box) */}
              <div className="order-1 lg:order-2 lg:col-span-7 flex flex-col gap-3">
                {type === 'students' && !propClassId && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold text-navy flex items-center gap-1.5">
                        <Users size={13} className="text-indigo-600" />
                        Select Class <span className="text-rose-500">*</span>
                      </label>
                      {currentClassObj && (
                        <span className="text-[11px] text-emerald-700 font-semibold flex items-center gap-1">
                          <Check size={11} /> {currentClassObj.name} (Sem {currentClassObj.semester})
                        </span>
                      )}
                    </div>
                    <SearchableSelect
                      options={availableClasses.map((c) => ({
                        value: c._id,
                        label: `${c.name} (Semester ${c.semester})`,
                        subLabel: `${c.academicYear || ''} · ${c.departmentId?.name || ''}`
                      }))}
                      value={effectiveClassId}
                      onChange={(val) => {
                        setSelectedClassId(val);
                        setError(null);
                      }}
                      placeholder={loadingClasses ? 'Loading classes...' : 'Choose class (e.g. CSD-A, CSE-B)...'}
                      disabled={loadingClasses}
                      className="text-xs"
                    />
                  </div>
                )}

                <FileDropzone 
                  file={currentFile}
                  onFileSelect={handleFileUpload} 
                  loading={loading}
                  accept=".xlsx,.csv"
                  className="flex-1 w-full min-h-[170px] sm:min-h-[210px] lg:min-h-[280px] flex flex-col items-center justify-center p-5 sm:p-6 bg-slate-50/40"
                  title="Choose Excel or CSV File"
                  subtitle="Drag & drop your file here, or click to browse (.xlsx, .csv)"
                  loadingTitle="Checking your file..."
                  loadingSubtitle="Validating rows and column names"
                />

                {error && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-rose-800 shrink-0">
                    <AlertTriangle className="text-rose-600 shrink-0" size={14} />
                    <p className="text-xs font-semibold">{error}</p>
                  </div>
                )}
              </div>

              {/* LEFT ON DESKTOP / SECOND ON MOBILE: Flat Guidelines & Template Link */}
              <div className="order-2 lg:order-1 lg:col-span-5 flex flex-col justify-between gap-4 p-4 sm:p-5 rounded-xl bg-slate-50/80 border border-zinc-200/80">
                <div className="space-y-3.5">
                  <div>
                    <h3 className="text-sm font-black text-navy">{config.title}</h3>
                    <p className="text-xs text-zinc-500 mt-1 leading-relaxed">
                      {config.description}
                    </p>
                  </div>

                  <div>
                    <p className="text-[11px] font-bold text-zinc-500 mb-2">
                      Columns in your sheet:
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {config.columns.map((col, idx) => (
                        <span
                          key={idx}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                            col.required
                              ? 'bg-white border-zinc-200 text-navy'
                              : 'bg-white/60 border-zinc-200/60 text-zinc-500'
                          }`}
                        >
                          {col.name}
                          {col.required && <span className="text-rose-500 font-bold">*</span>}
                        </span>
                      ))}
                    </div>
                  </div>

                  {config.rangeHint && (
                    <p className="text-[11px] text-indigo-800 bg-indigo-50/70 border border-indigo-100 rounded-lg px-3 py-2 leading-snug flex items-start gap-2">
                      <Sparkles size={13} className="text-indigo-600 shrink-0 mt-0.5" />
                      <span>{config.rangeHint}</span>
                    </p>
                  )}
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="w-full h-9 gap-2 bg-white hover:bg-zinc-50 text-xs font-bold text-navy border border-zinc-200 cursor-pointer"
                  onClick={handleDownloadTemplate}
                  disabled={downloading}
                >
                  {downloading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                  {downloading ? 'Downloading Template...' : 'Download Sample Excel (.xlsx)'}
                </Button>
              </div>

            </div>
          </div>
        )}

        {/* STEP 1: Full-Width High-Density Workspace (Validation & Preview) */}
        {currentStep === 1 && (
          <div className="lg:flex-1 lg:min-h-0 flex flex-col justify-between gap-2.5 animate-in fade-in duration-200">
            
            {/* Contextual Error Alert if sheet switch or sync failed */}
            {error && (
              <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-between gap-2.5 text-rose-800 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="text-rose-600 shrink-0" size={14} />
                  <p className="text-xs font-bold truncate">{error}</p>
                </div>
                <button type="button" onClick={() => setError(null)} className="text-rose-400 hover:text-rose-700 cursor-pointer">
                  <X size={13} />
                </button>
              </div>
            )}

            {/* STREAMLINED COHORT COMMAND BAR */}
            {previewData?.sheets?.length > 1 ? (
              <div className="shrink-0 p-1.5 sm:p-2 rounded-xl bg-slate-50 border border-slate-200/90 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-2xs">
                {/* Section Cohort Tabs with Inline Mappings */}
                <div className="flex items-center gap-1.5 flex-wrap min-w-0 max-w-full">
                  <div className="flex items-center gap-1 p-0.5 bg-white border border-slate-200 rounded-lg shadow-2xs overflow-x-auto max-w-full">
                    {rosterSheets.map((s) => {
                      const isActive = s.sheetName === activeSheetObj.sheetName;
                      const isChecked = selectedSheetNames.has(s.sheetName);
                      const assignedClassId = sheetClassOverrides[s.sheetName] || s.targetClass?._id;

                      return (
                        <div
                          key={s.sheetName}
                          className={`flex items-center gap-1.5 pl-2 pr-1 py-1 rounded-md transition-all ${
                            isActive
                              ? 'bg-indigo-50/90 text-indigo-950 font-bold border border-indigo-200/90 shadow-2xs'
                              : 'text-zinc-600 hover:text-zinc-900 hover:bg-zinc-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            title="Include in import batch"
                            onChange={(e) => {
                              const next = new Set(selectedSheetNames);
                              if (e.target.checked) next.add(s.sheetName);
                              else next.delete(s.sheetName);
                              setSelectedSheetNames(next);
                            }}
                            className="w-3.5 h-3.5 rounded text-indigo-600 focus:ring-indigo-500 border-zinc-300 cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => handleSelectSheet(s.sheetName)}
                            className="text-xs font-black tracking-tight cursor-pointer"
                          >
                            {s.sheetName}
                          </button>
                          <span className="text-[10px] font-mono font-bold text-emerald-700 bg-emerald-100/70 px-1.5 py-0.2 rounded">
                            {s.valid?.length || 0}
                          </span>
                          <span className="text-zinc-300 text-xs">→</span>
                          <ClassPickerCombobox
                            value={assignedClassId}
                            onChange={(cId) => {
                              setSheetClassOverrides((prev) => ({
                                ...prev,
                                [s.sheetName]: cId,
                              }));
                            }}
                            classes={availableClasses}
                            sheetName={s.sheetName}
                            sheetMeta={s.meta}
                            onQuickCreate={handleQuickCreateClass}
                          />
                        </div>
                      );
                    })}
                  </div>

                  {/* Auxiliary Non-Roster Sheets Dropdown (Only if sheets have rows) */}
                  {auxiliarySheetsWithRows.length > 0 && (
                    <AuxiliarySheetsDropdown
                      sheets={auxiliarySheetsWithRows}
                      activeSheetName={activeSheetObj.sheetName}
                      onSelect={handleSelectSheet}
                    />
                  )}
                </div>

                {/* Right: Validation Health Badge */}
                <div className="flex items-center gap-2 shrink-0">
                  {errorCount > 0 ? (
                    <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold">
                      <AlertTriangle size={13} className="text-amber-600 shrink-0" />
                      <span><strong>{validCount}</strong> valid • <strong className="text-rose-700">{errorCount}</strong> skipped</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200/90 text-emerald-900 text-xs font-semibold">
                      <CheckCircle2 size={13} className="text-emerald-600 shrink-0" />
                      <span><strong>{validCount}</strong> valid (100% compliant)</span>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              /* Single-Sheet Clean Health Strip */
              <div className="shrink-0 p-2 rounded-xl bg-slate-50 border border-slate-200/90 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-2xs">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-zinc-200 text-xs font-bold text-navy shadow-2xs">
                    <span className="text-zinc-500 font-normal">Class:</span>
                    <strong className="text-indigo-600 font-mono">
                      {currentClassObj ? `${currentClassObj.name} (Sem ${currentClassObj.semester})` : (contextLabel || 'Selected List')}
                    </strong>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {errorCount > 0 ? (
                    <div className="flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold">
                      <AlertTriangle size={12} className="text-amber-600" />
                      <span><strong>{validCount}</strong> valid • <strong className="text-rose-700">{errorCount}</strong> skipped</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold">
                      <CheckCircle2 size={12} className="text-emerald-600" />
                      <span><strong>{validCount}</strong> valid (100% compliant)</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* LEVEL 2: Data Grid Toolbar & Interactive Table (Expands to fill all remaining height) */}
            <div className="flex-1 min-h-0 flex flex-col gap-1.5">
              
              {/* Toolbar: Filter Tabs + Search */}
              <div className="shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                
                {/* Segmented Filter Tabs */}
                <div className="flex items-center gap-1 p-0.5 bg-zinc-100 rounded-lg w-full sm:w-fit overflow-x-auto border border-zinc-200/70">
                  <button
                    type="button"
                    onClick={() => setFilterTab('all')}
                    className={`px-2.5 py-0.5 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                      filterTab === 'all' 
                        ? 'bg-white text-navy shadow-xs' 
                        : 'text-zinc-500 hover:text-zinc-800'
                    }`}
                  >
                    All Records ({totalCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilterTab('valid')}
                    className={`px-2.5 py-0.5 rounded-md text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 ${
                      filterTab === 'valid' 
                        ? 'bg-white text-emerald-800 shadow-xs' 
                        : 'text-zinc-500 hover:text-zinc-800'
                    }`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    Ready ({validCount})
                  </button>
                  {errorCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setFilterTab('errors')}
                      className={`px-2.5 py-0.5 rounded-md text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 ${
                        filterTab === 'errors' 
                          ? 'bg-white text-rose-800 shadow-xs' 
                          : 'text-zinc-500 hover:text-zinc-800'
                      }`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                      Skipped ({errorCount})
                    </button>
                  )}
                </div>

                {/* Inline Search Bar */}
                <div className="relative w-full sm:w-56">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input 
                    type="text" 
                    placeholder="Search preview..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-7 pr-6 py-0.5 text-xs bg-white border border-zinc-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy/20 focus:border-navy transition-all h-7.5"
                  />
                  {searchQuery && (
                    <button 
                      type="button" 
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>

              </div>

              {/* High-Density Data Grid Container with Dynamic Flex Expansion & Scoped Internal Scroll */}
              <div className="flex-1 min-h-[220px] max-h-[42dvh] lg:max-h-none lg:min-h-0 rounded-xl border border-zinc-200/90 overflow-hidden bg-white shadow-xs flex flex-col">
                <div className="flex-1 min-h-0 overflow-x-auto overflow-y-auto scrollbar-thin scrollbar-thumb-zinc-300">
                  {filteredRows.length > 0 ? (
                    <Table 
                      columns={tableColumns} 
                      data={filteredRows}
                      searchable={false}
                      showCount={false}
                    />
                  ) : (
                    <div className="py-12 text-center text-muted-foreground flex flex-col items-center justify-center">
                      <AlertCircle size={24} className="text-zinc-300 mb-1.5" />
                      <p className="text-xs font-bold text-zinc-600">No records match the current filter</p>
                      <p className="text-[10px] text-zinc-400 mt-0.5">Try clearing the search query or selecting a different tab</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Status Sub-Footer */}
              <div className="shrink-0 flex items-center justify-between text-[10px] text-zinc-400 px-0.5 font-medium">
                <span>Showing <strong className="text-zinc-600 font-bold">{filteredRows.length}</strong> of {totalCount} records</span>
                <span><strong className="text-emerald-700 font-bold">{validCount}</strong> compliant records will be staged for commit</span>
              </div>

            </div>

            {/* LEVEL 3: Dedicated Modal Action Footer (Permanently Visible, Non-Scrollable) */}
            <div className="shrink-0 pt-2.5 border-t border-zinc-200 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
              <Button 
                variant="secondary" 
                size="sm"
                className="h-9 sm:h-8.5 w-full sm:w-auto px-3 text-xs font-bold text-navy gap-1.5 bg-zinc-50 border border-zinc-200 hover:bg-zinc-100 cursor-pointer"
                onClick={() => {
                  setCurrentFile(null);
                  setPreviewData(null);
                  setError(null);
                  setCurrentStep(0);
                }}
                disabled={loading}
              >
                <RefreshCw size={11} /> Choose Different File
              </Button>

              <div className="flex flex-wrap items-center justify-end gap-2 w-full sm:w-auto">
                <Button 
                  variant="ghost" 
                  size="sm"
                  onClick={onComplete} 
                  disabled={loading}
                  className="h-8.5 px-3 text-xs font-bold text-zinc-500 hover:text-zinc-800 cursor-pointer"
                >
                  Cancel
                </Button>

                {rosterSheets.length > 1 && selectedRosterSheets.length > 1 ? (
                  <>
                    <button
                      type="button"
                      disabled={validCount === 0 || loading}
                      onClick={() => {
                        setIsBatchMode(false);
                        setCurrentStep(2);
                      }}
                      className="text-xs font-semibold text-zinc-500 hover:text-navy underline decoration-zinc-300 underline-offset-2 cursor-pointer mr-1.5 disabled:opacity-40"
                    >
                      Import only {activeSheetObj.sheetName} ({validCount})
                    </button>
                    <Button 
                      variant="primary" 
                      size="sm"
                      disabled={totalBatchValidCount === 0 || loading} 
                      onClick={() => {
                        setIsBatchMode(true);
                        setCurrentStep(2);
                      }}
                      className="h-9 sm:h-8.5 w-full sm:w-auto px-4 text-xs font-black uppercase tracking-wider gap-1.5 shadow-sm bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      loading={loading}
                    >
                      Import All {totalBatchValidCount} Students ({selectedRosterSheets.length} Classes) <ArrowRight size={13} />
                    </Button>
                  </>
                ) : (
                  <Button 
                    variant="primary" 
                    size="sm"
                    disabled={validCount === 0 || loading} 
                    onClick={() => {
                      setIsBatchMode(false);
                      setCurrentStep(2);
                    }}
                    className="h-9 sm:h-8.5 w-full sm:w-auto px-4 text-xs font-black uppercase tracking-wider gap-1.5 shadow-sm bg-navy hover:bg-navy/90 text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    loading={loading}
                  >
                    {validCount > 0 ? (
                      <>Import {validCount} Students to {currentClassObj?.name || activeSheetObj.targetClass?.name || 'Class'} <ArrowRight size={13} /></>
                    ) : (
                      <>No Valid Records to Import</>
                    )}
                  </Button>
                )}
              </div>
            </div>

          </div>
        )}

        {/* STEP 2: Final Confirmation */}
        {currentStep === 2 && (
          <div className="flex-1 min-h-0 flex flex-col items-center justify-center animate-in zoom-in-95 duration-200 text-center py-4 max-w-lg mx-auto w-full">
            {loading ? (
              <div className="flex flex-col items-center py-6">
                <div className="relative mb-4">
                  <div className="h-12 w-12 rounded-full border-3 border-navy/10 border-t-navy animate-spin" />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <RefreshCw size={16} className="text-navy/40 animate-pulse" />
                  </div>
                </div>
                <h3 className="text-lg font-black text-navy mb-1 uppercase tracking-tight">Saving Records</h3>
                <p className="text-muted-foreground text-xs leading-relaxed max-w-[260px]">
                  Adding your validated records to the system.
                </p>
              </div>
            ) : isBatchMode ? (
              <div className="p-5 sm:p-6 rounded-2xl bg-white border border-indigo-200/90 shadow-sm flex flex-col items-center w-full">
                <div className="h-12 w-12 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto mb-3 border border-indigo-100 shadow-sm shadow-indigo-100/50">
                  <Check size={24} strokeWidth={2.5} />
                </div>
                <h3 className="text-lg font-black text-navy mb-1 tracking-tight">Ready to Import All Classes</h3>
                <p className="text-muted-foreground text-xs max-w-[360px] mx-auto leading-relaxed mb-4">
                  You are about to add <span className="text-navy font-bold">{totalBatchValidCount} students</span> across <span className="text-navy font-bold">{selectedRosterSheets.length} classes</span>:
                </p>

                {error && (
                  <div className="w-full mb-3.5 p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-rose-800 text-left">
                    <AlertTriangle size={15} className="text-rose-600 shrink-0 mt-0.5" />
                    <p className="text-xs font-bold leading-snug">{error}</p>
                  </div>
                )}

                {/* Cohort Breakdown List */}
                <div className="w-full flex flex-col gap-1.5 mb-5 max-h-[160px] overflow-y-auto scrollbar-thin">
                  {selectedRosterSheets.map((s) => {
                    const cId = sheetClassOverrides[s.sheetName] || s.targetClass?._id;
                    const cObj = availableClasses.find((c) => c._id === cId) || s.targetClass;
                    return (
                      <div key={s.sheetName} className="flex flex-wrap items-center justify-between gap-1.5 p-2 rounded-lg bg-zinc-50 border border-zinc-200/80 text-left text-xs">
                        <span className="font-bold text-navy">{s.sheetName}</span>
                        <span className="text-indigo-600 font-semibold font-mono text-[11px]">→ {cObj ? `${cObj.name} (Sem ${cObj.semester})` : 'Unassigned'}</span>
                        <span className="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">{s.valid?.length || 0} students</span>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-2 w-full max-w-[280px]">
                  <Button 
                    variant="primary" 
                    className="w-full h-10 text-xs font-black uppercase tracking-wider gap-2 shadow-sm bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer" 
                    onClick={() => handleCommit(true)}
                    loading={loading}
                  >
                    Commit All {totalBatchValidCount} Students ({selectedRosterSheets.length} Classes)
                  </Button>
                  <Button 
                    variant="ghost" 
                    className="w-full h-8 text-xs font-bold text-zinc-500 hover:text-zinc-800 cursor-pointer" 
                    onClick={() => setCurrentStep(1)}
                    disabled={loading}
                  >
                    Back to Review
                  </Button>
                </div>
              </div>
            ) : (
              <div className="p-5 sm:p-6 rounded-2xl bg-white border border-zinc-200/90 shadow-sm flex flex-col items-center w-full">
                <div className="h-12 w-12 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto mb-3 border border-emerald-100 shadow-sm shadow-emerald-100/50">
                  <Check size={24} strokeWidth={2.5} />
                </div>
                <h3 className="text-lg font-black text-navy mb-1 tracking-tight">Confirm Import</h3>
                <p className="text-muted-foreground text-xs max-w-[320px] mx-auto leading-relaxed mb-4">
                  Add <span className="text-navy font-bold">{validCount} valid record{validCount > 1 ? 's' : ''}</span> into <span className="text-navy font-bold">{currentClassObj ? `${currentClassObj.name} (Sem ${currentClassObj.semester || '?'})` : (contextLabel || 'this list')}</span>?
                </p>

                {error && (
                  <div className="w-full mb-3.5 p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-rose-800 text-left">
                    <AlertTriangle size={15} className="text-rose-600 shrink-0 mt-0.5" />
                    <p className="text-xs font-bold leading-snug">{error}</p>
                  </div>
                )}

                <div className="w-full grid grid-cols-2 gap-2.5 mb-5 p-2.5 rounded-xl bg-zinc-50 border border-zinc-100 text-left">
                  <div className="flex flex-col">
                    <span className="text-[9px] font-bold uppercase tracking-wider text-emerald-700">Valid Records</span>
                    <span className="text-lg font-black text-emerald-800">{validCount}</span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[9px] font-bold uppercase tracking-wider text-zinc-400">Skipped Records</span>
                    <span className="text-lg font-black text-zinc-600">{errorCount}</span>
                  </div>
                </div>

                <div className="flex flex-col gap-2 w-full max-w-[240px]">
                  <Button 
                    variant="primary" 
                    className="w-full h-10 text-xs font-black uppercase tracking-wider gap-2 shadow-sm cursor-pointer" 
                    onClick={() => handleCommit(false)}
                    loading={loading}
                  >
                    Commit {validCount} Record{validCount > 1 ? 's' : ''}
                  </Button>
                  <Button 
                    variant="ghost" 
                    className="w-full h-8 text-xs font-bold text-zinc-500 hover:text-zinc-800 cursor-pointer" 
                    onClick={() => setCurrentStep(1)}
                    disabled={loading}
                  >
                    Back to Review
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default ImportStepper;
