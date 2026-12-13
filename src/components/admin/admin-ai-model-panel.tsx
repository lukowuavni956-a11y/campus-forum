// src/components/admin/admin-ai-model-panel.tsx
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useI18n } from '@lib/i18n';
import { isYhfBotHidden } from '@lib/ai-bots';
import { HeroIcon } from '@components/ui/hero-icon';
import { AdminSmsConfigCard } from './admin-sms-config-card';
import type { IconName } from '@components/ui/hero-icon';

type AiBotScope = 'jw' | 'yhf' | 'moderation' | 'study_verified' | 'study_free';

interface ScopeSetting {
  scope: AiBotScope;
  model: string;
  models?: string[];
  updatedAt: number | null;
  updatedBy: string | null;
}

interface AiModelState {
  defaultModel: string;
  relayOnline: boolean;
  deepseekOnline: boolean;
  kimiOnline: boolean;
  kimiQiniuOnline: boolean;
  kimiMoonshotOnline: boolean;
  models: string[];
  settings: ScopeSetting[];
}

interface TestResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

interface AdminAiModelApiResponse {
  success?: boolean;
  error?: string;
  defaultModel?: string;
  relayOnline?: boolean;
  deepseekOnline?: boolean;
  kimiOnline?: boolean;
  kimiQiniuOnline?: boolean;
  kimiMoonshotOnline?: boolean;
  models?: string[];
  settings?: ScopeSetting[];
  ok?: boolean;
  latencyMs?: number;
}

const SCOPE_META: Record<
  AiBotScope,
  { zh: string; en: string; descZh: string; descEn: string; icon: IconName }
> = {
  jw: {
    zh: 'JW 智能体',
    en: 'JW Assistant',
    descZh: '@jw 私聊与帖子 @ 回复（支持多选，按顺序优先调度）',
    descEn: '@jw DMs and mention replies (multi-select priority)',
    icon: 'SparklesIcon'
  },
  yhf: {
    zh: 'AI 伴学助手 (@yhf)',
    en: 'YHF (@yhf)',
    descZh: '@yhf 角色私聊与评论（支持多选）',
    descEn: '@yhf persona chats and comments (multi-select)',
    icon: 'HeartIcon'
  },
  moderation: {
    zh: 'AI 举报审核',
    en: 'AI Moderation',
    descZh: '举报内容自动研判（支持多选容灾）',
    descEn: 'Automatic report review (multi-select failover)',
    icon: 'FlagIcon'
  },
  study_verified: {
    zh: 'Campus Study · 认证用户',
    en: 'Campus Study · Verified',
    descZh: '蓝V ($100/周) · 黑V/金V ($50/周) 可用模型池（可多选）',
    descEn: 'Models enabled for verified users ($50-$100/wk, multi-select)',
    icon: 'AcademicCapIcon'
  },
  study_free: {
    zh: 'Campus Study · 未认证用户',
    en: 'Campus Study · Unverified',
    descZh: '未认证已绑手机账号 ($20/周) 可用模型池（可多选）',
    descEn: 'Models enabled for unverified users ($20/wk, multi-select)',
    icon: 'BookOpenIcon'
  }
};

