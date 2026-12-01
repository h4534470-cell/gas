import { AlertTriangle, RefreshCw, Settings } from 'lucide-react';
import type { ActiveTab } from '../types';

interface CloudflareNoticeProps {
  message: string;
  targetUrl?: string;
  onNavigate: (tab: ActiveTab) => void;
  onRetry?: () => void;
}

export function CloudflareNotice({
  message,
  targetUrl,
  onNavigate,
  onRetry,
}: CloudflareNoticeProps) {
  return (
    <div className="rounded-xl border border-amber-500/30 bg-[#171412] p-6 space-y-4">
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1.5">
          <h3 className="text-base font-semibold text-zinc-100">
            対象サイトの Cloudflare 保護により直接取得が制限されました
          </h3>
          <p className="text-sm text-zinc-300 leading-relaxed">{message}</p>
          {targetUrl && (
            <p className="text-xs font-mono text-zinc-500 break-all">対象: {targetUrl}</p>
          )}
        </div>
      </div>

      <div className="border-t border-zinc-800/80 pt-4 space-y-3">
        <p className="text-xs text-zinc-400 leading-relaxed">
          「接続設定」から <span className="text-zinc-200 font-medium">FlareSolverr</span> のURL、または対象サイトをブラウザで開いて取得した{' '}
          <span className="text-zinc-200 font-medium font-mono">Cookie (cf_clearance=...)</span> と同じ{' '}
          <span className="text-zinc-200 font-medium font-mono">User-Agent</span> を指定して再取得できます。
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Settings className="w-4 h-4" />
            接続設定を開く
          </button>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              再試行
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

