'use client';
/* eslint-disable react-hooks/set-state-in-effect -- B3 is a behaviour-preserving split; these effects
   sync client-only storage and query data into state exactly as before the refactor. */

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense, lazy, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { AddressManagerDialog } from './_components/AddressManagerDialog';
import { ShippingAddressSection } from './_components/AddressSelection';
import {
  CheckoutHeader,
  CheckoutProceedActions,
  OrderNotesSection,
  PaymentMethodSection,
  ShippingOptionsSection,
} from './_components/CheckoutSections';
import type { CheckoutSummaryState } from './_components/CheckoutSummaryPanel';
import { MobileTotalBar } from './_components/MobileTotalBar';
import {
  OrderSummarySkeleton,
  PaymentMethodSelectorSkeleton,
  ShippingOptionsSkeleton,
} from './_components/Skeletons';
import { mapAddressToCheckout, trackCheckoutAddressSelect } from './_lib/address';
import {
  findShippingOption,
  getCartSignature,
  getFallbackShippingId,
  getProceedRule,
  getProceedRuleMessageKey,
  hasOutOfStockItem as cartHasOutOfStockItem,
  resolveAddressSelection,
} from './_lib/checkout';
import {
  getCheckoutStepDraftKey,
  getQuoteStorageKey,
  loadCachedShippingQuote,
  loadCheckoutStepDraft,
  persistCheckoutStepDraft,
  saveCachedShippingQuote,
} from './_lib/session';
import { submitCheckout } from './_lib/submit';

import { useAuth } from '@/components/providers/AuthProvider';
import { useAddressListQuery } from '@/entities/address/hooks';
import { getGuestAddressOwnerId } from '@/entities/address/storage';
import type { Address as SavedAddress } from '@/entities/address/types';
import type { CartWithPromo } from '@/entities/cart/cache';
import { useCartQuery } from '@/entities/cart/hooks';
import {
  getCheckoutErrorKey,
  useCheckoutDraftQuery,
  useCheckoutMutation,
  useShippingQuoteMutation,
} from '@/entities/checkout/api/hooks';
import type { ShippingOption } from '@/entities/checkout/api/hooks';
import { PromoField } from '@/entities/promo/ui/PromoField';
import type { PaymentMethod } from '@/lib/api/types';
import { useFormat } from '@/shared/i18n/use-format';
import { emptyCart } from '@/shared/ui/empty-presets';
import { EmptyState } from '@/shared/ui/EmptyState';
import { CheckoutSkeleton } from '@/shared/ui/skeletons/CheckoutSkeleton';
import { useCartStore } from '@/stores/cart-store';

const ShippingOptions = lazy(() =>
  import('./_components/ShippingOptions').then((mod) => ({ default: mod.ShippingOptions })),
);
const PaymentMethodSelector = lazy(() =>
  import('./_components/PaymentMethodSelector').then((mod) => ({
    default: mod.PaymentMethodSelector,
  })),
);
const CheckoutSummaryPanel = lazy(() =>
  import('./_components/CheckoutSummaryPanel').then((mod) => ({
    default: mod.CheckoutSummaryPanel,
  })),
);

const EMPTY_ADDRESSES: SavedAddress[] = [];

