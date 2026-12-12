import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useSearchParams, Link, useNavigate } from 'react-router-dom';
import {motion, AnimatePresence } from 'framer-motion';
import PageWrapper from '../../components/layout/PageWrapper';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import ActionMenu from '../../components/ui/ActionMenu';
import ConfirmModal from '../../components/ui/ConfirmModal';
import SearchableSelect from '../../components/ui/SearchableSelect';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../hooks/useAuth';
import { getClasses, createClass, updateClass, deleteClass, activateClass, getMasterCurriculum, syncMasterCurriculum } from '../../api/classes';
import { getFaculty } from '../../api/faculty';
import { getDepartment, getDepartments } from '../../api/departments';
import { useNavigationStack } from '../../hooks/useNavigationStack';
import { ArrowLeft, Plus, BookOpen, Users, GraduationCap, Layers, ArrowRight, Copy, RefreshCw, AlertCircle, Edit, Trash2, ChevronLeft, ChevronRight, Inbox, CheckCircle, Sparkles, Wand2 } from 'lucide-react';
import { toast } from 'react-hot-toast';
import BackHeader from '../../components/ui/BackHeader';
import PromoteStudentsModal from '../../components/classes/PromoteStudentsModal';
import BulkPromoteCohortModal from '../../components/classes/BulkPromoteCohortModal';
import DepartmentRolloverModal from '../../components/classes/DepartmentRolloverModal';

import { formatSectionDisplayName } from '../../utils/formatters';

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.05, delayChildren: 0.1 }
  }
};

const itemVariants = {
  hidden: { opacity: 0, y: 15, scale: 0.98 },
  visible: { 
    opacity: 1, 
    y: 0, 
    scale: 1,
    transition: { type: "spring", stiffness: 300, damping: 30 }
  }
};

