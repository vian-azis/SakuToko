import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Button } from './Button';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(err: Error): State {
    return {
      hasError: true,
      message: err?.message || 'Terjadi kesalahan saat menampilkan halaman.',
    };
  }

  componentDidCatch(err: Error) {
    console.error('[SakuToko ErrorBoundary]', err);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-8 text-center my-6">
        <AlertTriangle className="h-9 w-9 text-[var(--danger)] mb-3" aria-hidden="true" />
        <h2 className="text-lg font-bold text-[var(--ink)]">Halaman mengalami kendala</h2>
        <p className="mt-1 max-w-md text-sm text-[var(--ink-muted)]">{this.state.message}</p>
        <div className="mt-4">
          <Button
            variant="secondary"
            leftIcon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}
            onClick={() => this.setState({ hasError: false, message: '' })}
          >
            Muat Ulang Tampilan
          </Button>
        </div>
      </div>
    );
  }
}
