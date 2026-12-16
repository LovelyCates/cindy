import { useCallback, useEffect, useState } from 'react';
import { isRendererIntranetEdition } from '@/lib/intranetEdition';
import { Button } from '@/components/ui/button';

export function LocalCliChoice({ id }: { id: string }) {
  const api = window.electronAPI?.maker?.localCliChoice;
  const [state, setState] = useState<Awaited<ReturnType<NonNullable<typeof api>>>>(null);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async (choice?: string) => {
    if (!api || !isRendererIntranetEdition()) return;
    setBusy(true);
    setError('');
    try {
      const data = await api(id, choice);
      setState(data);
      if (data && choice !== undefined) setChanged(true);
    } catch {
      setError('无法读取或选择该程序，请检查本机 CLI 路径和文件权限。');
    } finally {
      setBusy(false);
    }
  }, [id, api]);
  useEffect(() => { void load(); }, [load]);
  if (!state && !error) return null;
  return (
    <section className="rounded-xl border border-[var(--border-primary)] p-4 text-13">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <strong className="mr-auto">{id === 'dsh-acp' ? 'DeepSeek Harness' : 'OpenCode'} · 本机 CLI 版本</strong>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void load()}>刷新列表</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void load('browse')}>选择其他程序…</Button>
      </div>
      {state && (
        <fieldset disabled={busy} className="min-w-0 space-y-1">
          {[{ file: '', source: '自动检测', version: '' }, ...state.choices].map(item => (
            <label key={item.file} className="flex cursor-pointer items-start gap-2 rounded-md py-1.5">
              <input type="radio" name={id + '-binary'} checked={state.selected === item.file}
                onChange={() => void load(item.file)} className="mt-1" />
              <span>{item.source}{item.version && ' · v' + item.version}
                <span className="block break-all text-12 text-[var(--text-secondary)]">
                  {item.file || state.automatic || '未检测到 CLI，可手动选择'}
                </span>
              </span>
            </label>
          ))}
          {state.selected && !state.binary && <p role="alert" className="break-all">已选程序不可用，请重新选择。原路径为 {state.selected}</p>}
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      {changed && <p role="status">请完全退出并重新启动 Cindy，使检测结果和已加载的引擎同步。</p>}
      <p className="mt-2 text-12 text-[var(--text-secondary)]">仅选择可信程序。默认读取本机 CLI 配置，同一用户的多个版本可能共用配置。选择公网模型时，对话和任务上下文会发给对应供应商。</p>
    </section>
  );
}