function describeModel(id: string): {
  desc: string;
  feeTag: string;
  tierColor: 'sky' | 'emerald' | 'amber';
} {
  if (/kimi-?k?3(?:\.1)?-?pro/i.test(id)) {
    return {
      desc: 'Kimi 3.1 Pro · 七牛云主通道 + Moonshot 官方双通道自动容灾 · 多模态 1M 上下文（$3/$12 per 1M）',
      feeTag: '前置 $0.1 + $3/$12 per 1M',
      tierColor: 'emerald'
    };
  }
  if (/deepseek-v4-pro/i.test(id)) {
    return {
      desc: 'DeepSeek V4 Pro · 深度推理旗舰 · api.deepseek.com（10×官方价 $13.2/$39.6 per 1M）',
      feeTag: '前置 $0.1 + 10×官方价',
      tierColor: 'sky'
    };
  }
  if (/deepseek-v4(?:\.1)?-flash/i.test(id)) {
    return {
      desc: 'DeepSeek V4.1 Flash · 极速轻量推理 · api.deepseek.com（10×官方价 $3/$12 per 1M）',
      feeTag: '前置 $0.1 + 10×官方价',
      tierColor: 'sky'
    };
  }
  if (/hydrogen/i.test(id)) {
    return {
      desc: 'Gemini 4 Hydrogen (4h) · 多模态高速主力 · generativelanguage.googleapis.com（官方 $1.5/$7.5 per 1M）',
      feeTag: '每次 $1 + 官方 API 价',
      tierColor: 'emerald'
    };
  }
  if (/carbon/i.test(id)) {
    return {
      desc: 'Gemini 4 Carbon · 深度思考推理旗舰 · generativelanguage.googleapis.com（官方 $2/$10 per 1M）',
      feeTag: '每次 $3 + 官方 API 价',
      tierColor: 'amber'
    };
  }
  if (/argon/i.test(id)) {
    return {
      desc: 'Gemini 4 Argon · 高质量均衡推理 · generativelanguage.googleapis.com（官方 $2/$10 per 1M）',
      feeTag: '每次 $3 + 官方 API 价',
      tierColor: 'amber'
    };
  }
  if (/neon/i.test(id)) {
    return {
      desc: 'Gemini 4 Neon · 新一代极速旗舰 · generativelanguage.googleapis.com（官方 $3/$15 per 1M）',
      feeTag: '每次 $3 + 官方 API 价',
      tierColor: 'amber'
    };
  }
  return {
    desc: 'Gemini 4 系列对话模型',
    feeTag: '每次 $3 + 官方 API 价',
    tierColor: 'amber'
  };
}

