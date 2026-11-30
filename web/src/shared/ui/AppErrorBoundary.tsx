import React from 'react';
import { getRendererLogReporter } from '../lib/renderer-log-reporter';
import '../styles/error-boundary.css';

type AppErrorBoundaryProps = {
  surface?: string;
  children: React.ReactNode;
};

type AppErrorBoundaryState = {
  hasError: boolean;
  message: string;
};

export class AppErrorBoundary extends React.Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  override state: AppErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    const message = error instanceof Error && error.message
      ? error.message
      : '界面渲染发生未预期错误';
    return { hasError: true, message };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    getRendererLogReporter().reportError({
      level: 'error',
      event: 'renderer.react_error_boundary',
      msg: error?.message || 'React ErrorBoundary caught rendering failure',
      error,
      meta: {
        surface: this.props.surface || 'main',
        ...(info?.componentStack ? { componentStack: info.componentStack } : {}),
      },
    });
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, message: '' });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  override render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="app-error-boundary" role="alert">
        <div className="app-error-boundary__card">
          <h1 className="app-error-boundary__title">界面遇到异常</h1>
          <p className="app-error-boundary__detail">
            错误详情已记录到本地日志。你可以先尝试恢复渲染，或重新加载界面。
          </p>
          {this.state.message && (
            <p className="app-error-boundary__detail">{this.state.message}</p>
          )}
          <div className="app-error-boundary__actions">
            <button
              type="button"
              className="app-error-boundary__btn app-error-boundary__btn--primary"
              onClick={this.handleReload}
            >
              重新加载界面
            </button>
            <button
              type="button"
              className="app-error-boundary__btn"
              onClick={this.handleRetry}
            >
              重试渲染
            </button>
          </div>
        </div>
      </div>
    );
  }
}
