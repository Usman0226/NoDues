import React, { useState, useEffect, useMemo } from 'react';
import PageWrapper from '../../components/layout/PageWrapper';
import Table from '../../components/ui/Table';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import ActionMenu from '../../components/ui/ActionMenu';
import Modal from '../../components/ui/Modal';
import ConfirmModal from '../../components/ui/ConfirmModal';
import { Upload, UserPlus, RefreshCw, AlertCircle, Edit, Trash2, Users, Wrench, ShieldAlert } from 'lucide-react';
import { useApi } from '../../hooks/useApi';
import { getStudents, createStudent, updateStudent, deleteStudent, bulkDeactivateStudents, bulkActivateStudents, bulkAssignMentor, activateStudent, auditMasterContamination, repairMasterContamination } from '../../api/students';
import { getFaculty } from '../../api/faculty';
import { getClasses } from '../../api/classes';
import ImportStepper from '../../components/import/ImportStepper';
import { useAuth } from '../../hooks/useAuth';
import { toast } from 'react-hot-toast';
import SearchableSelect from '../../components/ui/SearchableSelect';
import { useUI } from '../../hooks/useUI';

const StudentList = () => {
  const { showGlobalLoader } = useUI();
  const [showImport, setShowImport] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showActivate, setShowActivate] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [bulkMentorError, setBulkMentorError] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [showBulkDelete, setShowBulkDelete] = useState(false);
  const [showBulkActivate, setShowBulkActivate] = useState(false);
  const [showBulkMentor, setShowBulkMentor] = useState(false);

  const [bulkMentorId, setBulkMentorId] = useState('');
  
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState('');

  // Repair panel state
  const [repairAudit, setRepairAudit] = useState(null);   // { total, affected[] } | null
  const [repairLoading, setRepairLoading] = useState(false);
  const [repairRunning, setRepairRunning] = useState(false);
  const [showRepairConfirm, setShowRepairConfirm] = useState(false);

  // Debounce search term
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchTerm(searchTerm);
      setPage(1); // Reset to first page on search
    }, 500);

    return () => clearTimeout(timer);
  }, [searchTerm]);

  const { user } = useAuth();
  const isHod = user?.role === 'hod' || user?.role === 'ao';
  const studentQueryParams = useMemo(() => ({
    page,
    limit,
    includeInactive,
    search: debouncedSearchTerm,
    ...(isHod ? { departmentId: user?.departmentId } : {}),
  }), [page, limit, includeInactive, debouncedSearchTerm, isHod, user?.departmentId]);
  
  const { data: response, loading, error, request: fetchStudents } = useApi(getStudents);
  const students = useMemo(() => response?.data || [], [response?.data]);
  const total = response?.pagination?.total || 0;

  const { data: classResponse, request: fetchClasses } = useApi(getClasses);
  const classes = useMemo(() => (classResponse?.data || []).filter(c => !c.isMaster), [classResponse?.data]);

  const { data: facultyResponse } = useApi(getFaculty, { immediate: true });
  const faculty = useMemo(() => facultyResponse?.data || [], [facultyResponse?.data]);

  useEffect(() => {
    fetchStudents(studentQueryParams);
  }, [fetchStudents, studentQueryParams]);

  // Auto-refresh student directory when background import tasks finish
  useEffect(() => {
    const handleImportComplete = (e) => {
      if (!e.detail?.type || e.detail.type === 'students') {
        fetchStudents(studentQueryParams);
      }
    };
    window.addEventListener('import-complete', handleImportComplete);
    return () => window.removeEventListener('import-complete', handleImportComplete);
  }, [fetchStudents, studentQueryParams]);

  useEffect(() => {
    const params = {};
    if (isHod) params.departmentId = user.departmentId;
    fetchClasses(params);
  }, [fetchClasses, isHod, user?.departmentId]);

  // On mount, silently audit for master-contaminated students (admin only)
  useEffect(() => {
    if (user?.role !== 'admin') return;
    setRepairLoading(true);
    auditMasterContamination()
      .then((res) => setRepairAudit(res?.data ?? null))
      .catch(() => setRepairAudit(null))
      .finally(() => setRepairLoading(false));
  }, [user?.role]);

  const handleRepairConfirm = async () => {
    setRepairRunning(true);
    try {
      const res = await repairMasterContamination();
      const { repaired, unresolvable } = res?.data ?? {};
      const repairedCount = Array.isArray(repaired) ? repaired.length : Number(repaired) || 0;
      const failCount = Array.isArray(unresolvable) ? unresolvable.length : Number(unresolvable) || 0;
      if (repairedCount > 0) toast.success(`${repairedCount} student${repairedCount !== 1 ? 's' : ''} moved to the correct class.`);
      if (failCount > 0) toast.error(`${failCount} student${failCount !== 1 ? 's' : ''} could not be auto-assigned — check the logs.`);
      setRepairAudit(null);
      setShowRepairConfirm(false);
      fetchStudents(studentQueryParams);
    } catch (err) {
      toast.error(err?.message || 'Repair failed — check server logs.');
    } finally {
      setRepairRunning(false);
    }
  };

  const [formData, setFormData] = useState({
    rollNo: '',
    name: '',
    email: '',
    classId: '',
    yearOfStudy: ''
  });

  const handleEditClick = (student) => {
    setFormError('');
    setSelectedStudent(student);
    setFormData({
      rollNo: student.rollNo || '',
      name: student.name || '',
      email: student.email || '',
      classId: student.classId || '',
      yearOfStudy: student.yearOfStudy || ''
    });
    setShowEdit(true);
  };

  const handleDeleteClick = (student) => {
    setSelectedStudent(student);
    setShowDelete(true);
  };

  const handleCreateSubmit = async (e) => {
    e?.preventDefault();
    const rollNo = formData.rollNo.trim();
    const name = formData.name.trim();
    if (!rollNo || !name || !formData.classId) {
      const msg = 'Roll Number, Full Name, and Academic Group are required.';
      setFormError(msg);
      return toast.error(msg);
    }
    setFormError('');
    setSubmitting(true);
    try {
      await createStudent({ ...formData, rollNo, name, email: formData.email.trim() });
      toast.success('Student added successfully');
      setShowAdd(false);
      fetchStudents(studentQueryParams);
    } catch (err) {
      const msg = err?.message || 'Failed to add student';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditSubmit = async (e) => {
    e?.preventDefault();
    const rollNo = formData.rollNo.trim();
    const name = formData.name.trim();
    if (!rollNo || !name || !formData.classId) {
      const msg = 'Roll Number, Full Name, and Academic Group are required.';
      setFormError(msg);
      return toast.error(msg);
    }
    setFormError('');
    setSubmitting(true);
    try {
      await updateStudent(selectedStudent._id, { ...formData, rollNo, name, email: formData.email.trim() });
      toast.success('Student updated successfully');
      setShowEdit(false);
      fetchStudents(studentQueryParams);
    } catch (err) {
      const msg = err?.message || 'Failed to update student';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteConfirm = async () => {
    setSubmitting(true);
    try {
      await deleteStudent(selectedStudent._id);
      toast.success('Student deactivated');
      setShowDelete(false);
      fetchStudents(studentQueryParams);
    } catch (err) {
      toast.error(err?.message || 'Failed to deactivate student');
    } finally {
      setSubmitting(false);
    }
  };

  const handleActivateClick = (student) => {
    setSelectedStudent(student);
    setShowActivate(true);
  };

  const handleActivateConfirm = async () => {
    setSubmitting(true);
    try {
      await activateStudent(selectedStudent._id);
      toast.success('Student reactivated');
      setShowActivate(false);
      fetchStudents(studentQueryParams);
    } catch (err) {
      toast.error(err?.message || 'Failed to reactivate student');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkActivateConfirm = async () => {
    setSubmitting(true);
    try {
      await bulkActivateStudents(selectedIds);
      toast.success(`${selectedIds.length} students reactivated`);
      setShowBulkActivate(false);
      setSelectedIds([]);
      fetchStudents(studentQueryParams);
    } catch (err) {
      toast.error(err?.message || 'Failed to reactivate students');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkDeactivateConfirm = async () => {

    setSubmitting(true);
    try {
      await bulkDeactivateStudents(selectedIds);
      toast.success(`${selectedIds.length} students deactivated`);
      setShowBulkDelete(false);
      setSelectedIds([]);
      fetchStudents(studentQueryParams);
    } catch (err) {
      toast.error(err?.message || 'Failed to deactivate students');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkAssignMentor = async (e) => {
    e?.preventDefault();
    if (!bulkMentorId) {
      const msg = 'Please select a mentor to assign.';
      setBulkMentorError(msg);
      return toast.error(msg);
    }
    setBulkMentorError('');
    setSubmitting(true);
    try {
      await bulkAssignMentor(selectedIds, bulkMentorId);
      toast.success(`Mentor assigned to ${selectedIds.length} students`);
      setShowBulkMentor(false);
      setSelectedIds([]);
      setBulkMentorId('');
      fetchStudents(studentQueryParams);
    } catch (err) {
      const msg = err?.message || 'Failed to assign mentor';
      setBulkMentorError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const columns = [
    { 
      key: 'rollNo', 
      label: 'Roll No', 
      width: '90px',
      render: (v) => <span className="font-mono text-xs font-black tracking-tight text-navy">{v}</span> 
    },
    { key: 'name', label: 'Full Name', render: (v) => <span className="font-bold text-navy/80">{v}</span> },
    { key: 'departmentName', label: 'Department', width: '120px' },
    {
      key: 'className',
      label: 'Class',
      width: '140px',
      render: (v, row) => {
        if (row.classIsMaster) {
          return (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-black uppercase tracking-widest bg-amber-50 text-amber-700 border border-amber-200"
              title="This student is incorrectly assigned to a Curriculum Master blueprint. Use Admin → Repair to fix."
            >
              ⚠ Needs Repair
            </span>
          );
        }
        return <span>{v || '—'}</span>;
      },
    },
    {
      key: 'mentor',
      label: 'Mentor',
      width: '180px',
      render: (_, row) => row.mentor?.name || row.mentorName || 'Not Assigned'
    },
    { 
      key: 'status', 
      label: 'Status', 
      width: '100px',
      render: (v, row) => <Badge status={row.isActive ? (v || 'pending') : 'rejected'} className="scale-90 origin-left" /> 
    },
    {
      key: 'actions',
      label: '',
      width: '50px',
      align: 'right',
      render: (_, row) => (
        <ActionMenu 
          actions={[
            { label: 'Edit', icon: Edit, onClick: () => handleEditClick(row) },
            row.isActive === false
              ? { label: 'Reactivate', icon: RefreshCw, onClick: () => handleActivateClick(row) }
              : { label: 'Deactivate', icon: Trash2, onClick: () => handleDeleteClick(row), variant: 'danger' }
          ]} 
        />
      )
    }
  ];


  return (
    <PageWrapper title="Students" subtitle="List of all registered students">

      {/* ── Data-Repair Banner ─────────────────────────────────────────────────
          Shown only to admins when students are found assigned to Curriculum
          Master blueprints. Guides them through a one-click auto-fix.        */}
      {user?.role === 'admin' && !repairLoading && repairAudit?.total > 0 && (
        <div className="mb-6 flex items-start gap-4 rounded-xl border border-amber-300 bg-amber-50 px-5 py-4 shadow-sm">
          <ShieldAlert size={20} className="mt-0.5 shrink-0 text-amber-600" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-black text-amber-800 leading-snug">
              {repairAudit.total} student{repairAudit.total !== 1 ? 's are' : ' is'} incorrectly assigned to a Curriculum Master blueprint
            </p>
            <p className="mt-0.5 text-xs text-amber-700 leading-snug">
              These students should be in an operational class section. The auto-repair will move each student to the matching class (same department &amp; semester). Students with no matching class will be unassigned and flagged in the logs.
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowRepairConfirm(true)}
            className="shrink-0 text-amber-700 border border-amber-300 hover:bg-amber-100 font-black text-xs uppercase tracking-widest"
          >
            <Wrench size={13} className="mr-1.5" /> Fix Now
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
        <div className="flex flex-wrap gap-3">
          <Button variant="primary" size="sm" onClick={() => {
             setFormData({ rollNo: '', name: '', email: '', classId: '', yearOfStudy: '' });
             setShowAdd(true);
          }}><UserPlus size={14} /> Add Student</Button>
          <Button variant="ghost" size="sm" onClick={() => setShowImport(true)} className="text-navy border border-muted hover:bg-offwhite">
            <Upload size={14} /> Import list
          </Button>
          {/* <Button 
            variant="ghost" 
            size="sm" 
            onClick={async () => {
              const hide = showGlobalLoader('Reloading Student Directory...');
              await fetchStudents(studentQueryParams);
              hide();
            }} 
            className="text-muted-foreground"
          >
            <RefreshCw size={14} /> Reload
          </Button> */}
        </div>

        <div className="h-9 inline-flex items-center gap-3 px-4 bg-white rounded-full border border-muted shadow-sm group hover:border-indigo-200 transition-all cursor-pointer select-none"
             onClick={() => setIncludeInactive(!includeInactive)}>
           <div className={`w-8 h-4 rounded-full relative transition-colors ${includeInactive ? 'bg-navy' : 'bg-zinc-200'}`}>
              <div className={`absolute top-0.5 w-3 h-3 bg-white rounded-full transition-all ${includeInactive ? 'left-4.5' : 'left-0.5'}`} />
           </div>
           <span className="text-[10px] font-black uppercase tracking-widest text-navy/60 group-hover:text-navy transition-colors leading-none">Show Inactivated</span>
           <div className="w-px h-4 bg-muted/50 mx-1" />
           <Button 
            variant="ghost" 
            size="sm" 
            onClick={async (e) => {
              e.stopPropagation();
              const hide = showGlobalLoader('Reloading Student Directory...');
              await fetchStudents(studentQueryParams);
              hide();
            }} 
            className="text-muted-foreground hover:text-navy p-0 h-auto leading-none"
          >
            <RefreshCw size={14} className="mr-1.5" /> Reload
          </Button>
        </div>
      </div>

      {error ? (
        <div className="text-center py-20 bg-white rounded-xl border border-muted shadow-sm">
           <AlertCircle className="mx-auto text-status-due mb-4" size={48} />
           <p className="text-muted-foreground font-medium">{error}</p>
        </div>
      ) : (
        <Table
          columns={columns}
          data={students || []}
          loading={loading}
          pagination={{
            total,
            page,
            limit,
            onPageChange: (p) => setPage(p),
            onLimitChange: (l) => { setLimit(l); setPage(1); }
          }}
          searchable
          searchValue={searchTerm}
          onSearchChange={setSearchTerm}
          searchPlaceholder="Filter by roll no, name, or group..."
          selectable
          selection={selectedIds}
          onSelectionChange={setSelectedIds}
          bulkActions={[
            { 
              label: 'Assign Mentor', 
              icon: Users, 
              onClick: () => setShowBulkMentor(true) 
            },
            includeInactive ? {
              label: 'Reactivate Selected',
              icon: RefreshCw,
              onClick: () => setShowBulkActivate(true)
            } : { 
              label: 'Archive Students', 
              icon: Trash2, 
              onClick: () => setShowBulkDelete(true),
              variant: 'danger'
            }
          ]}

        />
      )}

      <Modal isOpen={showImport} onClose={() => setShowImport(false)} title="Import Students" size="2xl" bodyClassName="overflow-y-auto overflow-x-hidden lg:overflow-hidden flex flex-col p-3.5 sm:p-5">
         <ImportStepper 
            type="students" 
            classes={classes}
            onComplete={() => {
              setShowImport(false);
              fetchStudents(studentQueryParams);
            }} 
         />
      </Modal>

      <Modal
        isOpen={showAdd}
        onClose={() => {
          setShowAdd(false);
          setFormError('');
        }}
        title="Add Student"
        preventClose={submitting}
      >
        <form onSubmit={handleCreateSubmit} noValidate className="space-y-4">
          {formError && (
            <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-500" />
              <span>{formError}</span>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[10px] uppercase font-black tracking-widest text-muted-foreground mb-1">Roll Number <span className="text-red-500">*</span></label>
              <input type="text" value={formData.rollNo} onChange={e => setFormData({...formData, rollNo: e.target.value.toUpperCase()})} className="w-full h-11 px-4 border border-muted rounded-xl text-sm bg-offwhite/50 focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all font-mono" placeholder="e.g. 24691A32XX" required />
            </div>
            <div>
              <label className="block text-[10px] uppercase font-black tracking-widest text-muted-foreground mb-1">Full Name <span className="text-red-500">*</span></label>
              <input type="text" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} className="w-full h-11 px-4 border border-muted rounded-xl text-sm bg-offwhite/50 focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all" placeholder="Student full name" required />
            </div>
          </div>
          <div>
            <label className="block text-[10px] uppercase font-black tracking-widest text-muted-foreground mb-1">Email</label>
            <input type="email" value={formData.email} onChange={e => setFormData({...formData, email: e.target.value})} className="w-full h-11 px-4 border border-muted rounded-xl text-sm bg-offwhite/50 focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all" placeholder="student@mits.ac.in" />
          </div>
          <div>
            <label className="block text-[10px] uppercase font-black tracking-widest text-muted-foreground mb-1">Academic Group <span className="text-red-500">*</span></label>
            <SearchableSelect 
              options={classes.map(c => ({
                value: c._id,
                label: c.name,
                subLabel: `Semester ${c.semester}`
              }))}
              value={formData.classId}
              onChange={val => setFormData({...formData, classId: val})}
              placeholder="Select a class..."
            />
          </div>
          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-4 border-t border-muted/30">
            <Button type="button" variant="ghost" onClick={() => { setShowAdd(false); setFormError(''); }} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
            <Button type="submit" variant="primary" loading={submitting} className="w-full sm:w-auto">Add Student</Button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={showEdit}
        onClose={() => {
          setShowEdit(false);
          setFormError('');
        }}
        title="Update Student Record"
        preventClose={submitting}
      >
        <form onSubmit={handleEditSubmit} noValidate className="space-y-4">
          {formError && (
            <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-500" />
              <span>{formError}</span>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
               <label className="block text-[10px] uppercase font-black tracking-widest text-muted-foreground mb-1">Roll Number <span className="text-red-500">*</span></label>
               <input type="text" value={formData.rollNo} onChange={e => setFormData({...formData, rollNo: e.target.value.toUpperCase()})} className="w-full h-11 px-4 border border-muted rounded-xl text-sm bg-offwhite/50 focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all font-mono" required />
            </div>
            <div>
               <label className="block text-[10px] uppercase font-black tracking-widest text-muted-foreground mb-1">Full Name <span className="text-red-500">*</span></label>
               <input type="text" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} className="w-full h-11 px-4 border border-muted rounded-xl text-sm bg-offwhite/50 focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all" required />
            </div>
          </div>
          <div>
            <label className="block text-[10px] uppercase font-black tracking-widest text-muted-foreground mb-1">Email</label>
            <input type="email" value={formData.email} onChange={e => setFormData({...formData, email: e.target.value})} className="w-full h-11 px-4 border border-muted rounded-xl text-sm bg-offwhite/50 focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all" />
          </div>
          <div>
            <label className="block text-[10px] uppercase font-black tracking-widest text-muted-foreground mb-1">Academic Group <span className="text-red-500">*</span></label>
            <SearchableSelect 
              options={classes.map(c => ({
                value: c._id,
                label: c.name,
                subLabel: `Semester ${c.semester}`
              }))}
              value={formData.classId}
              onChange={val => setFormData({...formData, classId: val})}
              placeholder="Select a class..."
            />
          </div>
          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-4 border-t border-muted/30">
            <Button type="button" variant="ghost" onClick={() => { setShowEdit(false); setFormError(''); }} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
            <Button type="submit" variant="primary" loading={submitting} className="w-full sm:w-auto">Save Changes</Button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        isOpen={showDelete}
        onClose={() => setShowDelete(false)}
        onConfirm={handleDeleteConfirm}
        title="Archive Student Record"
        description={`You are about to archive the account for ${selectedStudent?.name}. They will be removed from all future clearance operations.`}
        confirmText="Archive"
        isDestructive={true}
        loading={submitting}
      />

      <ConfirmModal
        isOpen={showBulkDelete}
        onClose={() => setShowBulkDelete(false)}
        onConfirm={handleBulkDeactivateConfirm}
        title="Deactivate Multiple Students"
        description={`You are about to deactivate ${selectedIds.length} students. They will be removed from all future clearance operations.`}
        confirmText="Deactivate All"
        isDestructive={true}
        loading={submitting}
      />

      <ConfirmModal
        isOpen={showActivate}
        onClose={() => setShowActivate(false)}
        onConfirm={handleActivateConfirm}
        title="Reactivate Student"
        description={`You are about to reactivate the account for ${selectedStudent?.name}. They will be restored to the active student directory.`}
        confirmText="Reactivate"
        loading={submitting}
      />

      <ConfirmModal
        isOpen={showBulkActivate}
        onClose={() => setShowBulkActivate(false)}
        onConfirm={handleBulkActivateConfirm}
        title="Reactivate Multiple Students"
        description={`You are about to reactivate ${selectedIds.length} students. They will be restored to the active student directory.`}
        confirmText="Reactivate All"
        loading={submitting}
      />


      <Modal
        isOpen={showBulkMentor}
        onClose={() => {
          setShowBulkMentor(false);
          setBulkMentorError('');
        }}
        title="Bulk Mentor Assignment"
        preventClose={submitting}
      >
        <form onSubmit={handleBulkAssignMentor} className="space-y-4">
          <p className="text-sm text-muted-foreground">Assign a mentor to the {selectedIds.length} selected students.</p>
          {bulkMentorError && (
            <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-500" />
              <span>{bulkMentorError}</span>
            </div>
          )}
          <div>
            <label className="block text-[10px] uppercase font-black tracking-widest text-muted-foreground mb-1">Select Mentor <span className="text-red-500">*</span></label>
            <SearchableSelect 
              options={faculty.filter(f => f.roleTags?.includes('mentor')).map(f => ({
                value: f._id,
                label: f.name,
                subLabel: f.employeeId
              }))}
              value={bulkMentorId}
              onChange={val => setBulkMentorId(val)}
              placeholder="Select a faculty member..."
            />
          </div>
          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-4 border-t border-muted/30">
            <Button type="button" variant="ghost" onClick={() => { setShowBulkMentor(false); setBulkMentorError(''); }} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
            <Button type="submit" variant="primary" loading={submitting} className="w-full sm:w-auto">Assign Mentor</Button>
          </div>
        </form>
      </Modal>

      {/* ── Repair Confirm Modal ──────────────────────────────────────────── */}
      <ConfirmModal
        isOpen={showRepairConfirm}
        onClose={() => setShowRepairConfirm(false)}
        onConfirm={handleRepairConfirm}
        title="Fix Incorrectly Assigned Students"
        description={`This will automatically move ${repairAudit?.total ?? 0} student${(repairAudit?.total ?? 0) !== 1 ? 's' : ''} from Curriculum Master blueprints to their matching operational class (same department and semester). Students with no matching class will be unassigned and must be manually placed. This action cannot be undone.`}
        confirmText="Run Repair"
        isDestructive={false}
        loading={repairRunning}
      />
    </PageWrapper>
  );
};

export default StudentList;