function formatTime(ts: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AdminAiModelPanel(): JSX.Element {
  const { isZh } = useI18n();
  const [state, setState] = useState<AiModelState | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeScope, setActiveScope] = useState<AiBotScope>('jw');
  const [savingScope, setSavingScope] = useState<AiBotScope | null>(null);
  const [testingModel, setTestingModel] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});

  const load = useCallback(async (refresh = false): Promise<void> => {
    try {
      const res = await fetch(`/api/admin/ai-model${refresh ? '?refresh=1' : ''}`, {
        credentials: 'include'
      });
      const data = (await res.json()) as AdminAiModelApiResponse;
      if (res.ok && data.success)
        setState({
          defaultModel: data.defaultModel ?? 'gemini-4-hydrogen',
          relayOnline: Boolean(data.relayOnline),
          deepseekOnline: Boolean(data.deepseekOnline),
          kimiOnline: Boolean(data.kimiOnline),
          kimiQiniuOnline: Boolean(data.kimiQiniuOnline),
          kimiMoonshotOnline: Boolean(data.kimiMoonshotOnline),
          models: data.models ?? [],
          settings: data.settings ?? []
        });
      else toast.error(data.error ?? '加载模型配置失败');
    } catch {
      toast.error('网络异常，加载模型配置失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const scopeDefaultModelsOf = (scope: AiBotScope): string[] =>
    scope === 'study_verified'
      ? [
          'kimi-k3.1-pro',
          'gemini-4-carbon',
          'gemini-4-argon',
          'gemini-4-neon',
          'gemini-4-hydrogen',
          'deepseek-v4-pro',
          'deepseek-v4.1-flash'
        ]
      : [state?.defaultModel ?? 'gemini-4-hydrogen'];

  const currentModelsOf = (scope: AiBotScope): string[] => {
    const found = state?.settings.find((s) => s.scope === scope);
    if (found?.models && found.models.length > 0) return found.models;
    if (found?.model) return [found.model];
    return scopeDefaultModelsOf(scope);
  };

  const saveScopeModels = async (scope: AiBotScope, nextModels: string[]): Promise<void> => {
    if (!state || savingScope) return;
    if (nextModels.length === 0) {
      toast.error(isZh ? '每个通道至少需要保留 1 个模型' : 'Keep at least 1 model selected');
      return;
    }
    const prevSettings = state.settings;
    setState({
      ...state,
      settings: state.settings.map((s) =>
        s.scope === scope ? { ...s, model: nextModels[0], models: nextModels } : s
      )
    });
    setSavingScope(scope);
    try {
      const res = await fetch('/api/admin/ai-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ scope, models: nextModels })
      });
      const data = (await res.json()) as AdminAiModelApiResponse;
      if (!res.ok || !data.success) throw new Error(data.error ?? '保存失败');
      setState((prev) =>
        prev ? { ...prev, settings: data.settings ?? prev.settings } : prev
      );
      toast.success(
        isZh
          ? `${SCOPE_META[scope].zh} 已保存（共选 ${nextModels.length} 个模型）`
          : `${SCOPE_META[scope].en} updated (${nextModels.length} models)`
      );
    } catch (err: unknown) {
      setState((prev) => (prev ? { ...prev, settings: prevSettings } : prev));
      toast.error(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSavingScope(null);
    }
  };

  const handleToggleModel = (scope: AiBotScope, model: string): void => {
    const current = currentModelsOf(scope);
    const exists = current.includes(model);
    if (exists) {
      if (current.length <= 1) {
        toast.error(isZh ? '每个通道至少需要保留 1 个模型' : 'At least 1 model is required');
        return;
      }
      void saveScopeModels(
        scope,
        current.filter((m) => m !== model)
      );
    } else {
      void saveScopeModels(scope, [...current, model]);
    }
  };

  const handlePromotePrimary = (scope: AiBotScope, model: string): void => {
    const current = currentModelsOf(scope);
    if (current[0] === model) return;
    const next = [model, ...current.filter((m) => m !== model)];
    void saveScopeModels(scope, next);
  };

  const handleSelectAll = (scope: AiBotScope): void => {
    if (!state || state.models.length === 0) return;
    const current = currentModelsOf(scope);
    const primary = current[0] && state.models.includes(current[0]) ? current[0] : state.models[0];
    const next = [primary, ...state.models.filter((m) => m !== primary)];
    void saveScopeModels(scope, next);
  };

  const handleTest = async (model: string): Promise<void> => {
    if (testingModel) return;
    setTestingModel(model);
    try {
      const res = await fetch('/api/admin/ai-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'test', model })
      });
      const data = (await res.json()) as AdminAiModelApiResponse;
      if (!res.ok || !data.success) throw new Error(data.error ?? '测试失败');
      setTestResults((prev) => ({
        ...prev,
        [model]: {
          ok: Boolean(data.ok),
          latencyMs: data.latencyMs ?? 0,
          error: data.error
        }
      }));
    } catch (err: unknown) {
      setTestResults((prev) => ({
        ...prev,
        [model]: {
          ok: false,
          latencyMs: 0,
          error: err instanceof Error ? err.message : '测试失败'
        }
      }));
    } finally {
      setTestingModel(null);
    }
  };

  if (loading)
    return (
      <div className='flex items-center justify-center py-16 text-sm text-light-secondary dark:text-dark-secondary'>
        <HeroIcon iconName='ArrowPathIcon' className='mr-2 h-4 w-4 animate-spin' />
        {isZh ? '正在读取模型配置…' : 'Loading model settings…'}
      </div>
    );

  if (!state)
    return (
      <div className='py-16 text-center text-sm text-light-secondary dark:text-dark-secondary'>
        {isZh ? '模型配置读取失败' : 'Failed to load model settings'}
      </div>
    );

  const selectedModels = currentModelsOf(activeScope);
  const activeSetting = state.settings.find((s) => s.scope === activeScope);

  return (
    <div className='flex flex-col gap-4 p-4'>
      {/* Spug 短信验证码热配置面板 */}
      <AdminSmsConfigCard isZh={isZh} />

      {/* 三上游 API 通道状态 */}
      <div className='flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-light-border bg-main-sidebar-background px-4 py-3 dark:border-dark-border'>
        <div className='flex flex-wrap items-center gap-3 text-xs sm:text-sm'>
          <span className='inline-flex items-center gap-1.5 font-bold text-light-primary dark:text-dark-primary'>
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                state.kimiOnline ? 'bg-accent-green animate-pulse' : 'bg-amber-500'
              }`}
            />
            {isZh
              ? `Kimi 3.1 Pro：${
                  state.kimiQiniuOnline && state.kimiMoonshotOnline
                    ? '七牛云主 + 官方备在线'
                    : state.kimiQiniuOnline
                    ? '七牛云在线'
                    : state.kimiMoonshotOnline
                    ? 'Moonshot 在线'
                    : '待激活密钥'
                }`
              : `Kimi 3.1 Pro: ${
                  state.kimiQiniuOnline && state.kimiMoonshotOnline
                    ? 'Qiniu + Moonshot Online'
                    : state.kimiOnline
                    ? 'Online'
                    : 'Key pending'
                }`}
          </span>
          <span className='text-light-secondary dark:text-dark-secondary'>·</span>
          <span className='inline-flex items-center gap-1.5 font-bold text-light-primary dark:text-dark-primary'>
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                state.deepseekOnline ? 'bg-accent-green animate-pulse' : 'bg-amber-500'
              }`}
            />
            {isZh
              ? `DeepSeek V4 (api.deepseek.com)：${state.deepseekOnline ? '在线' : '待激活密钥'}`
              : `DeepSeek V4: ${state.deepseekOnline ? 'Online' : 'Key pending'}`}
          </span>
          <span className='text-light-secondary dark:text-dark-secondary'>·</span>
          <span className='inline-flex items-center gap-1.5 font-bold text-light-primary dark:text-dark-primary'>
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                state.relayOnline ? 'bg-accent-green animate-pulse' : 'bg-amber-500'
              }`}
            />
            {isZh
              ? `Gemini 4 (generativelanguage.googleapis.com)：${state.relayOnline ? '在线' : '回退清单'}`
              : `Gemini 4: ${state.relayOnline ? 'Online' : 'Fallback'}`}
          </span>
          <span className='text-xs text-light-secondary dark:text-dark-secondary'>
            {isZh
              ? `共 ${state.models.length} 个可选模型`
              : `${state.models.length} models`}
          </span>
        </div>
        <button
          type='button'
          onClick={(): void => {
            void load(true);
          }}
          className='flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold text-main-accent hover:bg-main-accent/10'
        >
          <HeroIcon iconName='ArrowPathIcon' className='h-3.5 w-3.5' />
          {isZh ? '刷新状态' : 'Refresh'}
        </button>
      </div>

      {/* 作用域切换 */}
      <div
        role='tablist'
        aria-label={isZh ? '选择要配置的智能体' : 'Choose assistant'}
        className='grid grid-cols-1 gap-2 xs:grid-cols-2 sm:grid-cols-4'
      >
        {(Object.keys(SCOPE_META) as AiBotScope[])
          .filter((scope) => !isYhfBotHidden() || scope !== 'yhf')
          .map((scope) => {
            const meta = SCOPE_META[scope];
            const isActive = scope === activeScope;
            const scopeList = currentModelsOf(scope);
            const summaryLabel =
              scopeList.length > 1
                ? isZh
                  ? `已选 ${scopeList.length} 个 · 首选 ${scopeList[0]}`
                  : `${scopeList.length} selected · ${scopeList[0]}`
                : scopeList[0] ?? '';
            return (
              <button
                key={scope}
                type='button'
                role='tab'
                aria-selected={isActive}
                onClick={(): void => setActiveScope(scope)}
                className={`flex items-start gap-2.5 rounded-2xl border px-3 py-2.5 text-left transition ${
                  isActive
                    ? 'border-main-accent bg-main-accent/10'
                    : 'border-light-border hover:bg-light-primary/5 dark:border-dark-border dark:hover:bg-dark-primary/5'
                }`}
              >
                <HeroIcon
                  iconName={meta.icon}
                  className={`mt-0.5 h-5 w-5 shrink-0 ${
                    isActive
                      ? 'text-main-accent'
                      : 'text-light-secondary dark:text-dark-secondary'
                  }`}
                />
                <div className='min-w-0'>
                  <div className='text-sm font-bold text-light-primary dark:text-dark-primary'>
                    {isZh ? meta.zh : meta.en}
                  </div>
                  <div className='truncate font-mono text-[11px] text-light-secondary dark:text-dark-secondary'>
                    {summaryLabel}
                  </div>
                </div>
              </button>
            );
          })}
      </div>

      {/* 模型多选列表 */}
      <fieldset className='rounded-2xl border border-light-border dark:border-dark-border'>
        <legend className='sr-only'>
          {isZh
            ? `${SCOPE_META[activeScope].zh} 可用模型（支持多选）`
            : `Models for ${SCOPE_META[activeScope].en}`}
        </legend>
        <div className='flex flex-wrap items-center justify-between gap-2 border-b border-light-border px-4 py-3 dark:border-dark-border'>
          <div>
            <div className='text-sm font-bold text-light-primary dark:text-dark-primary'>
              {isZh ? SCOPE_META[activeScope].zh : SCOPE_META[activeScope].en}
              <span className='ml-2 text-xs font-normal text-light-secondary dark:text-dark-secondary'>
                {isZh ? SCOPE_META[activeScope].descZh : SCOPE_META[activeScope].descEn}
              </span>
            </div>
          </div>
          <div className='flex items-center gap-2'>
            {selectedModels.length < state.models.length && (
              <button
                type='button'
                disabled={Boolean(savingScope)}
                onClick={(): void => handleSelectAll(activeScope)}
                className='rounded-full bg-main-accent/10 px-2.5 py-1 text-[11px] font-bold text-main-accent hover:bg-main-accent/20 disabled:opacity-50'
              >
                {isZh ? '全选全部模型' : 'Select All'}
              </button>
            )}
            {activeSetting?.updatedAt ? (
              <div className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                {isZh
                  ? `@${activeSetting.updatedBy ?? 'admin'} 于 ${formatTime(activeSetting.updatedAt)} 修改`
                  : `Changed by @${activeSetting.updatedBy ?? 'admin'}`}
              </div>
            ) : (
              <div className='text-[11px] text-light-secondary dark:text-dark-secondary'>
                {isZh ? '使用系统默认组合' : 'Using system default'}
              </div>
            )}
          </div>
        </div>

        <ul className='divide-y divide-light-border dark:divide-dark-border'>
          {state.models.map((model) => {
            const inputId = `ai-model-${activeScope}-${model}`;
            const orderIdx = selectedModels.indexOf(model);
            const checked = orderIdx !== -1;
            const isPrimary = orderIdx === 0;
            const test = testResults[model];
            const info = describeModel(model);
            const badgeCls =
              info.tierColor === 'sky'
                ? 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
                : info.tierColor === 'emerald'
                ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                : 'bg-amber-500/12 text-amber-600 dark:text-amber-400';
            return (
              <li
                key={model}
                className={`flex items-center gap-3 px-4 py-3 transition ${
                  checked
                    ? 'bg-main-accent/5'
                    : 'hover:bg-light-primary/5 dark:hover:bg-dark-primary/5'
                }`}
              >
                <input
                  id={inputId}
                  type='checkbox'
                  value={model}
                  checked={checked}
                  disabled={Boolean(savingScope)}
                  onChange={(): void => {
                    handleToggleModel(activeScope, model);
                  }}
                  className='h-4 w-4 shrink-0 cursor-pointer rounded accent-[#1D9BF0]'
                />
                <label htmlFor={inputId} className='min-w-0 flex-1 cursor-pointer'>
                  <div className='flex flex-wrap items-center gap-1.5'>
                    <span className='font-mono text-sm font-bold text-light-primary dark:text-dark-primary break-all'>
                      {model}
                    </span>
                    {isPrimary && (
                      <span className='rounded bg-main-accent/15 px-1.5 py-0.5 text-[10px] font-bold text-main-accent'>
                        {isZh ? '首选默认' : 'Primary'}
                      </span>
                    )}
                    {checked && !isPrimary && (
                      <span className='rounded bg-light-border px-1.5 py-0.5 text-[10px] font-bold text-light-secondary dark:bg-dark-border dark:text-dark-secondary'>
                        {isZh ? `已选 #${orderIdx + 1}` : `#${orderIdx + 1}`}
                      </span>
                    )}
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${badgeCls}`}>
                      {info.feeTag}
                    </span>
                    {checked && savingScope === activeScope && (
                      <HeroIcon
                        iconName='ArrowPathIcon'
                        className='h-3.5 w-3.5 animate-spin text-main-accent'
                      />
                    )}
                  </div>
                  <div className='mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-light-secondary dark:text-dark-secondary'>
                    <span>{info.desc}</span>
                    {test &&
                      (test.ok ? (
                        <span className='font-bold text-accent-green'>
                          ✓ {isZh ? '可用' : 'OK'} · {(test.latencyMs / 1000).toFixed(1)}s
                        </span>
                      ) : (
                        <span className='font-bold text-accent-red' title={test.error}>
                          ✗ {isZh ? '不可用' : 'Unavailable'}
                          {test.error ? ` (${test.error.slice(0, 64)})` : ''}
                        </span>
                      ))}
                  </div>
                </label>

                <div className='flex shrink-0 items-center gap-1.5'>
                  {checked && !isPrimary && (
                    <button
                      type='button'
                      disabled={Boolean(savingScope)}
                      onClick={(): void => handlePromotePrimary(activeScope, model)}
                      className='rounded-full border border-main-accent/40 px-2.5 py-1 text-[11px] font-bold text-main-accent transition hover:bg-main-accent/10 disabled:opacity-50'
                    >
                      {isZh ? '设为首选' : 'Set Primary'}
                    </button>
                  )}
                  <button
                    type='button'
                    onClick={(): void => {
                      void handleTest(model);
                    }}
                    disabled={Boolean(testingModel)}
                    className='rounded-full border border-light-border px-3 py-1 text-xs font-bold text-light-primary transition hover:bg-light-primary/5 disabled:opacity-50 dark:border-dark-border dark:text-dark-primary dark:hover:bg-dark-primary/5'
                  >
                    {testingModel === model
                      ? isZh
                        ? '测试中…'
                        : 'Testing…'
                      : isZh
                      ? '测试'
                      : 'Test'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </fieldset>

      <p className='px-1 text-[11px] leading-relaxed text-light-secondary dark:text-dark-secondary'>
        {isZh
          ? '支持同时勾选多个 Kimi 3.1 Pro / DeepSeek V4 / Gemini 4 模型并即时生效：对于 Campus Study，勾选的模型将直接开放给对应认证等级用户在学习工作台中自由切换（首选模型为默认项）；对于论坛内智能体，将按勾选优先级顺序调用并自动容灾切换。'
          : 'Multi-select applies instantly: in Campus Study, users can choose among all checked models for their tier; forum bots fail over in checked order.'}
      </p>
    </div>
  );
}
