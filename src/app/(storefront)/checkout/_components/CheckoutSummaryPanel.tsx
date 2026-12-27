'use client';

import { useTranslations } from 'next-intl';

import { OrderSummary } from './OrderSummary';
import { OrderSummarySkeleton } from './Skeletons';

import { Button } from '@/components/ui/button';
import type { Totals } from '@/entities/checkout/schemas';

export type CheckoutSummaryState =
  | { status: 'pending' }
  | { status: 'loading' }
  | { status: 'error'; message: string; onRetry: () => void }
  | { status: 'ready'; totals: Totals; notPayableMessage?: string | null };

/**
 * Order summary on the checkout page. Totals only ever come from the server draft
 * (`POST /checkout/draft`): before a selection exists the panel explains what is
 * missing, while the draft loads it shows a skeleton, and a failed draft offers a retry.
 */
export function CheckoutSummaryPanel({ state }: { state: CheckoutSummaryState }) {
  const t = useTranslations('checkout.summary');

  if (state.status === 'loading') {
    return (
      <div aria-busy="true" aria-live="polite">
        <span className="sr-only">{t('title')}</span>
        <OrderSummarySkeleton />
      </div>
    );
  }

  if (state.status === 'ready') {
    return (
      <div className="space-y-3">
        <OrderSummary totals={state.totals} />
        {state.notPayableMessage ? (
          <p role="alert" className="text-sm text-destructive">
            {state.notPayableMessage}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-lg border p-6">
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      {state.status === 'pending' ? (
        <p className="text-sm text-muted-foreground">{t('pending')}</p>
      ) : (
        <div role="alert" className="space-y-3">
          <p className="text-sm font-medium text-destructive">{t('error')}</p>
          <p className="text-sm text-muted-foreground">{state.message}</p>
          <Button type="button" variant="outline" size="sm" onClick={state.onRetry}>
            {t('retry')}
          </Button>
        </div>
      )}
    </div>
  );
}