export default function CheckoutPage() {
  const tEmpty = useTranslations('common.empty');
  const t = useTranslations('checkout');
  const fmt = useFormat();
  const { user } = useAuth();
  const router = useRouter();
  const storedCartId = useCartStore((state) => state.cartId);
  const {
    data: cart,
    isLoading: isCartLoading,
    isFetching: isCartFetching,
  } = useCartQuery(storedCartId || undefined);
  const {
    mutateAsync: fetchShippingQuote,
    isPending: isShippingQuotePending,
    error: shippingQuoteError,
  } = useShippingQuoteMutation();
  const checkoutMutation = useCheckoutMutation();

  const [selectedShippingId, setSelectedShippingId] = useState<string | null>(null);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<PaymentMethod | null>(
    'bank_transfer',
  );
  const [orderNotes, setOrderNotes] = useState<string>('');
  const [shippingOptions, setShippingOptions] = useState<ShippingOption[]>([]);
  const [isUsingCachedQuote, setIsUsingCachedQuote] = useState(false);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [localStoredCartId, setLocalStoredCartId] = useState<string | null>(null);
  const [storageChecked, setStorageChecked] = useState(false);
  const [addressOwnerId, setAddressOwnerId] = useState<string | null>(null);
  const { data: addresses = EMPTY_ADDRESSES, isLoading: isAddressLoading } =
    useAddressListQuery(addressOwnerId);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [selectedAddress, setSelectedAddress] = useState<SavedAddress | null>(null);
  const [addressAnnouncement, setAddressAnnouncement] = useState('');
  const [isAddressManagerOpen, setAddressManagerOpen] = useState(false);
  const [lastQuoteUpdatedAt, setLastQuoteUpdatedAt] = useState<number | null>(null);
  const lastQuoteKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const existingCartId = window.localStorage.getItem('cartId');
    if (existingCartId) {
      setLocalStoredCartId(existingCartId);
    }
    setStorageChecked(true);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (cart?.id) {
      window.localStorage.setItem('cartId', cart.id);
      setLocalStoredCartId(cart.id);
    }
  }, [cart?.id]);

  const activeCartId = cart?.id ?? storedCartId ?? localStoredCartId ?? null;
  const cartSignature = useMemo(() => getCartSignature(cart?.items), [cart?.items]);
  const hasOutOfStockItem = useMemo(() => cartHasOutOfStockItem(cart?.items), [cart?.items]);
  const quoteStorageKey = useMemo(
    () =>
      activeCartId && selectedAddress ? getQuoteStorageKey(activeCartId, selectedAddress.id) : null,
    [activeCartId, selectedAddress],
  );
  const checkoutDraftKey = useMemo(
    () => (activeCartId ? getCheckoutStepDraftKey(activeCartId) : null),
    [activeCartId],
  );

  useEffect(() => {
    // If user is logged in, use their ID
    if (user) {
      setAddressOwnerId(user.id);
      return;
    }

    // Otherwise check for guest ID
    if (typeof window !== 'undefined') {
      setAddressOwnerId(getGuestAddressOwnerId());
    }
  }, [user]);

  useEffect(() => {
    if (storageChecked && !isCartLoading && (!cart || !cart.items || cart.items.length === 0)) {
      router.replace('/cart');
    }
  }, [storageChecked, isCartLoading, cart, router]);

  useEffect(() => {
    const cached = loadCachedShippingQuote(quoteStorageKey, cartSignature);
    if (!cached) {
      setShippingOptions([]);
      setIsUsingCachedQuote(false);
      return;
    }
    setShippingOptions(cached.options);
    setLastQuoteUpdatedAt(cached.updatedAt);
    setIsUsingCachedQuote(true);
  }, [cartSignature, quoteStorageKey]);

  useEffect(() => {
    // Missing or invalid draft payloads are ignored.
    const draft = loadCheckoutStepDraft(checkoutDraftKey);
    if (draft) {
      if (!selectedAddressId && draft.addressId) {
        setSelectedAddressId(draft.addressId);
      }
      if (!selectedShippingId && draft.shippingId) {
        setSelectedShippingId(draft.shippingId);
      }
      if (!selectedPaymentMethod && draft.paymentMethod) {
        setSelectedPaymentMethod(draft.paymentMethod);
      }
    }
    setDraftLoaded(true);
  }, [checkoutDraftKey, selectedAddressId, selectedPaymentMethod, selectedShippingId]);

  useEffect(() => {
    if (!checkoutDraftKey || !draftLoaded) {
      return;
    }
    persistCheckoutStepDraft(checkoutDraftKey, {
      addressId: selectedAddressId ?? undefined,
      shippingId: selectedShippingId ?? undefined,
      paymentMethod: selectedPaymentMethod ?? undefined,
    });
  }, [checkoutDraftKey, draftLoaded, selectedAddressId, selectedPaymentMethod, selectedShippingId]);

  const requestShippingQuote = useCallback(
    async (address: SavedAddress, options: { selectDefault?: boolean } = {}) => {
      if (!activeCartId) {
        return;
      }

      lastQuoteKeyRef.current = `${activeCartId}:${address.id}:${cartSignature}`;
      try {
        const result = await fetchShippingQuote({
          cartId: activeCartId,
          address: mapAddressToCheckout(address),
        });
        const updatedAt = Date.now();
        setShippingOptions(result);
        setLastQuoteUpdatedAt(updatedAt);
        setIsUsingCachedQuote(false);
        saveCachedShippingQuote(getQuoteStorageKey(activeCartId, address.id), {
          cartSignature,
          updatedAt,
          options: result,
        });
        if (options.selectDefault) {
          setSelectedShippingId(result[0]?.id ?? null);
        }
      } catch (error) {
        console.error('Failed to refresh shipping quote', error);
      }
    },
    [activeCartId, cartSignature, fetchShippingQuote],
  );

  const handleAddressSelection = useCallback(
    async (address: SavedAddress, options: { announce?: boolean } = {}) => {
      setSelectedAddressId(address.id);
      setSelectedAddress(address);
      setSelectedShippingId(null);
      setLastQuoteUpdatedAt(null);
      setShippingOptions([]);
      setIsUsingCachedQuote(false);
      if (options.announce !== false) {
        setAddressAnnouncement(t('addressSelection.announcement', { name: address.receiverName }));
      }
      trackCheckoutAddressSelect(address);
      if (!activeCartId) {
        return;
      }
      await requestShippingQuote(address, { selectDefault: true });
    },
    [activeCartId, requestShippingQuote, t],
  );

  useEffect(() => {
    if (!selectedAddress || !activeCartId) {
      setLastQuoteUpdatedAt(null);
      return;
    }

    if (isShippingQuotePending) {
      return;
    }

    const nextKey = `${activeCartId}:${selectedAddress.id}:${cartSignature}`;
    if (lastQuoteKeyRef.current === nextKey) {
      return;
    }

    void requestShippingQuote(selectedAddress);
  }, [activeCartId, cartSignature, requestShippingQuote, selectedAddress, isShippingQuotePending]);

  useEffect(() => {
    const decision = resolveAddressSelection(addresses, selectedAddressId, isAddressLoading);
    if (decision.type === 'clear') {
      setSelectedAddress(null);
      setSelectedAddressId(null);
      setShippingOptions([]);
      setIsUsingCachedQuote(false);
    } else if (decision.type === 'keep') {
      setSelectedAddress(decision.address);
    } else if (decision.type === 'select') {
      void handleAddressSelection(decision.address, { announce: false });
    }
  }, [addresses, handleAddressSelection, isAddressLoading, selectedAddressId]);

  useEffect(() => {
    const nextShippingId = getFallbackShippingId(shippingOptions, selectedShippingId);
    if (nextShippingId !== undefined) {
      setSelectedShippingId(nextShippingId);
    }
  }, [selectedShippingId, shippingOptions]);

  const selectedShippingOption = useMemo<ShippingOption | null>(
    () => findShippingOption(shippingOptions, selectedShippingId),
    [selectedShippingId, shippingOptions],
  );

  const promoAwareCart = cart as CartWithPromo | undefined;
  // Any change to the cart's lines, subtotal or voucher asks the server for a new draft.
  const cartVersion = [
    cartSignature,
    cart?.subtotal?.amount ?? '',
    promoAwareCart?.totals?.discount ?? '',
    promoAwareCart?.promoInfo?.code ?? '',
  ].join('|');
  const draftQuery = useCheckoutDraftQuery({
    cartId: activeCartId,
    shippingAddressId: selectedAddress?.id ?? null,
    shippingService: selectedShippingOption?.id ?? null,
    cartVersion,
  });
  const draft = draftQuery.data ?? null;
  // A draft only counts while it is for the current selection and not being refreshed.
  const hasCurrentDraft =
    draft !== null &&
    !draftQuery.isFetching &&
    draft.shippingOption.id === selectedShippingOption?.id &&
    draft.cartId === activeCartId;
  const isDraftTotalPayable = draft ? draft.totals.total > 0 : true;

  const lastQuoteLabel = useMemo(
    () => (lastQuoteUpdatedAt ? fmt.time(lastQuoteUpdatedAt) : null),
    [fmt, lastQuoteUpdatedAt],
  );

  const isProcessing = checkoutMutation.isPending;
  const proceedLabel = isProcessing ? t('proceed.processing') : t('proceed.payNow');
  const proceedRule = getProceedRule({
    hasAddress: Boolean(selectedAddress),
    hasShippingOption: Boolean(selectedShippingOption),
    hasPaymentMethod: Boolean(selectedPaymentMethod),
    isProcessing,
    hasDraft: hasCurrentDraft,
    draftTotal: hasCurrentDraft ? draft?.totals.total : undefined,
  });
  const proceedHintDomId = useId();
  const proceedHintId = proceedRule.disabled ? proceedHintDomId : undefined;

  const checkoutErrorKey = getCheckoutErrorKey(checkoutMutation.error);
  const checkoutErrorMessage = checkoutErrorKey
    ? t(`errors.${checkoutErrorKey}`)
    : checkoutMutation.error?.message;

  const handleCheckout = async () => {
    if (!selectedAddress || !selectedPaymentMethod || !draft || !hasCurrentDraft) {
      return;
    }

    const error = await submitCheckout({
      mutateAsync: checkoutMutation.mutateAsync,
      router,
      addressId: selectedAddress.id,
      draft,
      paymentMethod: selectedPaymentMethod,
      notes: orderNotes,
      checkoutDraftKey,
    });

    const errorKey = getCheckoutErrorKey(error);
    if (errorKey === 'shippingCostChanged') {
      // The rate moved since the draft: quote again and price a new draft, so the
      // shopper sees (and then confirms) the new total before ordering.
      void requestShippingQuote(selectedAddress);
      void draftQuery.refetch();
    } else if (errorKey === 'shippingUnavailable' || errorKey === 'totalNotPayable') {
      void draftQuery.refetch();
    }
  };

  const summaryState: CheckoutSummaryState = (() => {
    if (!selectedAddress || !selectedShippingOption) {
      return { status: 'pending' };
    }
    if (draftQuery.isError && !draftQuery.isFetching) {
      const errorKey = getCheckoutErrorKey(draftQuery.error);
      return {
        status: 'error',
        message: errorKey ? t(`errors.${errorKey}`) : draftQuery.error.message,
        onRetry: () => void draftQuery.refetch(),
      };
    }
    if (!draft || draft.shippingOption.id !== selectedShippingOption.id) {
      return { status: 'loading' };
    }
    return {
      status: 'ready',
      totals: draft.totals,
      notPayableMessage: isDraftTotalPayable ? null : t('errors.totalNotPayable'),
    };
  })();

  const orderSummaryId = 'checkout-order-summary';

  const prefetchReview = () => {
    if (typeof router.prefetch === 'function') {
      void router.prefetch('/checkout/review');
    }
  };

  const handleMobileSummaryFocus = useCallback(() => {
    const target = document.getElementById(orderSummaryId);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [orderSummaryId]);

  const isCartBusy = isCartLoading || (!cart && isCartFetching);
  const isCheckoutLoading = !storageChecked || isCartBusy;

  if (isCheckoutLoading) {
    return <CheckoutSkeleton />;
  }

  if (!activeCartId || !cart || cart.items.length === 0) {
    return <EmptyState {...emptyCart(tEmpty)} className="mx-auto max-w-lg" />;
  }

  return (
    <div className="space-y-8 pb-[calc(env(safe-area-inset-bottom)+5rem)]">
      <div className="grid gap-8 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <CheckoutHeader />
          <ShippingAddressSection
            addresses={addresses}
            selectedAddress={selectedAddress}
            selectedAddressId={selectedAddressId}
            isAddressLoading={isAddressLoading}
            isQuotePending={isShippingQuotePending}
            quoteErrorMessage={shippingQuoteError?.message}
            announcement={addressAnnouncement}
            onManage={() => setAddressManagerOpen(true)}
            onSelect={(address) => void handleAddressSelection(address)}
          />
          {selectedAddress && shippingOptions.length > 0 ? (
            <ShippingOptionsSection
              isPending={isShippingQuotePending}
              lastQuoteLabel={lastQuoteLabel}
              isUsingCachedQuote={isUsingCachedQuote}
              refreshDisabled={!selectedAddress || !activeCartId || isShippingQuotePending}
              onRefresh={() => {
                if (selectedAddress && activeCartId) {
                  void requestShippingQuote(selectedAddress);
                }
              }}
            >
              <Suspense fallback={<ShippingOptionsSkeleton />}>
                <ShippingOptions
                  options={shippingOptions}
                  selectedId={selectedShippingId ?? undefined}
                  onChange={(id) => setSelectedShippingId(id)}
                  disabled={isProcessing}
                />
              </Suspense>
            </ShippingOptionsSection>
          ) : null}

          <PaymentMethodSection>
            <Suspense fallback={<PaymentMethodSelectorSkeleton />}>
              <PaymentMethodSelector
                selectedMethod={selectedPaymentMethod}
                onSelect={setSelectedPaymentMethod}
                disabled={isProcessing}
              />
            </Suspense>
          </PaymentMethodSection>

          <OrderNotesSection value={orderNotes} onChange={setOrderNotes} disabled={isProcessing} />

          <CheckoutProceedActions
            errorMessage={checkoutErrorMessage}
            hasOutOfStockItem={hasOutOfStockItem}
            proceedLabel={proceedLabel}
            isProcessing={isProcessing}
            disabled={proceedRule.disabled}
            hintId={proceedHintId}
            hintMessage={
              proceedRule.disabled
                ? t(`rules.proceed.${getProceedRuleMessageKey(proceedRule.reasonCode)}`)
                : null
            }
            onCheckout={handleCheckout}
            onPrefetch={prefetchReview}
          />
        </div>
        <aside id={orderSummaryId} className="lg:sticky lg:top-24">
          <div className="space-y-6">
            <PromoField cartId={activeCartId} />
            <Suspense fallback={<OrderSummarySkeleton />}>
              <CheckoutSummaryPanel state={summaryState} />
            </Suspense>
          </div>
        </aside>
      </div>
      <AddressManagerDialog
        open={isAddressManagerOpen}
        onOpenChange={setAddressManagerOpen}
        ownerId={addressOwnerId}
        selectedAddressId={selectedAddressId}
        onSelect={handleAddressSelection}
      />
      {summaryState.status === 'ready' ? (
        <MobileTotalBar
          total={summaryState.totals.total}
          onShowDetails={handleMobileSummaryFocus}
        />
      ) : null}
    </div>
  );
}
