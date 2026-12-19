import {
  BarChart3,
  BookOpen,
  CheckSquare,
  ClipboardList,
  KeyRound,
  LogOut,
  Sparkles,
  Users,
} from 'lucide-react';
import React, { useState } from 'react';
import { PWAInstallButton } from '../../components/PWAInstallButton';
import { ThemeToggle } from '../../components/ThemeToggle';
import { useAuth } from '../../context/AuthContext';
import { apiFetch } from '../../utils/api';
import { ClassesStudentsTab } from './ClassesStudentsTab';
import { ExamsTab } from './ExamsTab';
import { GradingTab } from './GradingTab';
import { QuestionBankTab } from './QuestionBankTab';
import { ReportsSettingsTab } from './ReportsSettingsTab';
import { SmartExamBuilderTab } from './SmartExamBuilderTab';

type TeacherTab = 'classes' | 'questions' | 'smart_builder' | 'exams' | 'grading' | 'reports';

export const TeacherDashboard: React.FC = () => {
  const { user, settings, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<TeacherTab>('classes');
  const [preselectedQIds, setPreselectedQIds] = useState<number[]>([]);
  const [gradingExamId, setGradingExamId] = useState<number | null>(null);

  const [pwdOpen, setPwdOpen] = useState(false);
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdMsg, setPwdMsg] = useState('');

  const navItems: Array<{ id: TeacherTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'classes', label: 'کلاس‌ها و دانش‌آموزان', icon: Users },
    { id: 'questions', label: 'بانک سؤالات', icon: BookOpen },
    { id: 'smart_builder', label: 'آزمون‌ساز هوشمند', icon: Sparkles },
    { id: 'exams', label: 'آزمون‌ها و نظارت', icon: ClipboardList },
    { id: 'grading', label: 'تصحیح و نتایج', icon: CheckSquare },
    { id: 'reports', label: 'گزارش‌ها و تنظیمات', icon: BarChart3 },
  ];

  const handleChangePwd = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdMsg('');
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: curPwd, newPassword: newPwd }),
      });
      setPwdOpen(false);
      setCurPwd('');
      setNewPwd('');
    } catch (err) {
      setPwdMsg(err instanceof Error ? err.message : 'خطا در تغییر رمز');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar */}
      <header className="no-print sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={settings.logoDataUrl || '/icon.svg'}
              alt={settings.siteName}
              className="h-9 w-9 rounded-xl object-cover border border-slate-200 shrink-0"
            />
            <span className="text-base font-bold text-slate-900 truncate">{settings.siteName}</span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden sm:inline text-xs text-slate-600">{user?.fullName}</span>
            <ThemeToggle />
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setPwdOpen(true)}
              title="تغییر رمز عبور"
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100"
            >
              <KeyRound className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={logout}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
            >
              <LogOut className="h-4 w-4" />
              خروج
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col lg:flex-row gap-6 px-4 py-6 sm:px-6">
        {/* Sidebar / Mobile Nav */}
        <aside className="no-print lg:w-64 shrink-0">
          <nav className="flex lg:flex-col gap-1.5 overflow-x-auto pb-2 lg:pb-0">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex min-h-[44px] items-center gap-2.5 rounded-xl px-3.5 text-xs font-semibold whitespace-nowrap shrink-0 transition ${
                    active
                      ? 'bg-blue-700 text-white shadow-sm'
                      : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Workspace */}
        <main className="flex-1 min-w-0">
          {activeTab === 'classes' && <ClassesStudentsTab />}
          {activeTab === 'questions' && (
            <QuestionBankTab
              onCreateExamFromQuestions={(ids) => {
                setPreselectedQIds(ids);
                setActiveTab('exams');
              }}
            />
          )}
          {activeTab === 'smart_builder' && (
            <SmartExamBuilderTab onExamCreatedOnline={() => setActiveTab('exams')} />
          )}
          {activeTab === 'exams' && (
            <ExamsTab
              preselectedQuestionIds={preselectedQIds}
              onClearPreselected={() => setPreselectedQIds([])}
              onOpenGrading={(examId) => {
                setGradingExamId(examId);
                setActiveTab('grading');
              }}
            />
          )}
          {activeTab === 'grading' && <GradingTab initialExamId={gradingExamId} />}
          {activeTab === 'reports' && <ReportsSettingsTab />}
        </main>
      </div>

      {pwdOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleChangePwd}
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">تغییر رمز عبور معلم</h3>
            {pwdMsg && <p className="text-xs text-rose-700">{pwdMsg}</p>}
            <div>
              <label className="mb-1 block text-xs font-semibold">رمز عبور فعلی</label>
              <input
                type="password"
                required
                dir="ltr"
                value={curPwd}
                onChange={(e) => setCurPwd(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm text-left"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold">رمز عبور جدید (حداقل ۶ کاراکتر)</label>
              <input
                type="password"
                required
                dir="ltr"
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm text-left"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPwdOpen(false)}
                className="h-10 rounded-xl border border-slate-300 px-4 text-xs"
              >
                انصراف
              </button>
              <button type="submit" className="h-10 rounded-xl bg-blue-700 px-5 text-xs font-semibold text-white">
                تغییر رمز
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
