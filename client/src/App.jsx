import React, { useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet, Link, useNavigate } from 'react-router-dom';
import { AuthProvider, AuthContext } from './context/AuthContext';
import { useAuth } from './hooks/useAuth';
import { UIProvider, UIContext } from './context/UIContext';
import { NavigationStackProvider } from './context/NavigationStackContext';
import { useUI } from './hooks/useUI';
import { PageSpinner } from './components/ui/Spinner';
import ErrorBoundary from './components/ui/ErrorBoundary';
import ProtectedRoute from './components/auth/ProtectedRoute';
import { ROLES } from './utils/constants';
import { getRoleRedirect } from './utils/roleRedirect';
import { Toaster } from 'react-hot-toast';

import Sidebar from './components/layout/Sidebar';
import Navbar from './components/layout/Navbar';
import Button from './components/ui/Button';
import { 
  LayoutDashboard, History, Menu, X, 
  ChevronLeft, ChevronRight, LogOut, Bell,
  MessageSquarePlus,
  Home
} from 'lucide-react';

import FeedbackModal from './components/Feedback/FeedbackModal';

import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './config/queryClient';
import ScrollToTop from './components/ui/ScrollToTop';
import FeedbackButton from './components/ui/FeedbackButton';

import Login from './pages/auth/Login';
const ChangePassword = React.lazy(() => import('./pages/auth/ChangePassword'));
import ForcedChangePasswordModal from './components/auth/ForcedChangePasswordModal';

const AdminDashboard = React.lazy(() => import('./pages/admin/Dashboard'));
const Departments = React.lazy(() => import('./pages/admin/Departments'));
const DepartmentClasses = React.lazy(() => import('./pages/admin/DepartmentClasses'));
const ClassDetail = React.lazy(() => import('./pages/admin/ClassDetail'));
const FacultyList = React.lazy(() => import('./pages/admin/FacultyList'));
const StudentList = React.lazy(() => import('./pages/admin/StudentList'));
const BatchView = React.lazy(() => import('./pages/admin/BatchView'));
const BatchStudentDetail = React.lazy(() => import('./pages/admin/BatchStudentDetail'));
const Subjects = React.lazy(() => import('./pages/admin/Subjects'));
const Batches = React.lazy(() => import('./pages/admin/Batches'));
const EmailMonitor = React.lazy(() => import('./pages/admin/EmailMonitor'));
const SystemHealth = React.lazy(() => import('./pages/admin/SystemHealth'));
const CoCurricular = React.lazy(() => import('./pages/admin/CoCurricular'));
const FeedbackReview = React.lazy(() => import('./pages/admin/FeedbackReview'));

const SetupWizard = React.lazy(() => import('./pages/admin/SetupWizard'));

const HodDashboard = React.lazy(() => import('./pages/hod/Dashboard'));
const Dues = React.lazy(() => import('./pages/hod/Dues'));
const Overrides = React.lazy(() => import('./pages/hod/Overrides'));

const FacultyDashboard = React.lazy(() => import('./pages/faculty/Dashboard'));
const MyClasses = React.lazy(() => import('./pages/faculty/MyClasses'));
const HodMyClasses = React.lazy(() => import('./pages/hod/MyClasses'));
const Pending = React.lazy(() => import('./pages/faculty/Pending'));
const FacultyHistory = React.lazy(() => import('./pages/faculty/History'));
const Mentoring = React.lazy(() => import('./pages/faculty/Mentoring'));

const StudentStatus = React.lazy(() => import('./pages/student/Status'));
const StudentHistory = React.lazy(() => import('./pages/student/History'));

