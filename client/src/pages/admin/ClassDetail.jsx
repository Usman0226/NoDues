import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import PageWrapper from '../../components/layout/PageWrapper';
import Table from '../../components/ui/Table';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import Modal from '../../components/ui/Modal';
import ActionMenu from '../../components/ui/ActionMenu';
import ConfirmModal from '../../components/ui/ConfirmModal';
import SearchableSelect from '../../components/ui/SearchableSelect';
import ImportStepper from '../../components/import/ImportStepper';
import { useApi } from '../../hooks/useApi';
import { getClass, getClasses, initiateBatch, cloneSubjects, addSubjectToClass, updateClassSubject, removeClassSubject, bulkRemoveClassSubjects, propagateCohortSubjects } from '../../api/classes';
import { createStudent, updateStudent, deleteStudent, assignMentor, addElective, removeElective, bulkDeactivateStudents, bulkAssignMentor } from '../../api/students';
import { getFaculty } from '../../api/faculty';
import { getSubjects, createSubject } from '../../api/subjects';
import { Plus, Upload, Users, BookOpen, Layers, CheckCircle, AlertTriangle, Copy, UserPlus, ArrowLeft, Play, RefreshCw, AlertCircle, Edit, Trash2, Search, X, ChevronDown, GraduationCap, Share2 } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { useNavigationStack } from '../../hooks/useNavigationStack';
import { toast } from 'react-hot-toast';
import PromoteStudentsModal from '../../components/classes/PromoteStudentsModal';
import { formatSectionDisplayName } from '../../utils/formatters';



const BASE_TABS = [
  { key: 'students', label: 'Students', icon: Users },
  { key: 'subjects', label: 'Subjects', icon: BookOpen },
  { key: 'batch', label: 'History', icon: Layers },
];

