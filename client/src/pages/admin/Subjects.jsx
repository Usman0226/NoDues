import React, { useState, useEffect } from 'react';
import PageWrapper from '../../components/layout/PageWrapper';
import Table from '../../components/ui/Table';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import ActionMenu from '../../components/ui/ActionMenu';
import ConfirmModal from '../../components/ui/ConfirmModal';
import SearchableSelect from '../../components/ui/SearchableSelect';
import { useApi } from '../../hooks/useApi';
import { getSubjects, createSubject, updateSubject, deleteSubject, bulkDeleteSubjects, activateSubject, bulkActivateSubjects } from '../../api/subjects';
import { Plus, Upload, Filter, RefreshCw, AlertCircle, Edit, Trash2, CheckCircle } from 'lucide-react';
import ImportStepper from '../../components/import/ImportStepper';
import { useAuth } from '../../hooks/useAuth';
import { toast } from 'react-hot-toast';
import { useUI } from '../../hooks/useUI';

const Subjects = () => {
  const { showGlobalLoader } = useUI();
  const [showCreate, setShowCreate] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [showActivate, setShowActivate] = useState(false);
  // const [showBulkActivate, setShowBulkActivate] = useState(false);
  const [selectedSubject, setSelectedSubject] = useState(null);
  const [semesterFilter, setSemesterFilter] = useState('all');
  const [includeInactive, setIncludeInactive] = useState(false);
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const isHod = user?.role === 'hod' || user?.role === 'ao';
  const canManage = isAdmin || isHod;
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  const [showImport, setShowImport] = useState(false);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [searchValue, setSearchValue] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const { data: response, loading, error, request: fetchSubjects } = useApi(getSubjects);
  const subjects = React.useMemo(() => response?.data || [], [response?.data]);
  const total = response?.pagination?.total || 0;

  const [formData, setFormData] = useState({
    code: '',
    name: '',
    semester: 1,
    isElective: false
  });


  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchValue);
      setPage(1); // Reset to first page
    }, 500);
    return () => clearTimeout(timer);
  }, [searchValue]);

  useEffect(() => {
    const params = { 
      page, 
      limit, 
      search: debouncedSearch,
      semester: semesterFilter === 'all' ? undefined : semesterFilter,
      includeInactive: includeInactive || undefined
    };
    fetchSubjects(params);
  }, [fetchSubjects, page, limit, debouncedSearch, semesterFilter, includeInactive]);

  const handleCreate = async (e) => {
    e?.preventDefault();
    const code = formData.code.trim();
    const name = formData.name.trim();
    if (!code || !name) {
      const msg = 'Subject Code and Subject Title are required.';
      setFormError(msg);
      return toast.error(msg);
    }
    setFormError('');
    setSubmitting(true);
    try {
      await createSubject({ ...formData, code, name });
      toast.success('Subject added successfully');
      setShowCreate(false);
      fetchSubjects({ includeInactive });
      setFormData({ code: '', name: '', semester: 1, isElective: false });
    } catch (err) {
      const msg = err?.message || 'Failed to create subject';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditClick = (subject) => {
    setFormError('');
    setSelectedSubject(subject);
    setFormData({
      code: subject.code,
      name: subject.name,
      semester: subject.semester,
      isElective: subject.isElective
    });
    setShowEdit(true);
  };

  const handleEditSubmit = async (e) => {
    e?.preventDefault();
    const code = formData.code.trim();
    const name = formData.name.trim();
    if (!code || !name) {
      const msg = 'Subject Code and Subject Title are required.';
      setFormError(msg);
      return toast.error(msg);
    }
    setFormError('');
    setSubmitting(true);
    try {
      await updateSubject(selectedSubject._id, { ...formData, code, name });
      toast.success('Subject updated successfully');
      setShowEdit(false);
      fetchSubjects({ includeInactive });
    } catch (err) {
      const msg = err?.message || 'Failed to update subject';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteClick = (subject) => {
    setSelectedSubject(subject);
    setShowDelete(true);
  };

  const handleActivateClick = (subject) => {
    setSelectedSubject(subject);
    setShowActivate(true);
  };

  const handleActivateConfirm = async () => {
    setSubmitting(true);
    try {
      await activateSubject(selectedSubject._id);
      toast.success('Subject reactivated successfully');
      setShowActivate(false);
      fetchSubjects({ includeInactive });
    } catch (err) {
      toast.error(err?.message || 'Failed to reactivate subject');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteConfirm = async () => {
    setSubmitting(true);
    try {
      await deleteSubject(selectedSubject._id);
      toast.success('Subject deactivated successfully');
      setShowDelete(false);
      fetchSubjects({ includeInactive });
    } catch (err) {
      toast.error(err?.message || 'Failed to deactivate subject');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkDeleteConfirm = async () => {
    setSubmitting(true);
    try {
      await bulkDeleteSubjects(selectedIds);
      toast.success(`${selectedIds.length} subjects deactivated`);
      setShowBulkDelete(false);
      setSelectedIds([]);
      fetchSubjects({ includeInactive });
    } catch (err) {
      toast.error(err?.message || 'Failed to deactivate subjects');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkActivateConfirm = async () => {
    setSubmitting(true);
    try {
      await bulkActivateSubjects(selectedIds);
      toast.success(`${selectedIds.length} subjects reactivated`);
      setShowBulkActivate(false);
      setSelectedIds([]);
      fetchSubjects({ includeInactive });
    } catch (err) {
      toast.error(err?.message || 'Failed to reactivate subjects');
    } finally {
      setSubmitting(false);
    }
  };


  const columns = React.useMemo(() => [
    { key: 'code', label: 'Identity', render: (v) => <span className="font-mono text-[10px] font-black uppercase text-navy bg-offwhite px-2 py-0.5 rounded border border-muted/50">{v}</span> },
    { 
      key: 'name', 
      label: 'Component Name', 
      render: (v) => {
        const clean = typeof v === 'string' ? v.replace(/^[\s\-–—:]+/, '').trim() : v;
        return <span className="font-bold text-navy/80">{clean}</span>;
      }
    },
    { key: 'semester', label: 'Standard Sem', render: (v) => <span className="font-bold text-muted-foreground/60">{v}</span> },
    {
      key: 'isElective', label: 'Category', render: (v) => (
        <span className={`text-[9px] px-2 py-0.5 rounded-full font-black uppercase tracking-widest ${v ? 'bg-amber-50 text-amber-700' : 'bg-navy/5 text-navy/70'}`}>
          {v ? 'Elective' : 'Core'}
        </span>
      )
    },
    ...(canManage ? [{
      key: 'actions', label: '', sortable: false, render: (_, row) => (
        <div className="flex justify-end">
          <ActionMenu
            actions={[
              { label: 'Edit Subject', icon: Edit, onClick: () => handleEditClick(row) },
              row.isActive === false 
                ? { label: 'Reactivate', icon: RefreshCw, onClick: () => handleActivateClick(row) }
                : { label: 'Deactivate', icon: Trash2, onClick: () => handleDeleteClick(row), variant: 'danger' },
            ]}
          />
        </div>
      )
    }] : [])
  ], [canManage]);

  const [selectedIds, setSelectedIds] = useState([]);
  const [showBulkDelete, setShowBulkDelete] = useState(false);
  const [showBulkActivate, setShowBulkActivate] = useState(false);


  return (
    <PageWrapper title="Subjects" subtitle="Centralized academic component subject for institution-wide mapping">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
        <div className="flex flex-wrap gap-3 items-center">
          {canManage && (
            <Button variant="primary" size="sm" onClick={() => {
              setFormData({ code: '', name: '', semester: 1, isElective: false });
              setShowCreate(true);
            }} className="gap-2">
              <Plus size={14} /> Add Subject
            </Button>
          )}
          {canManage && (
            <Button variant="ghost" size="sm" onClick={() => setShowImport(true)} className="text-navy border border-muted hover:bg-offwhite gap-2">
              <Upload size={14} /> Import list
            </Button>
          )}
          <div className="w-[180px]">
             <SearchableSelect 
                options={[
                  { value: 'all', label: 'All Sessions' },
                  ...[1, 2, 3, 4, 5, 6, 7, 8].map((s) => ({ value: s, label: `Semester ${s}` }))
                ]}
                value={semesterFilter} 
                onChange={(val) => {
                  setSemesterFilter(val);
                  setPage(1);
                }}
                placeholder="Filter by Session"
                size="sm"
                className="rounded-full"
             />
          </div>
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
                const hide = showGlobalLoader('Refreshing Subject Catalog...');
                await fetchSubjects({ includeInactive });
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
          data={subjects}
          loading={loading}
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
          searchPlaceholder="Filter by code or identifier..."
          selectable
          selection={selectedIds}
          onSelectionChange={setSelectedIds}
          bulkActions={[
            ...(includeInactive ? [
              { 
                label: 'Reactivate Selected', 
                icon: RefreshCw, 
                onClick: () => setShowBulkActivate(true),
                variant: 'primary'
              }
            ] : [
              { 
                label: 'Delete Subjects', 
                icon: Trash2, 
                onClick: () => setShowBulkDelete(true),
                variant: 'danger'
              }
            ])
          ]}
        />

      )}

      {showCreate && (
        <Modal
          isOpen={showCreate}
          title="Add Subject"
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
              <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Subject Code <span className="text-red-500">*</span></label>
                <input 
                  type="text" 
                  value={formData.code}
                  onChange={e => setFormData({...formData, code: e.target.value.toUpperCase()})}
                  className="w-full h-11 px-4 rounded-xl border border-muted bg-offwhite/50 text-sm focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all font-mono" 
                  placeholder="e.g. 20CSE101" 
                  required
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Academic Semester</label>
                <SearchableSelect 
                  options={[1, 2, 3, 4, 5, 6, 7, 8].map((s) => ({
                    value: s,
                    label: `Semester ${s}`
                  }))}
                  value={formData.semester}
                  onChange={val => setFormData({...formData, semester: Number(val)})}
                  placeholder="Select Sem"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Subject Title <span className="text-red-500">*</span></label>
              <input 
                type="text" 
                value={formData.name}
                onChange={e => setFormData({...formData, name: e.target.value})}
                className="w-full h-11 px-4 rounded-xl border border-muted bg-offwhite/50 text-sm focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all font-bold" 
                placeholder="e.g. Data Structures" 
                required
              />
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-3">Subject Type</label>
              <div className="flex flex-wrap gap-6">
                <label className="flex items-center gap-3 cursor-pointer group">
                  <input 
                    type="radio" 
                    checked={!formData.isElective} 
                    onChange={() => setFormData({...formData, isElective: false})}
                    className="w-4 h-4 text-navy focus:ring-navy/10 border-muted"
                  />
                  <span className="text-xs font-bold text-navy/70 group-hover:text-navy transition-colors">Core Mandatory</span>
                </label>
                <label className="flex items-center gap-3 cursor-pointer group">
                  <input 
                    type="radio" 
                    checked={formData.isElective} 
                    onChange={() => setFormData({...formData, isElective: true})}
                    className="w-4 h-4 text-amber-600 focus:ring-amber-100 border-muted"
                  />
                  <span className="text-xs font-bold text-navy/70 group-hover:text-navy transition-colors">Elective</span>
                </label>
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button type="button" variant="ghost" onClick={() => { setShowCreate(false); setFormError(''); }} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button type="submit" variant="primary" loading={submitting} className="w-full sm:w-auto">Create Subject</Button>
            </div>
          </form>
        </Modal>
      )}

      {showEdit && (
        <Modal
          isOpen={showEdit}
          title="Edit Subject"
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
              <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Subject Code <span className="text-red-500">*</span></label>
                <input 
                  type="text" 
                  value={formData.code}
                  onChange={e => setFormData({...formData, code: e.target.value.toUpperCase()})}
                  className="w-full h-11 px-4 rounded-xl border border-muted bg-offwhite/50 text-sm focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all font-mono" 
                  placeholder="e.g. 20CSE101" 
                  required
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Academic Semester</label>
                <SearchableSelect 
                  options={[1, 2, 3, 4, 5, 6, 7, 8].map((s) => ({
                    value: s,
                    label: `Semester ${s}`
                  }))}
                  value={formData.semester}
                  onChange={val => setFormData({...formData, semester: Number(val)})}
                  placeholder="Select Sem"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Subject Title <span className="text-red-500">*</span></label>
              <input 
                type="text" 
                value={formData.name}
                onChange={e => setFormData({...formData, name: e.target.value})}
                className="w-full h-11 px-4 rounded-xl border border-muted bg-offwhite/50 text-sm focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all font-bold" 
                placeholder="e.g. Data Structures" 
                required
              />
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-3">Subject Type</label>
              <div className="flex flex-wrap gap-6">
                <label className="flex items-center gap-3 cursor-pointer group">
                  <input 
                    type="radio" 
                    checked={!formData.isElective} 
                    onChange={() => setFormData({...formData, isElective: false})}
                    className="w-4 h-4 text-navy focus:ring-navy/10 border-muted"
                  />
                  <span className="text-xs font-bold text-navy/70 group-hover:text-navy transition-colors">Core Mandatory</span>
                </label>
                <label className="flex items-center gap-3 cursor-pointer group">
                  <input 
                    type="radio" 
                    checked={formData.isElective} 
                    onChange={() => setFormData({...formData, isElective: true})}
                    className="w-4 h-4 text-amber-600 focus:ring-amber-100 border-muted"
                  />
                  <span className="text-xs font-bold text-navy/70 group-hover:text-navy transition-colors">Elective</span>
                </label>
              </div>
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
        title="Reactivate Subject"
        description={`Are you sure you want to reactivate ${selectedSubject?.name}? This will restore its visibility in the academic catalog.`}
        confirmText="Reactivate"
        isDestructive={false}
        loading={submitting}
      />

      <ConfirmModal
        isOpen={showBulkActivate}
        onClose={() => setShowBulkActivate(false)}
        onConfirm={handleBulkActivateConfirm}
        title="Reactivate Multiple Subjects"
        description={`You are about to reactivate ${selectedIds.length} subjects. This will make them available for assignments again.`}
        confirmText="Reactivate All"
        isDestructive={false}
        loading={submitting}
      />

      <ConfirmModal
        isOpen={showDelete}

        onClose={() => setShowDelete(false)}
        onConfirm={handleDeleteConfirm}
        title="Deactivate Subject"
        description={`Are you sure you want to deactivate ${selectedSubject?.name}? This will prevent further assignments and mark it as archived.`}
        confirmText="Deactivate"
        isDestructive={true}
        loading={submitting}
      />

      <ConfirmModal
        isOpen={showBulkDelete}
        onClose={() => setShowBulkDelete(false)}
        onConfirm={handleBulkDeleteConfirm}
        title="Deactivate Multiple Subjects"
        description={`You are about to deactivate ${selectedIds.length} subjects. This will prevent them from being assigned to new classes.`}
        confirmText="Deactivate All"
        isDestructive={true}
        loading={submitting}
      />

      <Modal isOpen={showImport} onClose={() => setShowImport(false)} title="Import Subjects" size="2xl" bodyClassName="overflow-y-auto overflow-x-hidden lg:overflow-hidden flex flex-col p-3.5 sm:p-5">
         <ImportStepper 
            type="subjects" 
            onComplete={() => {
              setShowImport(false);
              fetchSubjects();
            }} 
         />
      </Modal>
    </PageWrapper>
  );
};

export default Subjects;