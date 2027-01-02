import React, { useId } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/cn';
import { Button } from './Button';

export interface TableContainerProps extends React.HTMLAttributes<HTMLDivElement> {
  caption?: string;
  ariaLabel?: string;
  maxHeightClass?: string;
}

export function TableContainer({
  caption,
  ariaLabel,
  maxHeightClass,
  className,
  children,
  ...props
}: TableContainerProps) {
  const captionId = useId();
  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby={caption ? captionId : undefined}
      aria-label={!caption ? ariaLabel || 'Tabel data' : undefined}
      className={cn('table-wrapper', maxHeightClass, className)}
      {...props}
    >
      <table>
        {caption && (
          <caption id={captionId} className="visually-hidden">
            {caption}
          </caption>
        )}
        {children}
      </table>
    </div>
  );
}

export interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  className?: string;
}

export function Pagination({ page, pageSize, total, onPageChange, className }: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end = Math.min(total, page * pageSize);

  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 pt-3 text-xs text-[var(--ink-muted)]',
        className,
      )}
    >
      <span className="tabular-nums">
        Menampilkan <strong className="text-[var(--ink)]">{start}</strong> -{' '}
        <strong className="text-[var(--ink)]">{end}</strong> dari{' '}
        <strong className="text-[var(--ink)]">{total}</strong> data
      </span>
      <div className="flex items-center gap-1.5">
        <Button
          variant="outline"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
          leftIcon={<ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Sebelumnya
        </Button>
        <span className="px-2.5 font-semibold text-[var(--ink)] tabular-nums">
          {page} / {totalPages}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          rightIcon={<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Berikutnya
        </Button>
      </div>
    </div>
  );
}
