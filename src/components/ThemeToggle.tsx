import { Monitor, Moon, Sun } from 'lucide-react';
import { ThemePreference, useTheme } from '../context/ThemeContext';

const OPTIONS: Array<{ id: ThemePreference; label: string; shortLabel: string; icon: typeof Sun }> = [
  { id: 'light', label: 'روشن', shortLabel: 'روشن', icon: Sun },
  { id: 'dark', label: 'تاریک', shortLabel: 'تاریک', icon: Moon },
  { id: 'system', label: 'خودکار (سیستم)', shortLabel: 'خودکار', icon: Monitor },
];

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { theme, setTheme } = useTheme();

  return (
    <div
      role="radiogroup"
      aria-label="انتخاب تم ظاهری سامانه"
      className="no-print inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800/90"
    >
      {OPTIONS.map((opt) => {
        const Icon = opt.icon;
        const active = theme === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={active}
            title={opt.label}
            onClick={() => setTheme(opt.id)}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
              active
                ? 'bg-white text-blue-700 shadow-xs dark:bg-slate-900 dark:text-sky-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" />
            {!compact && <span className="hidden sm:inline">{opt.shortLabel}</span>}
          </button>
        );
      })}
    </div>
  );
}