const ClassDetail = () => {

  const { classId } = useParams();
  const navigate = useNavigate();
  const [tab, setTab] = useState('students');
  const [showImport, setShowImport] = useState(null);
  const [showAddStudent, setShowAddStudent] = useState(false);
  const [showPromote, setShowPromote] = useState(false);
  const [showInitiate, setShowInitiate] = useState(false);
  const [initiateForm, setInitiateForm] = useState({ deadline: '' });
  
  const [showAddSubject, setShowAddSubject] = useState(false);
  const [showQuickAddSubject, setShowQuickAddSubject] = useState(false);
  const [quickSubjectForm, setQuickSubjectForm] = useState({ name: '', code: '', isElective: false });
  const [showEditSubject, setShowEditSubject] = useState(false);
  const [showDeleteSubject, setShowDeleteSubject] = useState(false);
  const [selectedSubject, setSelectedSubject] = useState(null);
  const [subjectFormData, setSubjectFormData] = useState({ subjectId: '', facultyId: '', subjectCode: '' });

  const [showClone, setShowClone] = useState(false);
  
  const [showEditStudent, setShowEditStudent] = useState(false);
  const [showDeleteStudent, setShowDeleteStudent] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [studentFormData, setStudentFormData] = useState({ name: '', rollNo: '', email: '' });
  const [addStudentFormData, setAddStudentFormData] = useState({ name: '', rollNo: '', email: '' });
  
  const [showAssignMentor, setShowAssignMentor] = useState(false);
  const [showManageElectives, setShowManageElectives] = useState(false);
  
  const [showMapElective, setShowMapElective] = useState(false);
  const [selectedElective, setSelectedElective] = useState(null);
  const [electiveSelections, setElectiveSelections] = useState({});
  
  const [cloneSourceId, setCloneSourceId] = useState('');
  const [syncingCohort, setSyncingCohort] = useState(false);
  
  const [submitting, setSubmitting] = useState(false);
  const [selectedStudentIds, setSelectedStudentIds] = useState([]);
  const [selectedMappingIds, setSelectedMappingIds] = useState([]);
  const [showBulkDeleteStudents, setShowBulkDeleteStudents] = useState(false);
  const [showBulkAssignMentor, setShowBulkAssignMentor] = useState(false);
  const [showBulkRemoveSubjects, setShowBulkRemoveSubjects] = useState(false);
  const [bulkMentorId, setBulkMentorId] = useState('');
  const [studentsList, setStudentsList] = useState([]);
  const [loadingStudentId, setLoadingStudentId] = useState(null);
  const [updatingAssignmentId, setUpdatingAssignmentId] = useState(null);

  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isHod = user?.role === 'hod' || user?.role === 'ao';
  const basePath = isHod ? '/hod' : '/admin';

  const { data: response, loading, refreshing, error, request: fetchClass } = useApi(() => getClass(classId), { 
    immediate: true,
    queryKey: ['class', classId],
    queryOptions: {
      retry: (failureCount, err) => err?.statusCode !== 404 && err?.statusCode !== 403 && failureCount < 1,
    },
  });
  const facultyOptions = useMemo(() => ({
    immediate: true,
    params: { limit: 500, departmentId: 'all' },
    queryKey: ['faculty', 'all', { limit: 500, departmentId: 'all' }]
  }), []);

  const { data: facultyResponse } = useApi(getFaculty, facultyOptions);

  const classData = useMemo(() => response?.data || {}, [response?.data]);
  const students = useMemo(() => classData?.students || [], [classData?.students]);
  const subjects = useMemo(() => {
    const raw = (Array.isArray(classData?.subjectAssignments) && classData.subjectAssignments.length > 0)
      ? classData.subjectAssignments
      : (Array.isArray(classData?.subjects) && classData.subjects.length > 0)
        ? classData.subjects
        : (classData?.subjectAssignments || classData?.subjects || []);
    return raw.map((item) => ({
      ...item,
      _id: item._id || item.assignmentId || item.subjectId,
    }));
  }, [classData?.subjectAssignments, classData?.subjects]);

  useEffect(() => {
    const validIds = new Set(subjects.map((s) => s._id).filter(Boolean));
    setSelectedMappingIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [subjects]);
  const pastBatches = useMemo(() => classData?.batchHistory || [], [classData?.batchHistory]);
  const activeBatch = classData?.activeBatch;
  const tabs = useMemo(() => {
    if (classData?.isMaster) {
      return [{ key: 'subjects', label: 'Curriculum Subjects', icon: BookOpen }];
    }
    return BASE_TABS;
  }, [classData?.isMaster]);

  useEffect(() => {
    if (classData?.isMaster && tab !== 'subjects') {
      setTab('subjects');
    }
  }, [classData?.isMaster, tab]);

  // Auto-refresh class details when background import tasks finish
  useEffect(() => {
    const handleImportComplete = () => {
      fetchClass();
    };
    window.addEventListener('import-complete', handleImportComplete);
    return () => window.removeEventListener('import-complete', handleImportComplete);
  }, [fetchClass]);

  const facultyList = useMemo(() => facultyResponse?.data || [], [facultyResponse?.data]);
  
  const allFacultyOptions = useMemo(() => {
    return facultyList.map(f => ({
      value: f._id,
      label: f.name,
      subLabel: `${f.employeeId || 'No ID'} · ${f.departmentId?.name || f.department || ''}`
    }));
  }, [facultyList]);
  
  useEffect(() => {
    if (response?.data?.students) {
      setStudentsList(response.data.students);
    }
  }, [response]);

  const departmentId = classData?.departmentId || classData?.department;

  const { setBreadcrumbs } = useNavigationStack();

  useEffect(() => {
    if (!classData?.name) return;
    const deptName = classData.departmentName || 'Department';
    const deptId = typeof departmentId === 'object' ? departmentId?._id : departmentId;
    const displayName = classData?.isMaster ? `Semester ${classData.semester} Master Syllabus` : formatSectionDisplayName(classData.name, classData.semester);
    const tabLabel = classData?.isMaster ? 'Subjects' : tab === 'students' ? 'Students' : tab === 'subjects' ? 'Subjects' : 'History';

    const crumbs = [
      { label: 'NoDues', path: isHod ? '/hod' : '/admin' },
      ...(isHod
        ? [{ label: 'Academic Groups', path: '/hod/classes' }]
        : [
            { label: 'Departments', path: '/admin/departments' },
            ...(deptId ? [{ label: deptName, path: `/admin/departments/${deptId}/classes` }] : [])
          ]),
      { label: displayName, path: isHod ? `/hod/class/${classId}` : `/admin/class/${classId}` },
      { label: tabLabel, isCurrent: true }
    ];
    setBreadcrumbs(crumbs);
  }, [setBreadcrumbs, classData, isHod, classId, tab, departmentId]);

  const [otherClasses, setOtherClasses] = useState([]);
  useEffect(() => {
    if (!departmentId) return;
    getClasses({ departmentId, limit: 100 })
      .then((res) => setOtherClasses((res?.data || []).filter((c) => c._id !== classId)))
      .catch(() => {}); // silent — non-critical
  }, [departmentId, classId]);

  const { data: deptSubjectsRes, request: fetchGlobalSubjects } = useApi(() => getSubjects({ limit: 100 }), { 
    immediate: true,
    queryKey: ['global-subjects']
  });
  const globalSubjects = useMemo(() => deptSubjectsRes?.data || [], [deptSubjectsRes?.data]);

  useEffect(() => {
    if (showAddSubject) setSubjectFormData({ subjectId: '', facultyId: '', subjectCode: '' });
  }, [showAddSubject]);

  const preflight = useMemo(() => {
    const missingMentors = studentsList.filter(s => !s.mentorId).length;
    return [
      { label: 'Roster Loaded', ok: studentsList.length > 0, detail: `${studentsList.length} students enrolled` },
      { label: 'Subject Load', ok: subjects.length > 0, detail: `${subjects.length} assignments` },
      { label: 'Class Teacher', ok: !!classData?.classTeacher, detail: classData?.classTeacherName || 'Not Assigned' },
      { 
        label: 'Mentor Mapping', 
        ok: missingMentors === 0, 
        detail: missingMentors > 0 ? `${missingMentors} missing` : 'All mapped',
        isCritical: true,
        missingCount: missingMentors
      },
    ];
  }, [studentsList, subjects, classData]);

  const canInitiate = preflight.every(p => p.ok);

  const onInitiateSubmit = async () => {
    setSubmitting(true);
    try {
      await initiateBatch(classId, initiateForm.deadline);
      toast.success('No-Due Batch initiated for this class');
      setShowInitiate(false);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Initiation failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditStudentClick = (student) => {
    setSelectedStudent(student);
    setStudentFormData({ name: student.name, rollNo: student.rollNo, email: student.email || '' });
    setShowEditStudent(true);
  };

  const handleEditStudentSubmit = async () => {
    if (!studentFormData.name || !studentFormData.rollNo) return toast.error('Required fields missing');
    setSubmitting(true);
    try {
      await updateStudent(selectedStudent._id, studentFormData);
      toast.success('Student record updated');
      setShowEditStudent(false);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to update student');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteStudentClick = (student) => {
    setSelectedStudent(student);
    setShowDeleteStudent(true);
  };

  const handleDeleteStudentConfirm = async () => {
    setSubmitting(true);
    try {
      await deleteStudent(selectedStudent._id);
      toast.success('Student record archived');
      setShowDeleteStudent(false);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to delete student');
    } finally {
      setSubmitting(false);
    }
  };
  
  const handleCreateStudentSubmit = async () => {
    if (!addStudentFormData.name || !addStudentFormData.rollNo) return toast.error('Required fields missing');
    setSubmitting(true);
    try {
      await createStudent({ ...addStudentFormData, classId });
      toast.success('Candidate registered successfully');
      setShowAddStudent(false);
      setAddStudentFormData({ name: '', rollNo: '', email: '' });
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to register candidate');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickSubjectSubmit = async () => {
    if (!quickSubjectForm.name || !quickSubjectForm.code) return toast.error('Required fields missing');
    setSubmitting(true);
    try {
      const parentDept = classData.departmentId;
      const res = await createSubject({ ...quickSubjectForm, departmentId: parentDept });
      toast.success('Subject created successfully');
      
      await fetchGlobalSubjects();
      
      // Auto-select the new subject in the assignment form
      setSubjectFormData({ ...subjectFormData, subjectId: res.data._id || res.data.id, subjectCode: res.data.code });
      
      setShowQuickAddSubject(false);
      setQuickSubjectForm({ name: '', code: '', isElective: false });
    } catch (err) {
      toast.error(err?.message || 'Failed to create subject');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloneSubjects = async () => {
    if (!cloneSourceId) return toast.error('Select a source group');
    setSubmitting(true);
    try {
      await cloneSubjects(classId, cloneSourceId);
      toast.success('Subject mapping inherited seamlessly');
      setShowClone(false);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to Import Subjects');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSyncCohortSubjects = async () => {
    setSyncingCohort(true);
    try {
      const res = await propagateCohortSubjects(classId, { overwrite: false });
      toast.success(res?.data?.message || res?.message || 'Curriculum synchronized across cohort sections');
    } catch (err) {
      toast.error(err?.message || 'Failed to sync cohort subjects');
    } finally {
      setSyncingCohort(false);
    }
  };

  const handleAddSubjectSubmit = async () => {
    if (!subjectFormData.subjectId) return toast.error('Please select a subject');
    setSubmitting(true);
    try {
      await addSubjectToClass(classId, subjectFormData);
      toast.success('Subject added to class');
      setShowAddSubject(false);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to add subject');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditSubjectClick = useCallback((assignment) => {
    setSelectedSubject(assignment);
    const faculty = assignment.faculty || {};
    setSubjectFormData({ 
      subjectId: assignment.subjectId, 
      facultyId: faculty._id || '', 
      subjectCode: assignment.subjectCode || '' 
    });
    setShowEditSubject(true);
  }, []);

  const handleEditSubjectSubmit = async () => {
    setSubmitting(true);
    try {
      // NOTE: backend updateClassSubject needs classId, assignmentId (_id from mapping)
      const assignmentId = selectedSubject._id || selectedSubject.assignmentId;
      await updateClassSubject(classId, assignmentId, {
        facultyId: subjectFormData.facultyId || null,
        subjectCode: subjectFormData.subjectCode
      });
      toast.success('Mapping updated');
      setShowEditSubject(false);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to update mapping');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteSubjectClick = useCallback((assignment) => {
    setSelectedSubject(assignment);
    setShowDeleteSubject(true);
  }, []);

  const handleDeleteSubjectConfirm = async () => {
    const assignmentId = selectedSubject?._id || selectedSubject?.assignmentId || selectedSubject?.subjectId;
    if (!assignmentId) {
      toast.error('Invalid subject mapping identifier');
      setShowDeleteSubject(false);
      setSelectedSubject(null);
      return;
    }

    setSubmitting(true);
    try {
      await removeClassSubject(classId, assignmentId);
      toast.success('Mapping removed');
      setSelectedMappingIds((prev) => prev.filter((id) => id !== assignmentId));
      setShowDeleteSubject(false);
      setSelectedSubject(null);
      await queryClient.invalidateQueries({ queryKey: ['class', classId] });
      queryClient.invalidateQueries({ queryKey: ['classes'] });
    } catch (err) {
      toast.error(err?.message || 'Failed to remove mapping');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAssignFaculty = useCallback(async (assignmentId, val) => {
    const selectedFac = val && !val.startsWith('named:')
      ? facultyList.find(f => f._id === val)
      : null;
    const namedFaculty = val?.startsWith('named:') ? val.replace('named:', '') : null;

    const newFacultyObj = selectedFac
      ? { _id: selectedFac._id, name: selectedFac.name, employeeId: selectedFac.employeeId }
      : (namedFaculty ? { _id: null, name: namedFaculty } : null);

    setUpdatingAssignmentId(assignmentId);

    // 1. Snapshot previous cache for instant rollback on error
    const previousCache = queryClient.getQueryData(['class', classId]);

    // 2. Optimistic UI update: zero screen reload, zero flash, instant display
    queryClient.setQueryData(['class', classId], (old) => {
      if (!old?.data) return old;
      const assignments = old.data.subjectAssignments || old.data.subjects || [];
      const updated = assignments.map((item) => {
        if ((item._id || item.assignmentId) === assignmentId) {
          return {
            ...item,
            faculty: newFacultyObj,
          };
        }
        return item;
      });

      return {
        ...old,
        data: {
          ...old.data,
          subjectAssignments: updated,
          ...(old.data.subjects ? { subjects: updated } : {}),
        },
      };
    });

    // 3. Persist update to database without full-table reload
    try {
      const res = await updateClassSubject(classId, assignmentId, {
        facultyId: selectedFac?._id || null,
      });
      toast.success('Faculty updated');

      // 4. Sync confirmed server data into cache
      const serverFaculty = res?.data?.faculty;
      if (serverFaculty) {
        queryClient.setQueryData(['class', classId], (old) => {
          if (!old?.data) return old;
          const assignments = old.data.subjectAssignments || old.data.subjects || [];
          const confirmed = assignments.map((item) => {
            if ((item._id || item.assignmentId) === assignmentId) {
              return {
                ...item,
                faculty: serverFaculty,
              };
            }
            return item;
          });

          return {
            ...old,
            data: {
              ...old.data,
              subjectAssignments: confirmed,
              ...(old.data.subjects ? { subjects: confirmed } : {}),
            },
          };
        });
      }
    } catch (err) {
      // 5. Clean rollback if server rejects or network drops
      if (previousCache) {
        queryClient.setQueryData(['class', classId], previousCache);
      }
      toast.error(err?.message || 'Failed to update faculty');
    } finally {
      setUpdatingAssignmentId(null);
    }
  }, [classId, facultyList, queryClient]);

  const handleMapElectiveClick = useCallback((assignment) => {
    if (!assignment.faculty) {
      toast.error('Assign a handling faculty to this elective first.');
      return;
    }
    setSelectedElective(assignment);
    const initialSelections = {};
    students.forEach(s => {
      const isAssigned = s.electiveSubjects?.some(e => e.subjectId === assignment.subjectId);
      initialSelections[s._id] = !!isAssigned;
    });
    setElectiveSelections(initialSelections);
    setShowMapElective(true);
  }, [students]);

  const handleMentorChange = async (studentId, newMentorId) => {
    const oldStudent = studentsList.find(s => s._id === studentId);
    const newMentor = facultyList.find(f => f._id === newMentorId);
    
    setStudentsList(prev => prev.map(s => 
      s._id === studentId ? { ...s, mentorId: newMentorId, mentorName: newMentor?.name || 'Not Assigned', _isUpdating: true } : s
    ));
    setLoadingStudentId(studentId);

    try {
      await assignMentor(studentId, newMentorId);
      toast.success(`Mentor assigned to ${oldStudent.name}`);
      setTimeout(() => {
        setStudentsList(prev => prev.map(s => s._id === studentId ? { ...s, _isUpdating: false } : s));
      }, 500);
    } catch (err) {
      setStudentsList(prev => prev.map(s => 
        s._id === studentId ? { ...s, mentorId: oldStudent.mentorId, mentorName: oldStudent.mentorName, _isUpdating: false } : s
      ));
      toast.error(err?.message || 'Failed to update mentor');
    } finally {
      setLoadingStudentId(null);
    }
  };

  // Local SearchableMentorSelect removed in favor of global SearchableSelect

  const [studentElectiveSelections, setStudentElectiveSelections] = useState({});
  const handleManageElectivesClick = (student) => {
    setSelectedStudent(student);
    const initial = {};
    const classElectives = subjects.filter(s => s.isElective);
    classElectives.forEach(e => {
       const isAssigned = student.electiveSubjects?.some(es => es.subjectId === e.subjectId);
       initial[e.subjectId] = !!isAssigned;
    });
    setStudentElectiveSelections(initial);
    setShowManageElectives(true);
  };

  const handleManageElectivesSubmit = async () => {
    setSubmitting(true);
    try {
      const classElectives = subjects.filter(s => s.isElective);
      const promises = classElectives.map(async (e) => {
        const isCurrentlyAssigned = selectedStudent.electiveSubjects?.some(es => es.subjectId === e.subjectId);
        const shouldBeAssigned = studentElectiveSelections[e.subjectId];

        if (shouldBeAssigned && !isCurrentlyAssigned) {
          await addElective(selectedStudent._id, {
            subjectId: e.subjectId,
            facultyId: e.faculty?._id
          });
        } else if (!shouldBeAssigned && isCurrentlyAssigned) {
          const assignmentToDel = selectedStudent.electiveSubjects.find(es => es.subjectId === e.subjectId);
          await removeElective(selectedStudent._id, assignmentToDel._id);
        }
      });
      await Promise.all(promises);
      toast.success('Electives updated for candidate');
      setShowManageElectives(false);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to fully update electives');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAssignMentorSubmit = async () => {
    if (!studentFormData.mentorId) return toast.error('Select a mentor');
    setSubmitting(true);
    try {
      await assignMentor(selectedStudent._id, studentFormData.mentorId);
      toast.success('Mentor assigned successfully');
      setShowAssignMentor(false);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to assign mentor');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMapElectiveSubmit = async () => {
    setSubmitting(true);
    let successCount = 0;
    try {
      const promises = students.map(async (s) => {
        const isCurrentlyAssigned = s.electiveSubjects?.some(e => e.subjectId === selectedElective.subjectId);
        const shouldBeAssigned = electiveSelections[s._id];
        
        if (shouldBeAssigned && !isCurrentlyAssigned) {
          await addElective(s._id, {
            subjectId: selectedElective.subjectId,
            facultyId: selectedElective.faculty._id
          });
          successCount++;
        } else if (!shouldBeAssigned && isCurrentlyAssigned) {
          const assignmentToDel = s.electiveSubjects.find(e => e.subjectId === selectedElective.subjectId);
          await removeElective(s._id, assignmentToDel._id);
          successCount++;
        }
      });
      await Promise.all(promises);
      toast.success(`Elective batch mapped successfully (${successCount} updates)`);
      setShowMapElective(false);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to update some mappings. Partial completion may have occurred.');
    } finally {
      setSubmitting(false);
    }
  };

  const STUDENT_COLS = [
    { key: 'rollNo', label: 'Roll No', width: '100px', render: (v) => <span className="font-mono text-xs font-black text-navy">{v}</span> },    { 
      key: 'name', 
      label: 'Candidate Name', 
      render: (v) => <span className="font-bold truncate block" title={v}>{v}</span> 
    },
    { key: 'email', label: 'Email', width: '170px', render: (v) => <span className="text-muted-foreground/60 truncate block" title={v}>{v}</span> },
    { 
      key: 'mentor', 
      label: 'Mentor Mapping', 
      width: '180px',
      render: (_, row) => {
        const mentorOptions = (row.mentorId && !allFacultyOptions.some(o => o.value === row.mentorId))
          ? [{ value: row.mentorId, label: row.mentorName || 'Assigned Mentor', subLabel: 'External/Dept' }, ...allFacultyOptions]
          : allFacultyOptions;

        return (
          <div className="flex flex-col">
            <SearchableSelect
              size="sm"
              variant="ghost"
              options={mentorOptions}
              value={row.mentorId}
              onChange={(val) => handleMentorChange(row._id, val)}
              placeholder={row.mentorName || 'Unassigned'}
              loading={loadingStudentId === row._id}
            />
            {!facultyList.some(f => f._id === row.mentorId) && row.mentorId && (
              <span className="text-[10px] text-muted-foreground ml-2 italic">
                {row.mentorName} (External)
              </span>
            )}
          </div>
        );
      } 
    },
    { key: 'status', label: 'Last Cycle', width: '100px', align: 'center', render: (v) => <Badge status={v || 'pending'} /> },
    { key: 'actions', label: '', width: '50px', sortable: false, align: 'right', render: (_, row) => (
       <div className="flex justify-end">
          <ActionMenu
            actions={[
              { label: 'Edit Identity', icon: Edit, onClick: () => handleEditStudentClick(row) },
              { label: 'Manage Electives', icon: BookOpen, onClick: () => handleManageElectivesClick(row) },
              { label: 'Unenroll Student', icon: Trash2, onClick: () => handleDeleteStudentClick(row), variant: 'danger' },
            ]}
          />
       </div>
    )
  }
];

  const SUBJECT_COLS = useMemo(() => [
    { key: 'subjectCode', label: 'Code', width: '90px', render: (v) => <span className="font-mono text-[10px] bg-offwhite px-1.5 py-0.5 rounded border border-muted/50">{v}</span> },
    { 
      key: 'subjectName', 
      label: 'Subject Name', 
      render: (v) => {
        const clean = typeof v === 'string' ? v.replace(/^[\s\-–—:]+/, '').trim() : v;
        return <span className="font-bold text-navy truncate block" title={clean}>{clean}</span>;
      }
    },
    { 
      key: 'faculty', 
      label: 'Handling Faculty', 
      width: '180px', 
      render: (v, row) => {
        const assignmentId = row._id || row.assignmentId || row.subjectId;
        const assignedId = v?._id ? String(v._id) : null;
        const assignedName = v?.name || null;
        const assignedValue = assignedId || (assignedName ? `named:${assignedName}` : undefined);

        const hasMatch = assignedId
          ? allFacultyOptions.some(o => String(o.value) === assignedId)
          : (assignedName ? allFacultyOptions.some(o => o.label === assignedName) : true);

        const rowOptions = (!hasMatch && (assignedId || assignedName))
          ? [
              {
                value: assignedValue,
                label: assignedName || 'Assigned Faculty',
                subLabel: v?.employeeId || 'Assigned'
              },
              ...allFacultyOptions
            ]
          : allFacultyOptions;

        return (
          <SearchableSelect
            size="sm"
            variant="ghost"
            options={rowOptions}
            value={assignedValue}
            onChange={(val) => handleAssignFaculty(assignmentId, val)}
            placeholder="Unassigned"
            loading={updatingAssignmentId === assignmentId}
          />
        );
      }
    },
    { key: 'isElective', label: 'Type', width: '100px', align: 'center', render: (v) => (
      <span className={`text-[9px] px-2 py-0.5 rounded-full font-black uppercase tracking-widest ${!v ? 'bg-navy/5 text-navy/70' : 'bg-amber-50 text-amber-700'}`}>{!v ? 'Core' : 'Elective'}</span>
    )},
    { key: 'actions', label: '', width: '50px', sortable: false, align: 'right', render: (_, row) => (
      <div className="flex justify-end">
        <ActionMenu
          actions={[
            { label: 'Edit Subject', icon: Edit, onClick: () => handleEditSubjectClick(row) },
            ...((row.isElective && !classData?.isMaster) ? [{ label: 'Assign Students', icon: Users, onClick: () => handleMapElectiveClick(row) }] : []),
            { label: 'Remove Subject', icon: Trash2, onClick: () => handleDeleteSubjectClick(row), variant: 'danger' },
          ]}
        />
      </div>
    )}
  ], [allFacultyOptions, classData?.isMaster, updatingAssignmentId, handleAssignFaculty, handleMapElectiveClick, handleEditSubjectClick, handleDeleteSubjectClick]);



  const handleBulkDeactivateStudents = async () => {
    setSubmitting(true);
    try {
      await bulkDeactivateStudents(selectedStudentIds);
      toast.success(`${selectedStudentIds.length} students archived`);
      setShowBulkDeleteStudents(false);
      setSelectedStudentIds([]);
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to bulk deactivate');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkAssignMentor = async () => {
    if (!bulkMentorId) return toast.error('Select a mentor');
    setSubmitting(true);
    try {
      await bulkAssignMentor(selectedStudentIds, bulkMentorId);
      toast.success(`Mentor assigned to ${selectedStudentIds.length} students`);
      setShowBulkAssignMentor(false);
      setSelectedStudentIds([]);
      setBulkMentorId('');
      fetchClass();
    } catch (err) {
      toast.error(err?.message || 'Failed to assign mentor');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkRemoveSubjects = async () => {
    const idsToRemove = selectedMappingIds.filter(Boolean);
    if (!idsToRemove.length) {
      setShowBulkRemoveSubjects(false);
      return;
    }
    setSubmitting(true);
    try {
      const res = await bulkRemoveClassSubjects(classId, idsToRemove);
      const count = res?.data?.removedCount ?? idsToRemove.length;
      toast.success(`${count} subject ${count === 1 ? 'mapping' : 'mappings'} removed`);
      setShowBulkRemoveSubjects(false);
      setSelectedMappingIds([]);
      await queryClient.invalidateQueries({ queryKey: ['class', classId] });
      queryClient.invalidateQueries({ queryKey: ['classes'] });
    } catch (err) {
      toast.error(err?.message || 'Failed to remove mappings');
    } finally {
      setSubmitting(false);
    }
  };



  if (loading && !classData.name) {
    return (
      <PageWrapper 
        title="Loading..." 
        subtitle="Syncing academic records"
        isRefreshing={true}
      >
        <div className="space-y-8">
          {/* Header Skeleton */}
          <div className="flex flex-col gap-6 pb-6 border-b border-muted animate-pulse">
            <div className="flex items-center justify-between w-full">
              <div className="space-y-2">
                <div className="h-4 w-40 bg-muted/10 rounded-full"></div>
                <div className="h-8 w-64 bg-muted/10 rounded-xl"></div>
              </div>
              <div className="h-10 w-32 bg-muted/10 rounded-full"></div>
            </div>
            
            {/* Stable Tabs Skeleton - Correctly positioned "below" the header */}
            <div className="flex gap-4 border-b border-muted">
              {[1, 2, 3].map(i => (
                <div key={i} className="h-10 w-24 bg-muted/5 rounded-t-lg"></div>
              ))}
            </div>
          </div>

          {/* Stats Skeleton */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 animate-pulse">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="h-24 bg-muted/5 rounded-2xl border border-muted"></div>
            ))}
          </div>

          {/* Table Skeleton */}
          <div className="bg-white rounded-2xl border border-muted shadow-sm overflow-hidden animate-pulse">
            <div className="h-12 bg-muted/5 border-b border-muted"></div>
            <div className="space-y-4 p-4">
              {[1, 2, 3, 4, 5].map(i => (
                <div key={i} className="h-10 bg-muted/5 rounded-lg"></div>
              ))}
            </div>
          </div>
        </div>
      </PageWrapper>
    );
  }

  if (error) {
    return (
      <PageWrapper title="Sync Error" subtitle="Academic record unavailable">
        <div className="text-center py-20 px-6 bg-white rounded-2xl border border-muted shadow-sm max-w-2xl mx-auto">
           <AlertCircle className="mx-auto text-status-due mb-4" size={48} />
           <p className="text-navy font-bold text-base">{error}</p>
           <p className="text-xs text-muted-foreground mt-1.5 max-w-md mx-auto">
             This section may have been deactivated or removed. You can restore inactivated records or set up a fresh section from the Classes view.
           </p>
           <div className="flex flex-wrap items-center justify-center gap-3 mt-6">
             <Button variant="secondary" size="sm" onClick={() => navigate(isHod ? '/hod/classes' : '/admin/departments')}>
               <ArrowLeft size={14} /> {isHod ? 'Back to Classes' : 'Back to Departments'}
             </Button>
             <Button variant="primary" size="sm" onClick={() => fetchClass()}>
               <RefreshCw size={14} /> Retry Sync
             </Button>
           </div>
        </div>
      </PageWrapper>
    );
  }

  return (
    <PageWrapper 
      title={classData?.isMaster ? `Semester ${classData?.semester} Master Syllabus` : formatSectionDisplayName(classData?.name, classData?.semester)} 
      subtitle={
        classData?.isMaster 
          ? `${classData?.departmentName ? `${classData.departmentName} · ` : ''}Semester ${classData?.semester || ''} · Master subject list for all sections`
          : `${classData?.departmentName ? `${classData.departmentName} · ` : ''}Semester ${classData?.semester || ''} · ${classData?.academicYear || ''}`
      }
      isRefreshing={refreshing}
      badge={classData?.isMaster ? 'Master Syllabus' : (classData?.isActive === false ? 'INACTIVE' : (classData?.activeBatch ? 'CLEARANCE IN PROGRESS' : 'ACTIVE'))}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div className="overflow-x-auto no-scrollbar pb-1 -mb-1">
          {classData?.isMaster ? (
            <div className="flex items-center gap-2">
              <span className="h-9 inline-flex items-center text-xs font-bold text-navy uppercase tracking-wider bg-slate-100 px-3.5 rounded-full border border-slate-200">
                Semester {classData?.semester} Subjects ({subjects.length})
              </span>
            </div>
          ) : (
            <div className="h-9 inline-flex items-center gap-1 bg-white border border-muted/40 shadow-sm rounded-full p-0.5 w-fit min-w-full sm:min-w-0">
              {tabs.map((t) => {
                const Icon = t.icon;
                return (
                  <button key={t.key} onClick={() => setTab(t.key)}
                    className={`h-full inline-flex items-center gap-2 px-4 sm:px-5 rounded-full text-[10px] font-black uppercase tracking-widest transition-all duration-300 whitespace-nowrap
                      ${tab === t.key ? 'bg-navy text-white shadow-md scale-100' : 'text-muted-foreground hover:bg-offwhite hover:text-navy hover:scale-[0.98]'}`}>
                    <Icon size={14} /> {t.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {!classData?.isMaster && tab === 'students' && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" onClick={() => {
              setAddStudentFormData({ name: '', rollNo: '', email: '' });
              setShowAddStudent(true);
            }}>
              <UserPlus size={14} /> Add Student
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowPromote(true)}
              className="bg-emerald-600/10 text-emerald-700 hover:bg-emerald-600/20 border border-emerald-600/30 flex items-center gap-1.5"
            >
              <GraduationCap size={14} /> Promote Section
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setShowImport('students')} className="text-navy border border-muted hover:bg-offwhite">
              <Upload size={14} /> Import students
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setShowImport('mentors')} className="text-navy border border-navy/20 bg-navy/5 hover:bg-navy/10 flex items-center gap-2">
              <Users size={14} /> Bulk Assign Mentors
            </Button>
          </div>
        )}

        {tab === 'subjects' && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="sm" onClick={() => setShowAddSubject(true)}>
              <Plus size={14} /> Add Subject
            </Button>
            <Button variant="secondary" size="sm" type="button" onClick={() => setShowClone(true)} className="text-navy border border-zinc-200 hover:bg-zinc-50">
              <Copy size={14} /> Import Subjects
            </Button>
            {!classData?.isMaster && (
              <Button variant="ghost" size="sm" onClick={() => setShowImport('electives')} className="text-navy border border-muted hover:bg-offwhite">
                <Upload size={14} /> Assign Electives
              </Button>
            )}
            {((classData?.subjectAssignments?.length > 0) || classData?.isMaster) && (
              <Button
                variant="secondary"
                size="sm"
                type="button"
                onClick={handleSyncCohortSubjects}
                disabled={syncingCohort || (classData?.subjectAssignments?.length || 0) === 0}
                className="text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 flex items-center gap-1.5 font-bold"
                title={`Copy these ${classData?.subjectAssignments?.length || 0} subjects to all sections in Semester ${classData?.semester}`}
              >
                <Share2 size={14} className="text-indigo-600" />
                <span>{syncingCohort ? 'Copying...' : classData?.isMaster ? 'Copy to All Sections' : 'Sync to Sections'}</span>
              </Button>
            )}
          </div>
        )}
      </div>

      {!classData?.isMaster && (
        <div className={tab === 'students' ? 'animate-in fade-in slide-in-from-bottom-2 duration-300 ease-out' : 'hidden'}>
            <Table 
              columns={STUDENT_COLS} 
              data={studentsList} 
              loading={loading && !studentsList.length}
              rowClassName={(row) => `
                transition-colors duration-200
                ${!row.mentorId ? 'border-l-4 border-amber-400 bg-amber-50/20' : ''}
                ${row._isUpdating ? 'bg-emerald-50/30' : ''}
              `}
              searchable 
              searchPlaceholder="Search by roll no or name..." 
              showCount={true} 
              selectable
              selection={selectedStudentIds}
              onSelectionChange={setSelectedStudentIds}
              bulkActions={[
                { 
                  label: 'Promote Selected', 
                  icon: GraduationCap, 
                  onClick: () => setShowPromote(true) 
                },
                { 
                  label: 'Assign Mentor', 
                  icon: Users, 
                  onClick: () => setShowBulkAssignMentor(true) 
                },
                { 
                  label: 'Unenroll Bulk', 
                  icon: Trash2, 
                  onClick: () => setShowBulkDeleteStudents(true),
                  variant: 'danger'
                }
              ]}
            />
        </div>
      )}

      <div className={tab === 'subjects' ? 'animate-in fade-in slide-in-from-bottom-2 duration-300 ease-out' : 'hidden'}>
          {classData?.isMaster && (
            <div className="mb-4 px-4 py-3 rounded-2xl bg-indigo-50/70 border border-indigo-100 flex items-center gap-3 text-xs text-indigo-900">
              <BookOpen size={16} className="text-indigo-600 shrink-0" />
              <span>These subjects will be copied to every Semester {classData.semester} section in {classData.departmentName || 'this department'}.</span>
            </div>
          )}

          <Table 
            columns={SUBJECT_COLS} 
            data={subjects} 
            loading={loading && !subjects.length}
            showCount={true} 
            selectable
            searchable
            searchPlaceholder="Search by subject code or name..."
            selection={selectedMappingIds}
            onSelectionChange={setSelectedMappingIds}
            bulkActions={[
              { 
                label: 'Remove Selected', 
                icon: Trash2, 
                onClick: () => setShowBulkRemoveSubjects(true),
                variant: 'danger'
              }
            ]}
          />
      </div>

      {!classData?.isMaster && (
        <div className={tab === 'batch' ? 'animate-in fade-in slide-in-from-bottom-2 duration-300 ease-out' : 'hidden'}>
          {activeBatch ? (
            <div className="bg-white rounded-2xl border border-navy/10 p-8 mb-10 shadow-md shadow-navy/5 relative overflow-hidden transition-all duration-300 hover:shadow-lg">
              <div className="absolute top-0 right-0 p-1 bg-navy text-white text-[8px] font-black uppercase tracking-widest px-3 py-1 rounded-bl-xl">LIVE SESSION</div>
              <div className="flex items-center justify-between mb-6">
                <div>
                  <h3 className="text-xl font-black text-navy mb-1">Active No-Due Session</h3>
                  <p className="text-xs text-muted-foreground">Cycle initiated on {new Date(activeBatch.createdAt).toLocaleDateString()}</p>
                </div>
                <Badge status="pending" />
              </div>
              <Button variant="primary" onClick={() => navigate(`${basePath}/batch/${activeBatch._id}`)}>
                Open Progress Matrix
              </Button>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-muted border-dashed p-12 mb-10 text-center transition-all duration-300 hover:border-navy/30 hover:bg-offwhite/50">
              <Layers size={48} className="text-muted-foreground/30 mx-auto mb-4" />
              <h4 className="text-lg font-black text-navy mb-2">Cycle Inactive</h4>
              <p className="text-sm text-muted-foreground mb-8 max-w-[300px] mx-auto">No live clearance session detected for this academic group.</p>
              <Button variant="primary" onClick={() => setShowInitiate(true)} className="h-12 px-8">
                <Play size={16} fill="currentColor" /> Initiate Clearance Cycle
              </Button>
            </div>
          )}

          {pastBatches.length > 0 && (
            <div>
              <h3 className="text-[10px] uppercase font-black tracking-[0.2em] text-navy/40 mb-4 px-1">Historical Analytics</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {pastBatches.map((b) => (
                  <div key={b._id} className="bg-white rounded-2xl border border-muted/60 p-5 flex items-center justify-between hover:border-navy/30 hover:shadow-md transition-all duration-300 group cursor-default">
                    <div>
                      <p className="text-xs font-black text-navy uppercase tracking-tight">Cycle S{b.semester} · {b.academicYear}</p>
                      <p className="text-[10px] text-muted-foreground font-bold font-mono mt-1 uppercase">
                        {b.clearedCount}/{b.totalStudents} Success · {b.duesCount} Flags
                      </p>
                    </div>
                    <div className="flex items-center gap-4">
                      <Badge status="cleared">Archived</Badge>
                      <button 
                        onClick={() => navigate(`${basePath}/batch/${b._id}`)}
                        className="p-2 rounded-full hover:bg-navy/5 text-navy/40 hover:text-navy transition-all border border-transparent hover:border-navy/10 group"
                        title="View Historical Matrix"
                      >
                        <ArrowRight size={16} className="group-hover:translate-x-0.5 transition-transform" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
      </div>
      )}

      {/* HoD Approvals tab removed */}

      {showInitiate && (
        <Modal isOpen={showInitiate} title="Initiate Clearance Cycle" onClose={() => setShowInitiate(false)}>
          <div className="space-y-6">
            <div className="p-5 rounded-xl bg-offwhite border border-muted shadow-inner">
              <p className="text-xs font-black text-navy uppercase tracking-widest mb-1">{classData?.name}</p>
              <p className="text-[10px] text-muted-foreground font-bold">Academic Session {classData?.academicYear}</p>
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Target Completion Deadline (Optional)</label>
              <input 
                type="date"
                className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 focus:ring-2 focus:ring-navy/5 font-bold"
                value={initiateForm.deadline}
                min={new Date().toISOString().split('T')[0]}
                onChange={(e) => setInitiateForm({ ...initiateForm, deadline: e.target.value })}
              />
              <p className="text-[9px] text-muted-foreground/60 uppercase tracking-widest mt-2 font-bold px-1">Institutional recommendation: 48 hours before examination window.</p>
            </div>

            <div>
              <h4 className="text-[9px] uppercase tracking-[0.2em] font-black text-muted-foreground mb-4">Integrity Preflight Checklist</h4>
              <div className="grid grid-cols-1 gap-2.5">
                {preflight.map((p, i) => (
                  <div 
                    key={i} 
                    onClick={() => {
                       if (p.isCritical && p.missingCount > 0) {
                         setTab('students');
                         setTimeout(() => {
                           const firstMissing = studentsList.find(s => !s.mentorId);
                           if (firstMissing) {
                             const el = document.getElementById(`row-${firstMissing._id}`);
                             el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                             setShowInitiate(false);
                           }
                         }, 100);
                       }
                    }}
                    className={`
                      flex items-center gap-4 p-4 rounded-2xl border transition-all duration-300 group
                      ${p.ok ? 'bg-emerald-50/50 border-emerald-100/80 hover:bg-emerald-50' : 'bg-red-50/50 border-red-100/80 hover:bg-red-50'}
                      ${p.isCritical && p.missingCount > 0 ? 'cursor-pointer hover:scale-[1.02] shadow-sm active:scale-95' : ''}
                    `}
                  >
                    <div className={p.ok ? 'text-emerald-500' : 'text-red-500'}>
                      {p.ok ? <CheckCircle size={18} /> : <AlertTriangle size={18} />}
                    </div>
                    <div className="flex-1">
                      <p className="text-xs font-black text-navy uppercase tracking-tight">{p.label}</p>
                      <p className="text-[10px] font-bold text-muted-foreground/60">{p.detail}</p>
                    </div>
                    {!p.ok && p.isCritical && (
                       <div className="bg-red-500 text-white text-[8px] font-black px-2 py-1 rounded-full uppercase animate-pulse">
                         Action Required
                       </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {!canInitiate && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-100 flex items-start gap-3">
                <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                <p className="text-[10px] font-bold text-amber-900 leading-relaxed uppercase italic">Incomplete records detected. Ensure all pre-flight stages are cleared before cycle instantiation.</p>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowInitiate(false)} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" disabled={!canInitiate} onClick={onInitiateSubmit} loading={submitting} className="gap-2 w-full sm:w-auto">
                <Play size={16} fill="currentColor" /> Start Batch Cycle
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {showImport && (
        <Modal 
          isOpen={!!showImport} 
          title={`Import ${showImport.charAt(0).toUpperCase() + showImport.slice(1)}`} 
          onClose={() => setShowImport(null)}
          size="2xl"
          bodyClassName="overflow-y-auto overflow-x-hidden lg:overflow-hidden flex flex-col p-3.5 sm:p-5"
        >
          <ImportStepper 
            type={showImport} 
            classId={classId}
            contextLabel={classData?.name} 
            onComplete={() => { setShowImport(null); fetchClass(); }} 
          />
        </Modal>
      )}

      {showAddStudent && (
        <Modal isOpen={showAddStudent} title="Add Student" onClose={() => setShowAddStudent(false)} preventClose={submitting}>
           <div className="space-y-6">
              <div className="p-5 rounded-2xl bg-offwhite/50 border border-muted/40 mb-5 shadow-sm text-xs text-muted-foreground">
                 This will create a new student record and automatically link them to <strong>{classData?.name}</strong>.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
                <div>
                  <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Roll Number</label>
                  <input 
                    className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 focus:ring-2 focus:ring-navy/5 font-mono font-bold"
                    placeholder="e.g. 21691A0501"
                    value={addStudentFormData.rollNo}
                    onChange={(e) => setAddStudentFormData({...addStudentFormData, rollNo: e.target.value.toUpperCase()})}
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Candidate Name</label>
                  <input 
                    className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 focus:ring-2 focus:ring-navy/5 font-bold"
                    placeholder="Full Name"
                    value={addStudentFormData.name}
                    onChange={(e) => setAddStudentFormData({...addStudentFormData, name: e.target.value})}
                  />
                </div>
              </div>
              <div>
                 <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Email Identity (Institutional)</label>
                 <input 
                    type="email"
                    className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 focus:ring-2 focus:ring-navy/5 font-bold"
                    placeholder="name@mits.ac.in"
                    value={addStudentFormData.email}
                    onChange={(e) => setAddStudentFormData({...addStudentFormData, email: e.target.value})}
                  />
              </div>

             <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowAddStudent(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" onClick={handleCreateStudentSubmit} loading={submitting} className="w-full sm:w-auto">
                Register & Enroll
              </Button>
            </div>
           </div>
        </Modal>
      )}

      {showClone && (
        <Modal isOpen={showClone} title="Import Subjects from Another Class" onClose={() => setShowClone(false)}>
           <div className="space-y-6">
             <div className="p-5 rounded-2xl bg-offwhite/50 border border-muted/40 mb-5 shadow-sm">
                <p className="text-xs font-bold text-navy/80 mb-1 flex items-center gap-2"><Copy size={14} className="text-navy/40"/> Copy Subjects</p>
                <p className="text-[10px] text-muted-foreground uppercase font-black tracking-widest leading-relaxed">Copy all subjects from another class into this one. Any existing subjects in this class will be replaced.</p>
             </div>
             <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Select Class</label>
                 <SearchableSelect 
                    options={otherClasses.map(c => ({
                      value: c._id,
                      label: c.name,
                      subLabel: `Semester ${c.semester} · ${c.academicYear}`
                    }))}
                    value={cloneSourceId}
                    onChange={(val) => setCloneSourceId(val)}
                    placeholder="Select Class"
                  />
             </div>
             
             <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowClone(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" onClick={handleCloneSubjects} loading={submitting} className="gap-2 w-full sm:w-auto">
                Import Subjects
              </Button>
            </div>
           </div>
        </Modal>
      )}

      {showEditStudent && (
        <Modal isOpen={showEditStudent} title="Edit Student" onClose={() => setShowEditStudent(false)} preventClose={submitting}>
           <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
                <div>
                  <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Roll Number</label>
                  <input 
                    className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 font-mono border-dashed opacity-70 cursor-not-allowed"
                    value={studentFormData.rollNo}
                    disabled
                  />
                  <p className="text-[9px] uppercase tracking-widest text-muted-foreground font-black mt-1.5 opacity-60">Immutable Identity</p>
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Candidate Name</label>
                  <input 
                    className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 focus:ring-2 focus:ring-navy/5 font-bold"
                    value={studentFormData.name}
                    onChange={(e) => setStudentFormData({...studentFormData, name: e.target.value})}
                  />
                </div>
              </div>
              <div>
                 <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Email Identity</label>
                 <input 
                    type="email"
                    className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 focus:ring-2 focus:ring-navy/5 font-bold"
                    value={studentFormData.email}
                    onChange={(e) => setStudentFormData({...studentFormData, email: e.target.value})}
                  />
              </div>

             <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowEditStudent(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" onClick={handleEditStudentSubmit} loading={submitting} className="w-full sm:w-auto">
                Save Identity
              </Button>
            </div>
           </div>
        </Modal>
      )}

      <ConfirmModal
        isOpen={showDeleteStudent}
        onClose={() => setShowDeleteStudent(false)}
        onConfirm={handleDeleteStudentConfirm}
        title="Unenroll Candidate"
        description={`Are you sure you want to completely unenroll ${selectedStudent?.name} (${selectedStudent?.rollNo}) from this academic group? This will purge active records.`}
        confirmText="Confirm Unenrollment"
        isDestructive={true}
        loading={submitting}
      />

      {showAssignMentor && (
        <Modal isOpen={showAssignMentor} title="Assign Personal Mentor" onClose={() => setShowAssignMentor(false)}>
           <div className="space-y-6">
              <div className="p-5 rounded-2xl bg-offwhite/50 border border-muted/40 mb-5 shadow-sm">
                 <p className="text-xs font-bold text-navy mb-1">{selectedStudent?.name}</p>
                 <p className="text-[10px] text-muted-foreground font-mono uppercase tracking-widest">{selectedStudent?.rollNo}</p>
              </div>
              <div>
                 <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Select Faculty Mentor</label>
                 <SearchableSelect 
                    options={facultyList.map(f => ({
                      value: f._id,
                      label: f.name,
                      subLabel: f.department
                    }))}
                    value={studentFormData.mentorId}
                    onChange={(val) => setStudentFormData({...studentFormData, mentorId: val})}
                    placeholder="No Mentor Assigned"
                  />
              </div>

             <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowAssignMentor(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" onClick={handleAssignMentorSubmit} loading={submitting} className="w-full sm:w-auto">
                Update Mentor
              </Button>
            </div>
           </div>
        </Modal>
      )}

      {showManageElectives && (
        <Modal isOpen={showManageElectives} title="Manual Elective Mapping" onClose={() => setShowManageElectives(false)}>
           <div className="space-y-6">
              <div className="p-5 rounded-xl bg-offwhite/50 border border-muted/40 mb-5 shadow-sm">
                 <p className="text-xs font-bold text-navy mb-1">{selectedStudent?.name}</p>
                 <p className="text-[10px] text-muted-foreground font-mono uppercase tracking-widest">Toggle component enrollment for this candidate</p>
              </div>
              
              <div className="space-y-2">
                 {subjects.filter(s => s.isElective).map(e => (
                   <label key={e.subjectId} className="flex flex-wrap items-center justify-between gap-2 p-4 rounded-xl border border-muted/30 hover:bg-offwhite/50 cursor-pointer transition-all duration-300 hover:shadow-sm">
                      <div className="flex items-center gap-3 min-w-0">
                         <input 
                           type="checkbox"
                           className="w-4 h-4 rounded-md border-muted text-navy focus:ring-navy shrink-0"
                           checked={studentElectiveSelections[e.subjectId] || false}
                           onChange={(evt) => setStudentElectiveSelections({ ...studentElectiveSelections, [e.subjectId]: evt.target.checked })}
                         />
                         <div className="min-w-0">
                            <p className="text-xs font-bold text-navy truncate">{e.subjectName}</p>
                            <p className="text-[9px] text-muted-foreground font-mono uppercase">{e.subjectCode}</p>
                         </div>
                      </div>
                      <Badge status={e.faculty ? 'cleared' : 'pending'} />
                   </label>
                 ))}
                 {subjects.filter(s => s.isElective).length === 0 && (
                    <div className="p-8 text-center bg-offwhite rounded-xl border border-muted/30 italic text-xs text-muted-foreground">
                       No elective components mapped to this class.
                    </div>
                 )}
              </div>

             <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowManageElectives(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" onClick={handleManageElectivesSubmit} loading={submitting} className="w-full sm:w-auto">
                Save Enrollments
              </Button>
            </div>
           </div>
        </Modal>
      )}

      {showAddSubject && (
        <Modal isOpen={showAddSubject} title="Add Subject to Class" onClose={() => setShowAddSubject(false)}>
          <div className="space-y-6">
             <div className="p-4 rounded-xl bg-offwhite/50 border border-muted/40 mb-4 text-xs text-muted-foreground">
                Select a subject to add to this class and optionally assign a faculty member.
             </div>
             
             <div>
                 <div className="flex justify-between items-center mb-2">
                    <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground">Select Subject</label>
                    <button type="button" onClick={() => setShowQuickAddSubject(true)} className="text-[10px] uppercase tracking-widest font-black text-navy hover:underline">
                       + Create New Subject
                    </button>
                 </div>
                 <SearchableSelect 
                    options={globalSubjects.map(s => ({
                      value: s._id,
                      label: s.name,
                      subLabel: `${s.code} · ${s.isElective ? 'Elective' : 'Core'}`
                    }))}
                    value={subjectFormData.subjectId}
                    onChange={(val) => {
                      const subj = globalSubjects.find(s => s._id === val);
                      setSubjectFormData({...subjectFormData, subjectId: val, subjectCode: subj ? subj.code : ''});
                    }}
                    placeholder="Search subjects..."
                  />
              </div>

             <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Handling Faculty (Optional)</label>
                <SearchableSelect 
                   options={facultyList.map(f => ({
                     value: f._id,
                     label: f.name,
                     subLabel: f.department
                   }))}
                   value={subjectFormData.facultyId}
                   onChange={(val) => setSubjectFormData({...subjectFormData, facultyId: val})}
                   placeholder="Assign Later"
                 />
             </div>

             <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Subject Code (Optional override)</label>
                <input 
                  className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 focus:ring-2 focus:ring-navy/5 font-mono"
                  placeholder="Leave empty for subject default"
                  value={subjectFormData.subjectCode}
                  onChange={(e) => setSubjectFormData({...subjectFormData, subjectCode: e.target.value})}
                />
             </div>
             
             <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowAddSubject(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" onClick={handleAddSubjectSubmit} loading={submitting} className="w-full sm:w-auto">
                Add Subject
              </Button>
            </div>
           </div>
        </Modal>
      )}

      {showQuickAddSubject && (
        <Modal isOpen={showQuickAddSubject} title="Create New Subject" onClose={() => setShowQuickAddSubject(false)} preventClose={submitting}>
           <div className="space-y-6">
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-[10px] text-amber-800 uppercase font-black tracking-widest leading-relaxed">
                 This will add a new subject to the department catalogue for {classData?.departmentName}.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
                <div>
                  <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Subject Code</label>
                  <input 
                    className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 font-mono font-bold focus:ring-2 focus:ring-navy/5"
                    placeholder="e.g. 20CSE101"
                    value={quickSubjectForm.code}
                    onChange={(e) => setQuickSubjectForm({...quickSubjectForm, code: e.target.value.toUpperCase()})}
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Subject Name</label>
                  <input 
                    className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 focus:ring-2 focus:ring-navy/5 font-bold"
                    placeholder="e.g. Data Structures"
                    value={quickSubjectForm.name}
                    onChange={(e) => setQuickSubjectForm({...quickSubjectForm, name: e.target.value})}
                  />
                </div>
              </div>
              
              <label className="flex items-center gap-3 p-4 rounded-xl border border-muted/30 cursor-pointer hover:bg-offwhite/30 transition-all">
                <input 
                  type="checkbox"
                  className="w-5 h-5 rounded-md border-muted text-navy focus:ring-navy"
                  checked={quickSubjectForm.isElective}
                  onChange={(e) => setQuickSubjectForm({...quickSubjectForm, isElective: e.target.checked})}
                />
                <div>
                   <p className="text-xs font-black text-navy uppercase tracking-tight">Elective Subject</p>
                   <p className="text-[10px] text-muted-foreground">Enable if students choose this subject individually</p>
                </div>
              </label>

             <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowQuickAddSubject(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" onClick={handleQuickSubjectSubmit} loading={submitting} className="w-full sm:w-auto">
                Create Subject
              </Button>
            </div>
           </div>
        </Modal>
      )}

      {showEditSubject && (
        <Modal isOpen={showEditSubject} title="Edit Subject" onClose={() => setShowEditSubject(false)}>
          <div className="space-y-6">
             <div className="p-5 rounded-xl bg-offwhite/50 border border-muted/40 mb-5 shadow-sm text-xs font-bold text-navy">
                {selectedSubject?.subjectName} ({selectedSubject?.subjectCode})
             </div>

             <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Handling Faculty</label>
                <SearchableSelect 
                   options={facultyList.map(f => ({
                     value: f._id,
                     label: f.name,
                     subLabel: f.department || f.employeeId
                   }))}
                   value={subjectFormData.facultyId}
                   onChange={(val) => setSubjectFormData({...subjectFormData, facultyId: val})}
                   placeholder="Unassigned"
                 />
             </div>

             <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Alias Subject Code</label>
                <input 
                  className="w-full h-11 px-4 rounded-xl border border-muted/60 bg-offwhite/50 text-sm shadow-sm hover:bg-white hover:border-navy/30 transition-all duration-300 focus:ring-2 focus:ring-navy/5 font-mono"
                  placeholder="Set context-specific code"
                  value={subjectFormData.subjectCode}
                  onChange={(e) => setSubjectFormData({...subjectFormData, subjectCode: e.target.value})}
                />
             </div>
             
             <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowEditSubject(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" onClick={handleEditSubjectSubmit} loading={submitting} className="w-full sm:w-auto">
                Save Changes
              </Button>
            </div>
           </div>
        </Modal>
      )}

      <ConfirmModal
        isOpen={showDeleteSubject}
        onClose={() => {
          if (!submitting) {
            setShowDeleteSubject(false);
            setSelectedSubject(null);
          }
        }}
        onConfirm={handleDeleteSubjectConfirm}
        title="Remove Subject"
        description={`Are you sure you want to remove ${selectedSubject?.subjectName} from this class? Any pending dues for this subject will also be cancelled.`}
        confirmText="Remove Subject"
        isDestructive={true}
        loading={submitting}
      />

      {showMapElective && (
        <Modal isOpen={showMapElective} title="Assign Elective Students" onClose={() => setShowMapElective(false)}>
           <div className="space-y-6">
             <div className="p-5 rounded-xl bg-offwhite/50 border border-muted/40 mb-5 shadow-sm">
                <p className="text-xs font-bold text-navy/80 mb-1 flex items-center gap-2"><Users size={14} className="text-navy/40"/> Batch Enroll</p>
                <p className="text-[10px] text-muted-foreground uppercase font-black tracking-widest leading-relaxed">
                  {selectedElective?.subjectName} ({selectedElective?.subjectCode}) handled by {selectedElective?.faculty?.name}
                </p>
             </div>
             
             <div>
                <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-4">Student Selection Roster</label>
                <div className="max-h-[300px] overflow-y-auto border border-muted/30 rounded-xl divide-y divide-muted/20">
                  {students.map(s => (
                    <label key={s._id} className="flex items-center gap-3 p-3 hover:bg-offwhite/50 cursor-pointer transition-colors">
                      <input 
                        type="checkbox" 
                        className="w-4 h-4 rounded-md border-muted text-navy focus:ring-navy"
                        checked={electiveSelections[s._id] || false}
                        onChange={(e) => setElectiveSelections({ ...electiveSelections, [s._id]: e.target.checked })}
                      />
                      <div>
                        <p className="text-xs font-bold text-navy">{s.name}</p>
                        <p className="text-[10px] text-muted-foreground font-mono">{s.rollNo}</p>
                      </div>
                    </label>
                  ))}
                  {students.length === 0 && (
                    <div className="p-4 text-center text-xs text-muted-foreground italic">No students available.</div>
                  )}
                </div>
                <div className="flex justify-between items-center mt-3">
                  <p className="text-[9px] uppercase tracking-widest font-black text-muted-foreground">
                    Selected: {Object.values(electiveSelections).filter(Boolean).length} / {students.length}
                  </p>
                  <div className="flex gap-2">
                    <button type="button" className="text-[10px] uppercase tracking-widest font-black text-navy hover:underline"
                       onClick={() => { const all = {}; students.forEach(s => all[s._id] = true); setElectiveSelections(all); }}>
                       Select All
                    </button>
                    <button type="button" className="text-[10px] uppercase tracking-widest font-black text-navy hover:underline"
                       onClick={() => setElectiveSelections({})}>
                       Clear
                    </button>
                  </div>
                </div>
             </div>
             
             <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
              <Button variant="ghost" onClick={() => setShowMapElective(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
              <Button variant="primary" onClick={handleMapElectiveSubmit} loading={submitting} className="w-full sm:w-auto">
                Save Batch Mappings
              </Button>
            </div>
           </div>
        </Modal>
      )}

      <ConfirmModal
        isOpen={showBulkDeleteStudents}
        onClose={() => setShowBulkDeleteStudents(false)}
        onConfirm={handleBulkDeactivateStudents}
        title="Archive Multiple Candidates"
        description={`Are you sure you want to unenroll and archive ${selectedStudentIds.length} students? This will exclude them from the current and future clearance sessions.`}
        confirmText="Archive Selected"
        isDestructive={true}
        loading={submitting}
      />

      <Modal isOpen={showBulkAssignMentor} onClose={() => setShowBulkAssignMentor(false)} title="Bulk Mentor Assignment">
        <div className="space-y-6">
          <p className="text-sm text-muted-foreground">Mapping mentor for {selectedStudentIds.length} selected candidates.</p>
          <div>
            <label className="block text-[10px] uppercase tracking-widest font-black text-muted-foreground mb-2">Select Faculty Mentor</label>
            <SearchableSelect 
               options={facultyList.filter(f => f.roleTags?.includes('mentor')).map(f => ({
                 value: f._id,
                 label: f.name,
                 subLabel: f.employeeId
               }))}
               value={bulkMentorId}
               onChange={(val) => setBulkMentorId(val)}
               placeholder="No Mentor Assigned"
             />
          </div>
          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 sm:gap-3 pt-6 border-t border-muted/30">
            <Button variant="ghost" onClick={() => setShowBulkAssignMentor(false)} disabled={submitting} className="w-full sm:w-auto">Cancel</Button>
            <Button variant="primary" onClick={handleBulkAssignMentor} loading={submitting} className="w-full sm:w-auto">Assign Mentor</Button>
          </div>
        </div>
      </Modal>



      <ConfirmModal
        isOpen={showBulkRemoveSubjects}
        onClose={() => {
          if (!submitting) setShowBulkRemoveSubjects(false);
        }}
        onConfirm={handleBulkRemoveSubjects}
        title="Bulk Remove Mappings"
        description={`Are you sure you want to remove ${selectedMappingIds.length} subject mappings from this academic group? Faculty handlers will lose access to these clearance records.`}
        confirmText="Remove Mappings"
        isDestructive={true}
        loading={submitting}
      />

      {showPromote && (
        <PromoteStudentsModal
          isOpen={showPromote}
          onClose={() => setShowPromote(false)}
          classId={classId}
          onSuccess={() => {
            fetchClass();
            setSelectedStudentIds([]);
          }}
          preselectedStudentIds={selectedStudentIds}
        />
      )}
    </PageWrapper>
  );
};

export default ClassDetail;
