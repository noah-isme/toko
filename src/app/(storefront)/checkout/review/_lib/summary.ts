import type { OrderDraft } from '@/entities/checkout/api/hooks';

/** Display lines for the shipping address stored in an order draft. */
export function formatDraftAddressLines(address: OrderDraft['address']): string[] {
  const { receiverName, phone, addressLine1, addressLine2, city, province, postalCode, country } =
    address;
  return [
    `${receiverName} • ${phone}`,
    addressLine1 + (addressLine2 ? `, ${addressLine2}` : ''),
    `${city}, ${province} ${postalCode}`,
    country,
  ].filter(Boolean);
}