const DepartmentClasses = () => {
  const { deptId: urlDeptId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const isHod = user?.role === 'hod' || user?.role === 'ao';
  const isDirectAdminClasses = !isHod && !urlDeptId;

  const { data: allDeptsResponse } = useApi(getDepartments, {
    queryKey: ['departments'],
    immediate: isDirectAdminClasses,
    silent: true,
  });
  const allDepartments = useMemo(() => allDeptsResponse?.data || [], [allDeptsResponse?.data]);
  const requestedDeptId = searchParams.get('dept');
  const selectedAdminDeptId = useMemo(() => {
    if (!isDirectAdminClasses) return null;
    if (requestedDeptId && allDepartments.some((d) => d._id === requestedDeptId)) {
      return requestedDeptId;
    }
    return allDepartments[0]?._id || null;
  }, [isDirectAdminClasses, requestedDeptId, allDepartments]);

  // Fall back to user.departmentId for HoD or selected department on /admin/classes
  const deptId = urlDeptId || (isHod ? user?.departmentId : selectedAdminDeptId);
  
  const [showCreate, setShowCreate] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showActivate, setShowActivate] = useState(false);
  const [selectedClass, setSelectedClass] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [promoteClassId, setPromoteClassId] = useState(null);
  const [showCohortPromote, setShowCohortPromote] = useState(false);
  const [cohortPromoteSem] = useState(1);
  const [showDepartmentRollover, setShowDepartmentRollover] = useState(false);
  const [syncingSem, setSyncingSem] = useState(null);

  const navigate = useNavigate();

  const handleOpenMasterCurriculum = async (sem) => {
    if (!activeDeptId) return toast.error('Department context missing');
    try {
      const res = await getMasterCurriculum({ departmentId: activeDeptId, semester: sem });
      const master = res?.data;
      if (master?._id) {
        navigate(isHod ? `/hod/class/${master._id}` : `/admin/class/${master._id}`);
      } else {
        toast.error('Could not locate master curriculum class');
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to open master curriculum');
    }
  };

  const handleSyncMaster = async (sem) => {
    if (!activeDeptId) return toast.error('Department context missing');
    setSyncingSem(sem);
    try {
      const res = await syncMasterCurriculum({ departmentId: activeDeptId, semester: sem });
      toast.success(res?.data?.message || `Synchronized Semester ${sem} master curriculum to all sections!`);
      fetchClasses();
    } catch (err) {
      toast.error(err?.message || 'Failed to synchronize curriculum');
    } finally {
      setSyncingSem(null);
    }
  };


  // Pagination State
  const [page, setPage] = useState(1);
  const [limit] = useState(50);
  const [includeInactive, setIncludeInactive] = useState(false);
  
  const classesOptions = useMemo(() => ({
    queryKey: ['classes', { departmentId: deptId, page, limit, includeInactive: !!includeInactive, includeMaster: true }],
    params: { departmentId: deptId, page, limit, includeInactive: !!includeInactive, includeMaster: true },
    immediate: Boolean(deptId)
  }), [deptId, page, limit, includeInactive]);

  const { data: response, loading, error, request: fetchClasses } = useApi(getClasses, classesOptions);
  const classes = useMemo(() => response?.data || [], [response?.data]);
  const total = response?.total || 0;

  // Resolve active department ID (fallback from loaded classes if super admin accesses directly)
  const activeDeptId = useMemo(() => {
    return deptId || classes[0]?.departmentId?._id || (typeof classes[0]?.departmentId === 'string' ? classes[0]?.departmentId : null);
  }, [deptId, classes]);

  const facultyOptions = useMemo(() => ({
    queryKey: ['faculty', { departmentId: deptId, limit: 100, isActive: true }],
    params: { departmentId: deptId, limit: 100, isActive: true },
    immediate: Boolean(deptId)
  }), [deptId]);

  const { data: facultyResponse } = useApi(getFaculty, facultyOptions);
  const facultyList = useMemo(() => facultyResponse?.data || [], [facultyResponse?.data]);

  const [formData, setFormData] = useState({
    name: '',
    semester: 1,
    academicYear: '2025-26',
    departmentId: deptId,
    classTeacherId: ''
  });

  // Re-sync form deptId if user context loads later
  useEffect(() => {
    if (deptId && formData.departmentId !== deptId) {
      setFormData(prev => ({ ...prev, departmentId: deptId }));
    }
  }, [deptId, formData.departmentId]);

  const grouped = useMemo(() => {
    if (!classes) return {};
    return classes.reduce((acc, cls) => {
      (acc[cls.semester] = acc[cls.semester] || []).push(cls);
      return acc;
    }, {});
  }, [classes]);

  const sortedSemesters = useMemo(() => {
    return Object.keys(grouped)
      .map(Number)
      .sort((a, b) => a - b);
  }, [grouped]);

  const [activeSemester, setActiveSemester] = useState(null);

  useEffect(() => {
    if (sortedSemesters.length > 0) {
      if (!activeSemester || !sortedSemesters.includes(Number(activeSemester))) {
        setActiveSemester(sortedSemesters[0]);
      }
    }
  }, [sortedSemesters, activeSemester]);

  const activeSemesterClasses = useMemo(() => {
    if (!activeSemester || !grouped[activeSemester]) return [];
    return grouped[activeSemester];
  }, [grouped, activeSemester]);

  const activeMasterClass = useMemo(() => {
    return activeSemesterClasses.find((c) => c.isMaster);
  }, [activeSemesterClasses]);

  const activeOperationalSections = useMemo(() => {
    return activeSemesterClasses.filter((c) => !c.isMaster);
  }, [activeSemesterClasses]);

  const activeCohortSubjectCount = useMemo(() => {
    return activeMasterClass?.subjectCount ?? activeOperationalSections[0]?.subjectCount ?? 0;
  }, [activeMasterClass, activeOperationalSections]);

  const { setBreadcrumbs } = useNavigationStack();
  const [departmentName, setDepartmentName] = useState('');

  useEffect(() => {
    if (classes[0]?.departmentName) {
      setDepartmentName(classes[0].departmentName);
    } else if (activeDeptId) {
      getDepartment(activeDeptId)
        .then((res) => {
          const name = res?.data?.name || res?.name;
          if (name) setDepartmentName(name);
        })
        .catch(() => {});
    }
  }, [classes, activeDeptId]);

  useEffect(() => {
    const deptLabel = departmentName || 'Academic Groups';
    const deptPath = isHod
      ? '/hod/classes'
      : urlDeptId
      ? `/admin/departments/${urlDeptId}/classes`
      : '/admin/classes';

    const crumbs = [
      { label: 'NoDues', path: isHod ? '/hod' : '/admin' },
      ...(isHod
        ? [{ label: 'Academic Groups', path: '/hod/classes', isCurrent: !activeSemester }]
        : urlDeptId
        ? [
            { label: 'Departments', path: '/admin/departments' },
            { label: deptLabel, path: deptPath, isCurrent: !activeSemester }
          ]
        : [
            { label: 'Classes', path: '/admin/classes' },
            ...(departmentName ? [{ label: deptLabel, path: `/admin/classes?dept=${deptId}`, isCurrent: !activeSemester }] : [])
          ]),
      ...(activeSemester ? [{ label: `Semester ${activeSemester}`, isCurrent: true }] : [])
    ];
    setBreadcrumbs(crumbs);
  }, [setBreadcrumbs, isHod, urlDeptId, deptId, departmentName, activeSemester]);

  const handleCreate = async (e) => {
    e?.preventDefault();
    const name = formData.name.trim();
    const academicYear = formData.academicYear.trim();
    if (!name || !academicYear) {
      const msg = 'Class Name and Academic Session are required.';
      setFormError(msg);
      return toast.error(msg);
    }
    setFormError('');
    setSubmitting(true);
    try {
      await createClass({ ...formData, name, academicYear });
      toast.success('Class created successfully');
      setShowCreate(false);
      fetchClasses();
      setFormData({ name: '', semester: 1, academicYear: '2025-26', departmentId: deptId, classTeacherId: '' });
    } catch (err) {
      const msg = err?.message || 'Failed to create class';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditClick = (cls, e) => {
    if(e) {
        e.preventDefault();
        e.stopPropagation();
    }
    setFormError('');
    setSelectedClass(cls);
    setFormData({
      name: cls.name,
      semester: cls.semester,
      academicYear: cls.academicYear,
      departmentId: deptId,
      classTeacherId: cls.classTeacher?._id || ''
    });
    setShowEdit(true);
  };

  const handleEditSubmit = async (e) => {
    e?.preventDefault();
    const name = formData.name.trim();
    const academicYear = formData.academicYear.trim();
    if (!name || !academicYear) {
      const msg = 'Class Name and Academic Session are required.';
      setFormError(msg);
      return toast.error(msg);
    }
    setFormError('');
    setSubmitting(true);
    try {
      await updateClass(selectedClass._id, { ...formData, name, academicYear });
      toast.success('Class updated successfully');
      setShowEdit(false);
      fetchClasses();
    } catch (err) {
      const msg = err?.message || 'Failed to update class';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteClick = (cls, e) => {
    if(e) {
        e.preventDefault();
        e.stopPropagation();
    }
    setSelectedClass(cls);
    setShowDelete(true);
  };

  const handleActivateClick = (cls, e) => {
    if(e) {
        e.preventDefault();
        e.stopPropagation();
    }
    setSelectedClass(cls);
    setShowActivate(true);
  };

  const handleActivateConfirm = async () => {
    setSubmitting(true);
    try {
      await activateClass(selectedClass._id);
      toast.success('Academic group reactivated');
      setShowActivate(false);
      fetchClasses();
    } catch (err) {
      toast.error(err?.message || 'Failed to reactivate group');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteConfirm = async () => {

    setSubmitting(true);
    try {
      await deleteClass(selectedClass._id);
      toast.success('Academic group deactivated');
      setShowDelete(false);
      fetchClasses();
    } catch (err) {
      toast.error(err?.message || 'Failed to deactivate group');
    } finally {
      setSubmitting(false);
    }
  };


  return (
    <PageWrapper 
      title="Academic Groups" 
      subtitle={departmentName ? `${departmentName} Department · Academic Structure & Cohort Progression` : 'Academic structure and cohort progression'}
      headerActions={
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to={isHod ? (deptId ? `/hod/setup?dept=${deptId}` : '/hod/setup') : (deptId ? `/admin/setup?dept=${deptId}` : '/admin/setup')}
            className="inline-flex"
          >
            <Button
              variant="secondary"
              size="sm"
              className="bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100 hover:border-indigo-300"
              title="Launch Class Setup Wizard with Timetable PDF auto-detection"
            >
              <Wand2 size={14} className="text-indigo-600" />
              <span>Setup Wizard</span>
            </Button>
          </Link>

          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setFormData({ name: '', semester: activeSemester || 1, academicYear: activeOperationalSections[0]?.academicYear || '2025-26', departmentId: deptId, classTeacherId: '' });
              setShowCreate(true);
            }}
          >
            <Plus size={14} /> New Class
          </Button>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => setShowDepartmentRollover(true)}
          >
            <Layers size={14} /> Academic Rollover
          </Button>

          <Button
            variant="secondary"
            size="sm"
            onClick={() => fetchClasses()}
            title="Reload records"
          >
            <RefreshCw size={14} /> Reload
          </Button>

          {/* Show Inactivated Toggle */}
          <button 
            type="button"
            role="switch"
            aria-checked={includeInactive}
            className="h-9 inline-flex items-center gap-2.5 px-3.5 bg-white rounded-full border border-zinc-200 shadow-xs hover:border-zinc-300 transition-colors cursor-pointer select-none"
            onClick={() => setIncludeInactive(prev => !prev)}
            title={includeInactive ? "Showing inactive groups" : "Hiding inactive groups"}
          >
            <span className="text-[10px] font-black uppercase tracking-wider text-muted-foreground leading-none">
              Show Inactivated
            </span>
            <div className={`w-8 h-4 rounded-full relative transition-colors ${includeInactive ? 'bg-navy' : 'bg-zinc-200'}`}>
              <div className={`absolute top-0.5 w-3 h-3 bg-white rounded-full transition-all ${includeInactive ? 'left-4.5' : 'left-0.5'}`} />
            </div>
          </button>
        </div>
      }
    >
      {isDirectAdminClasses && allDepartments.length > 0 && (
        <div className="mb-5 flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
          <span className="text-[10px] font-black uppercase tracking-widest text-muted-foreground shrink-0 mr-1">
            Department:
          </span>
          {allDepartments.map((dept) => {
            const active = dept._id === deptId;
            return (
              <button
                key={dept._id}
                type="button"
                onClick={() => setSearchParams({ dept: dept._id })}
                className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all shrink-0 cursor-pointer ${
                  active
                    ? 'bg-navy text-white shadow-sm'
                    : 'bg-white text-muted-foreground hover:text-navy border border-zinc-200'
                }`}
              >
                {dept.name}
              </button>
            );
          })}
        </div>
      )}

      <AnimatePresence mode="wait">
        {loading && !classes.length ? (
          <motion.div 
            key="loading"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="space-y-12"
          >
             <div className="space-y-4">
                <div className="h-4 w-32 bg-muted/10 rounded-full animate-pulse"></div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                   {[1, 2, 3].map(i => (
                     <div key={i} className="bg-white rounded-2xl border border-muted p-6 h-[180px] space-y-3 animate-pulse">
                        <div className="flex justify-between">
                           <div className="space-y-2">
                              <div className="h-5 w-32 bg-muted/10 rounded-lg"></div>
                              <div className="h-3 w-24 bg-muted/5 rounded-md"></div>
                           </div>
                        </div>
                     </div>
                   ))}
                </div>
             </div>
          </motion.div>
        ) : error ? (
          <motion.div 
            key="error"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="text-center py-20 bg-white rounded-2xl border border-muted shadow-sm"
          >
             <AlertCircle className="mx-auto text-status-due mb-4" size={48} />
             <p className="text-muted-foreground font-medium">{error || 'Failed to initialize session'}</p>
          </motion.div>
        ) : !loading && Object.keys(grouped).length === 0 ? (
          <motion.div 
            key="empty"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="text-center py-16 px-6 bg-white rounded-2xl border border-muted/60 shadow-sm border-dashed max-w-2xl mx-auto space-y-5 my-6"
          >
             <div className="w-16 h-16 rounded-2xl bg-indigo-50 border border-indigo-100 flex items-center justify-center mx-auto text-indigo-600 shadow-xs">
               <Wand2 size={32} />
             </div>
             <div>
               <h3 className="text-xl font-black text-navy tracking-tight">No Academic Groups Configured Yet</h3>
               <p className="text-xs text-muted-foreground mt-1.5 max-w-md mx-auto leading-relaxed">
                 Get started by establishing this department's academic structure. Auto-detect sections, class teachers, and subjects from your institutional timetable PDF or configure manually.
               </p>
             </div>
             <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
               <Link to={isHod ? (deptId ? `/hod/setup?dept=${deptId}` : '/hod/setup') : (deptId ? `/admin/setup?dept=${deptId}` : '/admin/setup')}>
                 <Button
                   variant="primary"
                   size="md"
                   className="bg-indigo-600 hover:bg-indigo-700 text-white flex items-center gap-2 font-bold shadow-md shadow-indigo-600/20"
                 >
                   <Wand2 size={16} />
                   <span>Launch Class Setup Wizard</span>
                 </Button>
               </Link>
               <Button
                 variant="secondary"
                 size="md"
                 onClick={() => {
                   setFormData({ name: '', semester: 1, academicYear: '2025-26', departmentId: deptId, classTeacherId: '' });
                   setShowCreate(true);
                 }}
                 className="flex items-center gap-2 font-bold border-zinc-200"
               >
                 <Plus size={16} />
                 <span>Create Section Manually</span>
               </Button>
               <Button
                 variant="secondary"
                 size="md"
                 onClick={() => fetchClasses()}
                 className="flex items-center gap-1.5 text-xs text-muted-foreground"
                 title="Reload records"
               >
                 <RefreshCw size={14} />
                 <span>Reload</span>
               </Button>
             </div>
          </motion.div>
        ) : (
          <motion.div
            key="content"
            variants={containerVariants}
            initial="hidden"
            animate="visible"
            className="space-y-4"
          >
            {/* Semester Tabs Navigation Bar */}
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5 pb-2 border-b border-muted/50">
              {sortedSemesters.map((sem) => {
                const semClasses = grouped[sem] || [];
                const opSecs = semClasses.filter((c) => !c.isMaster);
                const isSelected = Number(activeSemester) === sem;
                const hasBatchActive = semClasses.some((c) => c.hasActiveBatch);

                return (
                  <button
                    key={sem}
                    onClick={() => setActiveSemester(sem)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-black uppercase tracking-wider transition-all flex items-center gap-2 shrink-0 cursor-pointer select-none ${
                      isSelected
                        ? 'bg-navy text-white shadow-md shadow-navy/20'
                        : 'bg-white hover:bg-zinc-50 text-muted-foreground hover:text-navy border border-zinc-200 shadow-xs'
                    }`}
                  >
                    <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-black ${
                      isSelected ? 'bg-white/20 text-white' : 'bg-zinc-100 text-zinc-600'
                    }`}>
                      S{sem}
                    </span>
                    <span>Semester {sem}</span>
                    <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                      isSelected ? 'bg-white/25 text-white' : 'bg-zinc-100 text-zinc-500'
                    }`}>
                      {opSecs.length}
                    </span>
                    {hasBatchActive && (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-amber-400 ring-2 ring-white"
                        title="Active Clearance Batch in Progress"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Curriculum Master Banner (Clean, slim single row) */}
            {activeSemester && (
              <div className="flex flex-wrap items-center justify-between gap-3 p-3 sm:px-4 sm:py-2.5 bg-gradient-to-r from-indigo-50/90 via-white to-purple-50/40 rounded-2xl border border-indigo-100/90 shadow-xs">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-xl bg-indigo-600/10 text-indigo-600 flex items-center justify-center font-bold shrink-0">
                    <BookOpen size={16} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-black text-navy uppercase tracking-wider">
                      Semester {activeSemester} Master Syllabus
                    </span>
                    <span className="text-[9px] font-black uppercase tracking-widest bg-indigo-100 text-indigo-700 px-2 py-0.5 rounded-full">
                      Master Syllabus
                    </span>
                    <span className="text-[11px] font-bold text-muted-foreground">
                      • {activeCohortSubjectCount} Subjects
                    </span>
                    <span className="text-[11px] text-muted-foreground hidden sm:inline">
                      (Shared with all {activeOperationalSections.length} sections)
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    size="xs"
                    variant="secondary"
                    className="border-indigo-200 text-indigo-700 hover:bg-indigo-50"
                    onClick={() => handleOpenMasterCurriculum(Number(activeSemester))}
                  >
                    <BookOpen size={12} /> Manage Subjects
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    className="text-muted-foreground hover:text-indigo-600"
                    onClick={() => handleSyncMaster(Number(activeSemester))}
                    disabled={syncingSem === Number(activeSemester)}
                  >
                    <RefreshCw size={12} className={syncingSem === Number(activeSemester) ? 'animate-spin' : ''} /> Sync to Sections
                  </Button>
                </div>
              </div>
            )}

            {/* Active Semester Section Cards */}
            {activeSemester && (
              <div>
                {activeOperationalSections.length === 0 ? (
                  <div className="text-center py-16 bg-white rounded-2xl border border-dashed border-border p-6 space-y-4 max-w-xl mx-auto">
                    <div className="w-12 h-12 rounded-xl bg-indigo-50 border border-indigo-100 flex items-center justify-center mx-auto text-indigo-600">
                      <Users size={24} />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-foreground">No sections created in Semester {activeSemester} yet</p>
                      <p className="text-xs text-muted-foreground mt-1">Establish sections using the Setup Wizard or create a single section manually.</p>
                    </div>
                    <div className="flex items-center justify-center gap-3 pt-1">
                      <Link to={isHod ? (deptId ? `/hod/setup?dept=${deptId}` : '/hod/setup') : (deptId ? `/admin/setup?dept=${deptId}` : '/admin/setup')} className="inline-flex">
                        <Button variant="secondary" size="sm" className="bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100">
                          <Wand2 size={14} /> Setup Wizard
                        </Button>
                      </Link>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          setFormData({ name: '', semester: activeSemester, academicYear: '2025-26', departmentId: deptId, classTeacherId: '' });
                          setShowCreate(true);
                        }}
                      >
                        <Plus size={14} /> New Class
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                    {activeOperationalSections.map((cls) => (
                      <motion.div key={cls._id} variants={itemVariants} layout>
                        <Link 
                          to={isHod ? `/hod/class/${cls._id}` : `/admin/class/${cls._id}`}
                          className="group block bg-white rounded-2xl border border-muted/50 p-6 shadow-sm hover:shadow-xl hover:border-navy/20 transition-all duration-300 relative"
                        >
                          {!cls.isActive && (
                            <div className="absolute top-0 right-0 px-3 py-1 bg-muted/20 text-[9px] font-black uppercase tracking-widest text-muted-foreground rounded-bl-xl border-b border-l border-muted/50">
                              Inactive
                            </div>
                          )}
                          <div className="flex justify-between items-start mb-4">
                            <div>
                              <h4 className="text-xl sm:text-2xl font-black text-navy uppercase tracking-tight group-hover:text-gold transition-colors">
                                {formatSectionDisplayName(cls.name, cls.semester)}
                              </h4>
                              <p className="text-[10px] font-black tracking-wider uppercase text-muted-foreground mt-1">
                                CT: {cls.classTeacher?.name || 'Not Assigned'}
                              </p>
                              <p className="text-[10px] font-black tracking-wider uppercase text-muted-foreground">
                                Batch: {cls.academicYear}
                              </p>
                            </div>

                            <div className="flex items-center gap-1 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                              <button
                                type="button"
                                onClick={(e) => handleEditClick(cls, e)}
                                title="Edit Group"
                                className="p-1.5 hover:bg-offwhite rounded-lg text-navy transition-colors"
                              >
                                <Edit size={16} />
                              </button>
                              {cls.isActive === false ? (
                                <button
                                  type="button"
                                  onClick={(e) => handleActivateClick(cls, e)}
                                  title="Reactivate Group"
                                  className="p-1.5 hover:bg-emerald-50 rounded-lg text-emerald-600 transition-colors"
                                >
                                  <RefreshCw size={16} />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={(e) => handleDeleteClick(cls, e)}
                                  title="Deactivate Group"
                                  className="p-1.5 hover:bg-rose-50 rounded-lg text-rose-600 transition-colors"
                                >
                                  <Trash2 size={16} />
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-3 mt-4">
                            <div className="bg-zinc-50 rounded-xl p-3 border border-zinc-100/50">
                              <p className="text-[9px] font-black text-muted-foreground/60 uppercase tracking-tighter mb-1">Subjects</p>
                              <p className="text-sm font-black text-navy">{cls.subjectCount || 0}</p>
                            </div>
                            <div className="bg-zinc-50 rounded-xl p-3 border border-zinc-100/50">
                              <p className="text-[9px] font-black text-muted-foreground/60 uppercase tracking-tighter mb-1">Students</p>
                              <p className="text-sm font-black text-navy">{cls.studentCount || 0}</p>
                            </div>
                          </div>

                          <div className="mt-4 pt-4 border-t border-muted/30 flex items-center justify-between">
                            <span className="text-[9px] font-black text-navy/40 uppercase tracking-widest group-hover:text-navy transition-colors">Academic Oversight</span>
                            <div className="flex items-center gap-1.5 text-navy font-black text-[10px] uppercase tracking-widest group-hover:translate-x-1 transition-transform">
                              View Details <ArrowRight size={14} />
                            </div>
                          </div>
                        </Link>
                      </motion.div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Manual Pagination for Cards */}
      {total > limit && (
         <div className="mt-12 p-5 bg-white rounded-2xl border border-muted flex items-center justify-between shadow-sm">
            <p className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">
               Page <span className="text-navy">{page}</span> <span className="mx-1">of</span> {Math.ceil(total / limit)}
            </p>
            <div className="flex items-center gap-2">
               <button onClick={() => setPage(page-1)} disabled={page === 1} className="p-2 hover:bg-zinc-50 rounded-lg border border-muted disabled:opacity-30 transition-all text-navy shadow-sm">
                  <ChevronLeft size={16} />
               </button>
               <button onClick={() => setPage(page+1)} disabled={page * limit >= total} className="p-2 hover:bg-zinc-50 rounded-lg border border-muted disabled:opacity-30 transition-all text-navy shadow-sm">
                  <ChevronRight size={16} />
               </button>
            </div>
         </div>
      )}

      {showCreate && (
        <Modal
          isOpen={showCreate}
          title="Create Academic Group"
          onClose={() => {
            setShowCreate(false);
            setFormError('');
          }}
          preventClose={submitting}
        >
          <form onSubmit={handleCreate} noValidate className="space-y-6">
            {formError && (
              <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-start gap-2">
                <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-500" />
                <span>{formError}</span>
              </div>
            )}
            <div>
              <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Class / Section Name <span className="text-red-500">*</span></label>
              <input 
                type="text" 
                value={formData.name}
                onChange={e => setFormData({...formData, name: e.target.value})}
                className="w-full h-11 px-4 rounded-xl border border-muted bg-offwhite/50 text-sm focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all font-bold" 
                placeholder="e.g. CSE-A" 
                required
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
              <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Semester</label>
                 <SearchableSelect 
                    options={[1, 2, 3, 4, 5, 6, 7, 8].map(s => ({
                      value: s,
                      label: `Semester ${s}`,
                      subLabel: 'Academic Term'
                    }))}
                    value={formData.semester}
                    onChange={val => setFormData({...formData, semester: Number(val)})}
                    placeholder="Select Term"
                 />
              </div>
              <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Academic Session <span className="text-red-500">*</span></label>
                <input 
                  type="text" 
                  value={formData.academicYear}
                  onChange={e => setFormData({...formData, academicYear: e.target.value})}
                  className="w-full h-11 px-4 rounded-xl border border-muted bg-offwhite/50 text-sm focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all" 
                  placeholder="2025-26" 
                  required
                />
              </div>
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Class Teacher (Optional)</label>
              <SearchableSelect 
                options={facultyList.map(f => ({
                  value: f._id,
                  label: f.name,
                  subLabel: f.employeeId
                }))}
                value={formData.classTeacherId || ''}
                onChange={val => setFormData({...formData, classTeacherId: val})}
                placeholder="Select Faculty"
              />
            </div>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button type="button" variant="ghost" onClick={() => { setShowCreate(false); setFormError(''); }} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button type="submit" variant="primary" loading={submitting} className="w-full sm:w-auto">Create Class</Button>
            </div>
          </form>
        </Modal>
      )}

      {showEdit && (
        <Modal
          isOpen={showEdit}
          title="Edit Academic Group"
          onClose={() => {
            setShowEdit(false);
            setFormError('');
          }}
          preventClose={submitting}
        >
          <form onSubmit={handleEditSubmit} noValidate className="space-y-6">
            {formError && (
              <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-start gap-2">
                <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-500" />
                <span>{formError}</span>
              </div>
            )}
            <div>
              <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Class / Section Name <span className="text-red-500">*</span></label>
              <input 
                type="text" 
                value={formData.name}
                onChange={e => setFormData({...formData, name: e.target.value})}
                className="w-full h-11 px-4 rounded-xl border border-muted bg-offwhite/50 text-sm focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all font-bold" 
                placeholder="e.g. CSE-A" 
                required
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
              <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Semester</label>
                 <SearchableSelect 
                    options={[1, 2, 3, 4, 5, 6, 7, 8].map(s => ({
                      value: s,
                      label: `Semester ${s}`,
                      subLabel: 'Academic Term'
                    }))}
                    value={formData.semester}
                    onChange={val => setFormData({...formData, semester: Number(val)})}
                    placeholder="Select Term"
                 />
              </div>
              <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Academic Session <span className="text-red-500">*</span></label>
                <input 
                  type="text" 
                  value={formData.academicYear}
                  onChange={e => setFormData({...formData, academicYear: e.target.value})}
                  className="w-full h-11 px-4 rounded-xl border border-muted bg-offwhite/50 text-sm focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all" 
                  placeholder="2025-26" 
                  required
                />
              </div>
            </div>
            <div>
              <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Class Teacher (Optional)</label>
              <SearchableSelect 
                options={facultyList.map(f => ({
                  value: f._id,
                  label: f.name,
                  subLabel: f.employeeId
                }))}
                value={formData.classTeacherId || ''}
                onChange={val => setFormData({...formData, classTeacherId: val})}
                placeholder="Select Faculty"
              />
            </div>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button type="button" variant="ghost" onClick={() => { setShowEdit(false); setFormError(''); }} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button type="submit" variant="primary" loading={submitting} className="w-full sm:w-auto">Save Changes</Button>
            </div>
          </form>
        </Modal>
      )}

      <ConfirmModal
        isOpen={showActivate}
        onClose={() => setShowActivate(false)}
        onConfirm={handleActivateConfirm}
        title="Reactivate Academic Group"
        description={`Are you sure you want to reactivate ${selectedClass?.name ? formatSectionDisplayName(selectedClass.name, selectedClass.semester) : 'this group'}? This will restore its visibility and accessibility for students and faculty.`}
        confirmText="Reactivate Group"
        isDestructive={false}
        loading={submitting}
      />

      <ConfirmModal
        isOpen={showDelete}

        onClose={() => setShowDelete(false)}
        onConfirm={handleDeleteConfirm}
        title="Deactivate Academic Group"
        description={`Are you sure you want to deactivate ${selectedClass?.name ? formatSectionDisplayName(selectedClass.name, selectedClass.semester) : 'this group'}? This action might prevent structural integrity if students are actively mapped to this group.`}
        confirmText="Deactivate Group"
        isDestructive={true}
        loading={submitting}
      />

      {promoteClassId && (
        <PromoteStudentsModal
          isOpen={Boolean(promoteClassId)}
          onClose={() => setPromoteClassId(null)}
          classId={promoteClassId}
          onSuccess={() => {
            fetchClasses();
            setPromoteClassId(null);
          }}
        />
      )}

      {showCohortPromote && (
        <BulkPromoteCohortModal
          isOpen={showCohortPromote}
          onClose={() => setShowCohortPromote(false)}
          departmentId={activeDeptId}
          initialSemester={cohortPromoteSem}
          onSuccess={() => {
            fetchClasses();
            setShowCohortPromote(false);
          }}
        />
      )}

      {showDepartmentRollover && (
        <DepartmentRolloverModal
          isOpen={showDepartmentRollover}
          onClose={() => setShowDepartmentRollover(false)}
          departmentId={activeDeptId}
          departmentName={classes[0]?.departmentName || 'Department'}
          onSuccess={() => {
            fetchClasses();
            setShowDepartmentRollover(false);
          }}
        />
      )}
    </PageWrapper>
  );
};

export default DepartmentClasses;
