import React from 'react';
import { Link } from 'react-router';
import { EmptyState, buttonClass } from './ui';

interface Props {
  children: React.ReactNode;
  /** Changing this (the path) clears a caught error */
  resetKey?: string;
}

export default class ErrorBoundary extends React.Component<
  Props,
  { error: Error | null }
> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      // eslint-disable-next-line react/no-did-update-set-state -- only runs once per error
      this.setState({ error: null });
    }
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="mx-auto max-w-xl px-4 py-12">
        <EmptyState title="Something went wrong">
          <p>{this.state.error.message}</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className={buttonClass('primary')}
            >
              Reload the page
            </button>
            <Link
              to="/paldex"
              onClick={() => this.setState({ error: null })}
              className={buttonClass('secondary')}
            >
              Back to the Paldex
            </Link>
          </div>
        </EmptyState>
      </div>
    );
  }
}
