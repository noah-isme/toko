import { HttpResponse, http } from 'msw';

import { buildRandomAddress } from '../factories/address';
import { mockFaker as faker } from '../factories/faker';
import { apiPath } from '../utils';

import {
  addressInputSchema,
  addressListSchema,
  addressSchema,
  addressUpdateInputSchema,
} from '@/entities/address/schemas';
import type { Address } from '@/entities/address/types';

function createMockAddress(overrides: Partial<Address> = {}): Address {
  return buildRandomAddress(faker, overrides);
}

let addresses: Address[] = [
  createMockAddress({ isDefault: true, city: 'Jakarta', province: 'DKI Jakarta' }),
  createMockAddress({ city: 'Bandung', province: 'Jawa Barat' }),
  createMockAddress({ city: 'Surabaya', province: 'Jawa Timur' }),
];

/**
 * The stored address for checkout pricing. Tests often pass ids that only live in
 * guest storage, so an unknown id falls back to the default address instead of
 * the API's 400.
 */
export function findMockAddress(id: unknown): Address | undefined {
  return (
    addresses.find((address) => address.id === id) ??
    addresses.find((address) => address.isDefault) ??
    addresses[0]
  );
}

function setDefaultAddressInMemory(id: string) {
  let found = false;
  addresses = addresses.map((address) => {
    if (address.id === id) {
      found = true;
      return { ...address, isDefault: true, updatedAt: new Date().toISOString() };
    }
    return { ...address, isDefault: false };
  });
  return found;
}

export const addressHandlers = [
  http.get(apiPath('/users/me/addresses'), () =>
    HttpResponse.json({
      data: addressListSchema.parse(addresses),
      pagination: { page: 1, perPage: 100, totalItems: addresses.length },
    }),
  ),

  http.post(apiPath('/users/me/addresses'), async ({ request }) => {
    const payload = await request.json().catch(() => null);
    const parsed = addressInputSchema.safeParse(payload);

    if (!parsed.success) {
      return HttpResponse.json({ message: 'Invalid address payload' }, { status: 400 });
    }

    const timestamp = new Date().toISOString();
    const newAddress: Address = {
      id: faker.string.uuid(),
      createdAt: timestamp,
      updatedAt: timestamp,
      isDefault: addresses.length === 0,
      ...parsed.data,
    };

    if (newAddress.isDefault) {
      addresses = addresses.map((address) => ({ ...address, isDefault: false }));
    }

    addresses = [newAddress, ...addresses];

    return HttpResponse.json({ data: addressSchema.parse(newAddress) }, { status: 201 });
  }),

  http.patch(apiPath('/users/me/addresses/:id'), async ({ params, request }) => {
    const payload = await request.json().catch(() => null);
    const parsed = addressUpdateInputSchema.safeParse(payload);

    if (!parsed.success) {
      return HttpResponse.json({ message: 'Invalid address payload' }, { status: 400 });
    }

    const id = params.id as string;
    const targetIndex = addresses.findIndex((address) => address.id === id);

    if (targetIndex === -1) {
      return HttpResponse.json({ message: 'Address not found' }, { status: 404 });
    }

    const patch = parsed.data;
    const next = { ...addresses[targetIndex], ...patch, updatedAt: new Date().toISOString() };
    addresses[targetIndex] = next;

    if (patch.isDefault) {
      addresses = addresses.map((address) => ({
        ...address,
        isDefault: address.id === id,
      }));
    }

    return HttpResponse.json({ data: addressSchema.parse(addresses[targetIndex]) });
  }),

  http.delete(apiPath('/users/me/addresses/:id'), ({ params }) => {
    const id = params.id as string;
    const target = addresses.find((address) => address.id === id);

    if (!target) {
      return HttpResponse.json({ message: 'Address not found' }, { status: 404 });
    }

    addresses = addresses.filter((address) => address.id !== id);

    if (target.isDefault && addresses.length > 0) {
      addresses[0] = { ...addresses[0], isDefault: true };
    }

    return new HttpResponse(null, { status: 204 });
  }),

  http.post(apiPath('/users/me/addresses/:id/default'), ({ params }) => {
    const id = params.id as string;
    const found = setDefaultAddressInMemory(id);

    if (!found) {
      return HttpResponse.json({ message: 'Address not found' }, { status: 404 });
    }

    const current = addresses.find((address) => address.id === id)!;
    return HttpResponse.json({ data: addressSchema.parse(current) });
  }),
];
