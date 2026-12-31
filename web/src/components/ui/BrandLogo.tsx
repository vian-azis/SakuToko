import { cn } from '../../lib/cn';

export function BrandLogo({
  size = 36,
  showText = false,
  subtitle,
  className,
}: {
  size?: number;
  showText?: boolean;
  subtitle?: string;
  className?: string;
}) {
  return (
    <div className={cn('inline-flex items-center gap-2.5 select-none', className)}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="shrink-0 rounded-xl shadow-xs"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="tl-brand-grad" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
            <stop stopColor="#14b8a6" />
            <stop offset="1" stopColor="#0f766e" />
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="16" fill="url(#tl-brand-grad)" />
        <path
          d="M16 25h32l-2.6 22a4 4 0 0 1-4 3.5H22.6a4 4 0 0 1-4-3.5L16 25Z"
          fill="#f0fdfa"
          fillOpacity="0.96"
        />
        <path
          d="M14 25a4 4 0 0 1 3.7-4h28.6a4 4 0 0 1 3.7 4v1.5a4.5 4.5 0 0 1-9 0 4.5 4.5 0 0 1-9 0 4.5 4.5 0 0 1-9 0 4.5 4.5 0 0 1-9 0V25Z"
          fill="#ffffff"
        />
        <path d="M24 37.5h16M24 43h10" stroke="#0f766e" strokeWidth="3.2" strokeLinecap="round" />
        <circle cx="44" cy="43" r="3" fill="#14b8a6" />
      </svg>
      {showText && (
        <div className="min-w-0 leading-tight">
          <div className="text-base font-extrabold tracking-tight text-[var(--ink)] truncate">
            Toko<span className="text-[var(--brand)]">Loka</span>
          </div>
          {subtitle && (
            <div className="text-[11px] font-medium text-[var(--ink-subtle)] truncate">{subtitle}</div>
          )}
        </div>
      )}
    </div>
  );
}
