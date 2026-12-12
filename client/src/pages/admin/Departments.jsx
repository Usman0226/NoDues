import React, { useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import PageWrapper from '../../components/layout/PageWrapper';
import { Building2, Users, GraduationCap, BookOpen, Layers, ArrowRight, RefreshCw, AlertCircle, Plus, Edit2 } from 'lucide-react';
import { useApi } from '../../hooks/useApi';
import { useNavigationStack } from '../../hooks/useNavigationStack';
import { getDepartments, createDepartment, updateDepartment } from '../../api/departments';
import { getFaculty } from '../../api/faculty';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import SearchableSelect from '../../components/ui/SearchableSelect';
import { toast } from 'react-hot-toast';

const Departments = () => {
  const { data: response, loading, error, request: fetchDepts } = useApi(getDepartments, { 
    immediate: true,
    queryKey: ['departments'] 
  });
  const depts = useMemo(() => response?.data || [], [response?.data]);
  
  const { setBreadcrumbs } = useNavigationStack();

  React.useEffect(() => {
    setBreadcrumbs([
      { label: 'NoDues', path: '/admin' },
      { label: 'Departments', path: '/admin/departments', isCurrent: true }
    ]);
  }, [setBreadcrumbs]);
  
  const [showModal, setShowModal] = useState(false);
  const [editingDept, setEditingDept] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [facultyList, setFacultyList] = useState([]);

  const [formData, setFormData] = useState({
    name: '',
    hodId: ''
  });

  const { request: loadFaculty } = useApi(getFaculty);

  const openCreateModal = async () => {
    setFormError('');
    setEditingDept(null);
    setFormData({ name: '', hodId: '' });
    setShowModal(true);
    fetchFacultyList();
  };

  const openEditModal = (e, dept) => {
    e.preventDefault(); // Prevent navigating to /classes
    setFormError('');
    setEditingDept(dept);
    setFormData({ name: dept.name, hodId: dept.hod?._id || '' });
    setShowModal(true);
    fetchFacultyList();
  };

  const fetchFacultyList = async () => {
    try {
      const res = await loadFaculty({ limit: 1000 }); // get all faculty
      setFacultyList(res?.data || []);
    } catch (err) {
      toast.error(err?.message || 'Failed to load faculty list');
    }
  };

  const deptStats = useMemo(() => {
    const total = depts.length;
    const withHod = depts.filter((d) => d.hod?._id || d.hod?.name).length;
    const classes = depts.reduce((n, d) => n + (d.classCount || 0), 0);
    return { total, withHod, withoutHod: total - withHod, classes };
  }, [depts]);

  const handleSubmit = async (e) => {
    e?.preventDefault();
    const trimmedName = formData.name.trim();
    if (!trimmedName) {
      const msg = 'Department name is required.';
      setFormError(msg);
      return toast.error(msg);
    }
    setFormError('');
    setSubmitting(true);
    try {
      const payload = { ...formData, name: trimmedName };
      if (editingDept) {
        await updateDepartment(editingDept._id, payload);
        toast.success('Department updated successfully');
      } else {
        await createDepartment(payload);
        toast.success('Department created successfully');
      }
      setShowModal(false);
      fetchDepts();
    } catch (err) {
      const msg = err?.message || 'Failed to save department';
      setFormError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !depts.length) {
    return (
      <PageWrapper title="Departments" subtitle="Fetching academic structure...">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 animate-pulse">
           {[1, 2].map(i => <div key={i} className="h-64 bg-muted/5 rounded-2xl border border-muted"></div>)}
        </div>
      </PageWrapper>
    );
  }

  if (error) {
    return (
      <PageWrapper title="Departments" subtitle="Sync interrupted">
        <div className="text-center py-16 bg-white rounded-2xl border border-muted shadow-sm">
          <AlertCircle className="mx-auto text-status-due mb-4" size={48} />
          <h2 className="text-xl font-black text-navy mb-2">Structure Unavailable</h2>
          <p className="text-muted-foreground mb-6 max-w-sm mx-auto">{error}</p>
          <Button variant="primary" onClick={() => fetchDepts()}>
             <RefreshCw size={14} className="mr-2" /> Retry
          </Button>
        </div>
      </PageWrapper>
    );
  }

  return (
    <PageWrapper title="Departments">
      {depts.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 mb-6 text-[10px] font-black uppercase tracking-widest text-navy">
          <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white border border-muted shadow-sm">
            {deptStats.total} departments
          </span>
          <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-emerald-50 border border-emerald-100 text-emerald-800">
            {deptStats.withHod} with HoD
          </span>
          <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-amber-50 border border-amber-100 text-amber-900">
            {deptStats.withoutHod} unassigned
          </span>
          <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-offwhite border border-muted text-muted-foreground">
            {deptStats.classes} classes total
          </span>
          <span className="text-[11px] font-semibold normal-case tracking-normal text-muted-foreground">
            Assign HoD when creating or editing a department.
          </span>
        </div>
      )}

      <div className="flex items-center justify-between gap-4 mb-8">
        <div className="flex items-center gap-3">
          <Button variant="primary" size="sm" onClick={openCreateModal}>
            <Plus size={14} className="mr-2"/> New Department
          </Button>
        </div>

        <Button variant="ghost" size="sm" onClick={() => fetchDepts()} className="text-muted-foreground border border-muted hover:bg-offwhite rounded-full">
          <RefreshCw size={14} className="mr-2"/> Reload
        </Button>
      </div>

      {depts.length === 0 ? (
        <div className="text-center py-16 bg-white rounded-2xl border border-muted shadow-sm border-dashed">
           <Building2 className="mx-auto text-muted-foreground/20 mb-4" size={64} />
           <p className="text-muted-foreground font-medium">No departments found. Create one to get started.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          {(depts || []).map((dept) => (
            <Link key={dept._id} to={`/admin/departments/${dept._id}/classes`}
              className="bg-white rounded-2xl border border-muted shadow-sm p-8 flex flex-col hover:shadow-md transition-academic group relative">
              <div className="flex items-start justify-between mb-6">
                <div className="flex items-center gap-4">
                  <div className="h-14 w-14 rounded-xl bg-offwhite flex items-center justify-center group-hover:bg-navy/5 transition-colors">
                    <Building2 size={28} className="text-navy/70" />
                  </div>
                  <div>
                    <h3 className="text-xl font-black text-navy group-hover:text-gold transition-colors">{dept.name}</h3>
                    <p className="text-[10px] uppercase font-black tracking-widest text-muted-foreground/60 mt-1">HOD: {dept.hod?.name || 'Not Assigned'}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={(e) => openEditModal(e, dept)} className="text-muted-foreground hover:text-navy p-2 rounded-full hover:bg-muted/10 transition-colors">
                    <Edit2 size={16} />
                  </button>
                  <ArrowRight size={20} className="text-muted-foreground group-hover:text-gold transition-all translate-x-0 group-hover:translate-x-1" />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 mt-auto border-t border-muted/30 pt-6">
                <div className="p-3.5 rounded-xl bg-offwhite/50 text-center border border-muted/30">
                  <BookOpen size={14} className="text-navy mx-auto mb-1.5 opacity-60" />
                  <p className="text-lg font-black text-navy">{dept.classCount || 0}</p>
                  <p className="text-[9px] uppercase tracking-widest text-muted-foreground font-bold leading-none">Classes</p>
                </div>
                <div className="p-3.5 rounded-xl bg-offwhite/50 text-center border border-muted/30">
                  <Layers size={14} className={`mx-auto mb-1.5 ${dept.activeBatchCount > 0 ? 'text-gold' : 'text-muted-foreground opacity-40'}`} />
                  <p className="text-lg font-black text-navy">{dept.activeBatchCount || 0}</p>
                  <p className="text-[9px] uppercase tracking-widest text-muted-foreground font-bold leading-none">Active Batches</p>
                </div>
                <div className="p-3.5 rounded-xl bg-offwhite/50 text-center border border-muted/30">
                  <GraduationCap size={14} className="text-navy mx-auto mb-1.5 opacity-60" />
                  <p className="text-lg font-black text-navy">{dept.studentCount || 0}</p>
                  <p className="text-[9px] uppercase tracking-widest text-muted-foreground font-bold leading-none">Students</p>
                </div>
                <div className="p-3.5 rounded-xl bg-offwhite/50 text-center border border-muted/30">
                  <Users size={14} className="text-navy mx-auto mb-1.5 opacity-60" />
                  <p className="text-lg font-black text-navy">{dept.facultyCount || 0}</p>
                  <p className="text-[9px] uppercase tracking-widest text-muted-foreground font-bold leading-none">Faculty</p>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}

      <Modal
        isOpen={showModal}
        title={editingDept ? "Edit Department" : "Create Department"}
        onClose={() => {
          setShowModal(false);
          setFormError('');
        }}
        preventClose={submitting}
      >
        <form onSubmit={handleSubmit} noValidate className="space-y-6">
          {formError && (
            <div role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-500" />
              <span>{formError}</span>
            </div>
          )}
          <div>
            <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Department Name <span className="text-red-500">*</span></label>
            <input 
              type="text" 
              value={formData.name}
              onChange={e => setFormData({...formData, name: e.target.value})}
              className="w-full h-11 px-4 rounded-xl border border-muted bg-offwhite/50 text-sm focus:outline-none focus:ring-2 focus:ring-navy/5 transition-all font-bold uppercase" 
              placeholder="e.g. CSE" 
              required
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Assign HoD (Optional)</label>
            <SearchableSelect 
              options={facultyList.map(f => ({
                value: f._id,
                label: f.name,
                subLabel: f.employeeId
              }))}
              value={formData.hodId}
              onChange={val => setFormData({...formData, hodId: val})}
              placeholder="No HoD Assigned"
            />
          </div>
          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
            <Button type="button" variant="ghost" onClick={() => { setShowModal(false); setFormError(''); }} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
            <Button type="submit" variant="primary" loading={submitting} className="w-full sm:w-auto">
              {editingDept ? "Save Changes" : "Create Department"}
            </Button>
          </div>
        </form>
      </Modal>
    </PageWrapper>
  );
};

export default Departments;