const AppLayout = () => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { user } = useAuth();
  const isLocked = user?.mustChangePassword;

  return (
    <div className="flex h-screen overflow-hidden bg-offwhite max-w-full">
      <ForcedChangePasswordModal />
      <Sidebar mobileOpen={mobileOpen} onMobileClose={() => setMobileOpen(false)} />
      <div className="flex-1 min-w-0 relative h-full flex flex-col overflow-x-hidden">
        <div className="absolute inset-0 pointer-events-none grid-overlay opacity-[0.32] -z-10" />
        <Navbar onMenuToggle={() => setMobileOpen(true)} />
        <div id="main-content-viewport" className="flex-1 overflow-y-auto overflow-x-hidden">
          {!isLocked ? (
            <React.Suspense fallback={<PageSpinner message="Loading..." />}>
              <Outlet />
            </React.Suspense>
          ) : (
            <div className="h-full w-full flex items-center justify-center p-8 select-none pointer-events-none">
              <div className="text-center space-y-4 opacity-10">
                <h1 className="text-8xl font-brand text-navy tracking-tighter">NoDues</h1>
                <p className="text-[10px] uppercase tracking-[0.4em] font-black text-navy leading-none">
                  Security Clearance Required
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const StudentLayout = () => (
  <div className="min-h-screen min-h-[100dvh] bg-offwhite flex flex-col relative">
    {/* Ambient Background Depth */}
    <div className="absolute inset-0 pointer-events-none overflow-hidden -z-10">
      <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-indigo-500/5 blur-[120px] rounded-full" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-amber-500/5 blur-[120px] rounded-full" />
      <div className="absolute inset-0 grid-overlay opacity-[0.2]" />
    </div>

    <nav className="h-14 lg:h-16 bg-gradient-to-r from-indigo-950 via-indigo-900 to-slate-900 border-b border-white/10 flex items-center justify-between px-4 lg:px-8 shrink-0 sticky top-0 z-40 shadow-lg">
      <div className="flex flex-col">
        <h2 className="text-white font-brand text-xl leading-none">No<span className="text-gold">Dues</span></h2>
        {/* <p className="text-[7px] uppercase tracking-[0.3em] font-black text-indigo-200/40 mt-1">Student Portal</p> */}
      </div>
      <StudentNavRight />
    </nav>
    <main className="flex-1 flex flex-col relative z-10">
      <div className="max-w-7xl mx-auto w-full flex-1 flex flex-col">
        <div className="flex-1 flex flex-col">
          <React.Suspense fallback={<PageSpinner message="Loading..." />}>
            <Outlet />
          </React.Suspense>
        </div>
        
        <footer className="py-5 sm:py-6 px-4 border-t border-navy/5 mt-auto shrink-0">
          <div className="flex flex-col items-center gap-1 opacity-70 hover:opacity-100 transition-opacity duration-500">
            <p className="text-[8px] uppercase tracking-[0.3em] font-black text-navy/40">Built by</p>
            <p className="text-[10px] font-brand text-navy flex items-center justify-center gap-1.5">
              ARC Club <span className="h-0.5 w-0.5 rounded-full bg-gold" /> Community
            </p>
          </div>
        </footer>
      </div>
    </main>
  </div>
);

const StudentNavRight = () => {
  const { user, logout } = useAuth();
  const { openFeedback } = useUI();

  return (
    <div className="flex items-center gap-2">
      <div className="flex items-center gap-2">
        <Link 
          to="/student" 
          className="p-2 rounded-xl text-white/60 hover:text-white hover:bg-white/10 transition-all group relative"
          title="Dashboard"
        >
          <LayoutDashboard size={18} />
          <span className="absolute -bottom-8 left-1/2 -translate-x-1/2 px-2 py-1 bg-navy text-[8px] font-black uppercase tracking-widest text-white rounded opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none border border-white/10">Home</span>
        </Link>
        <Link 
          to="/student/history" 
          className="p-2 rounded-xl text-white/60 hover:text-white hover:bg-white/10 transition-all group relative"
          title="Clearance History"
        >
          <History size={18} />
          <span className="absolute -bottom-8 left-1/2 -translate-x-1/2 px-2 py-1 bg-navy text-[8px] font-black uppercase tracking-widest text-white rounded opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none border border-white/10">History</span>
        </Link>
        
        <button
          type="button"
          onClick={() => openFeedback({ source: 'student_nav' })}
          className="hidden p-2 rounded-xl text-white/60 hover:text-white hover:bg-white/10 transition-all group relative"
          title="Give Feedback"
          aria-label="Give Feedback"
        >
          <MessageSquarePlus size={18} />
          <span className="absolute -bottom-8 left-1/2 -translate-x-1/2 px-2 py-1 bg-navy text-[8px] font-black uppercase tracking-widest text-white rounded opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none border border-white/10">Feedback</span>
        </button>
      </div>

      <div className="h-6 w-px bg-white/10 mx-1" />

      <div className="text-right hidden sm:block">
        <p className="text-sm font-black text-white leading-none tracking-tight">{user?.rollNo}</p>
        <p className="text-[9px] text-indigo-100/70 uppercase tracking-[0.24em] mt-1">{user?.name}</p>
      </div>
      <button onClick={logout} className="px-4 py-2 rounded-xl bg-white/10 border border-white/20 text-white text-[10px] font-black uppercase tracking-[0.18em] hover:bg-status-rejected hover:border-status-rejected transition-all active:scale-95 shadow-lg shadow-black/20">
        Logout
      </button>
    </div>
  );
};

const RoleRedirect = () => {
  const { user, loading } = useAuth();
  if (loading) return null; 
  if (!user) return <Navigate to="/login" replace />;
  return <Navigate to={getRoleRedirect(user.role)} replace />;
};

const AppContent = () => {
  const { isGlobalLoading, loadingMessage, isFeedbackOpen, closeFeedback, feedbackContext } = useUI();
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();

  if (authLoading) {
    return <PageSpinner message="Restoring Secure Session..." />;
  }

  const handleUnauthorized = () => {
    navigate(user ? getRoleRedirect(user.role) : '/login', { replace: true });
  };

  return (
    <>
      {isGlobalLoading && <PageSpinner message={loadingMessage} />}
      <ScrollToTop />
      {user && <FeedbackButton />}
      <FeedbackModal
        isOpen={isFeedbackOpen && Boolean(user) && !user.mustChangePassword}
        onClose={closeFeedback}
        context={feedbackContext}
      />
      <Toaster 
        position="top-right"
        containerStyle={{ top: 40, right: 40 }}
        toastOptions={{
          duration: 4000,
          style: {
            background: '#FFFFFF',
            color: '#312e81',
            borderRadius: '16px',
            border: '1px solid #e4e4e7',
            fontWeight: '700',
            fontSize: '12px',
            letterSpacing: '0.05em',
            textTransform: 'uppercase',
            padding: '14px 20px',
            boxShadow: '0 14px 30px rgba(15, 23, 42, 0.14)',
            fontFamily: 'Geist, Outfit, sans-serif',
          },
          success: {
            iconTheme: {
              primary: '#10B981',
              secondary: '#FFFFFF',
            },
          },
          error: {
            iconTheme: {
              primary: '#EF4444',
              secondary: '#FFFFFF',
            },
          },
        }}
      />
      <Routes>
          {/* Existing Routes ... */}
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<RoleRedirect />} />

          {/* Staff Layout (sidebar) */}
          <Route element={<ProtectedRoute allowedRoles={[ROLES.ADMIN, ROLES.HOD, ROLES.AO, ROLES.FACULTY]}><AppLayout /></ProtectedRoute>}>
            <Route path="/admin" element={<AdminDashboard />} />
            <Route path="/admin/departments" element={<Departments />} />
            <Route path="/admin/departments/:deptId/classes" element={<DepartmentClasses />} />
            <Route path="/admin/classes" element={<ProtectedRoute allowedRoles={[ROLES.ADMIN]}><DepartmentClasses /></ProtectedRoute>} />
            <Route path="/admin/class/:classId" element={<ClassDetail />} />
            <Route path="/admin/faculty" element={<FacultyList />} />
            <Route path="/admin/students" element={<StudentList />} />
            <Route path="/admin/subjects" element={<Subjects />} />
            <Route path="/admin/batches" element={<Batches />} />
            <Route
              path="/admin/setup"
              element={
                <ProtectedRoute allowedRoles={[ROLES.ADMIN, ROLES.HOD]}>
                  <React.Suspense fallback={<PageSpinner message="Loading Setup Wizard..." />}>
                    <SetupWizard />
                  </React.Suspense>
                </ProtectedRoute>
              }
            />
            <Route path="/admin/batch/:batchId" element={<BatchView />} />
            <Route path="/admin/batch/:batchId/students/:studentId" element={<BatchStudentDetail />} />
            <Route path="/admin/co-curricular" element={<CoCurricular />} />
            <Route path="/admin/email-monitor" element={<EmailMonitor />} />
            <Route path="/admin/system" element={<ProtectedRoute allowedRoles={[ROLES.ADMIN]}><SystemHealth /></ProtectedRoute>} />
            <Route element={<ProtectedRoute allowedRoles={[ROLES.ADMIN]}><FeedbackReview /></ProtectedRoute>} path="/admin/feedback" />
            <Route path="/change-password" element={<ChangePassword />} />

            <Route path="/hod" element={<HodDashboard />} />
            <Route path="/hod/classes" element={<DepartmentClasses />} />
            <Route path="/hod/my-classes" element={<HodMyClasses />} />
            <Route path="/hod/class/:classId" element={<ClassDetail />} />
            <Route
              path="/hod/setup"
              element={
                <ProtectedRoute allowedRoles={[ROLES.ADMIN, ROLES.HOD]}>
                  <React.Suspense fallback={<PageSpinner message="Loading Setup Wizard..." />}>
                    <SetupWizard />
                  </React.Suspense>
                </ProtectedRoute>
              }
            />
            <Route path="/hod/students" element={<StudentList />} />
            <Route path="/hod/faculty" element={<FacultyList />} />
            <Route path="/hod/subjects" element={<Subjects />} />
            <Route path="/hod/co-curricular" element={<CoCurricular />} />
            <Route path="/hod/batches" element={<Batches />} />
            <Route path="/hod/dues" element={<Dues />} />
            <Route path="/hod/overrides" element={<Overrides />} />
            <Route path="/hod/batch/:batchId" element={<BatchView />} />
            <Route path="/hod/batch/:batchId/students/:studentId" element={<BatchStudentDetail />} />

            <Route path="/faculty" element={<Navigate to="/faculty/pending" replace />} />
            <Route path="/faculty/dashboard" element={<FacultyDashboard />} />
            <Route path="/faculty/classes" element={<MyClasses />} />
            <Route path="/faculty/pending" element={<Pending />} />
            <Route path="/faculty/mentoring" element={<Mentoring />} />
            <Route path="/faculty/history" element={<FacultyHistory />} />
          </Route>

          <Route element={<ProtectedRoute allowedRoles={[ROLES.STUDENT]}><StudentLayout /></ProtectedRoute>}>
            <Route path="/student" element={<StudentStatus />} />
            <Route path="/student/history" element={<StudentHistory />} />
            <Route path="/student/history/:requestId" element={<StudentStatus />} />
          </Route>

          <Route path="/unauthorized" element={
            <div className="min-h-screen gap-3 flex flex-col items-center justify-center bg-offwhite">
              <div className="text-center">
                <h1 className="text-4xl font-brand text-navy mb-2">403</h1>
                <p className="text-muted-foreground">You do not have permission to access this page.</p>
              </div>
              <Button variant="primary" onClick={handleUnauthorized}>
                <Home size={16} /> Go to Home
              </Button>
            </div>
          } />
          <Route path="*" element={
            <div className="min-h-screen flex items-center justify-center bg-offwhite">
              <div className="text-center">
                <h1 className="text-4xl font-brand text-navy mb-2">404</h1>
                <p className="text-muted-foreground">Page not found.</p>
              </div>
            </div>
          } />
      </Routes>
    </>
  );
};

const App = () => {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <UIProvider>
              <NavigationStackProvider>
                <AppContent />
              </NavigationStackProvider>
            </UIProvider>
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
};

export default App;
