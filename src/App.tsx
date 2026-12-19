import { OfflineIndicator } from './components/PWAInstallButton';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { LoginPage } from './pages/LoginPage';
import { StudentDashboard } from './pages/StudentDashboard';
import { TeacherDashboard } from './pages/teacher/TeacherDashboard';

function RootRouter() {
  const { loading, user } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600 dark:bg-slate-950 dark:text-slate-300">
        در حال بارگذاری سامانه...
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  if (user.role === 'teacher') {
    return <TeacherDashboard />;
  }

  return <StudentDashboard />;
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <RootRouter />
        <OfflineIndicator />
      </AuthProvider>
    </ThemeProvider>
  );
}
