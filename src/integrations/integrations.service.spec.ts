import { IntegrationsService } from './integrations.service';
import { MLS_ADAPTER, CRM_ADAPTER, PAYMENT_ADAPTER } from './contracts/adapters.interface';

void MLS_ADAPTER;
void CRM_ADAPTER;
void PAYMENT_ADAPTER;

describe('IntegrationsService', () => {
  let service: IntegrationsService;
  const mlsAdapter = {
    searchListings: jest.fn().mockResolvedValue([]),
    getListing: jest.fn().mockResolvedValue(null),
  };
  const crmAdapter = {
    createContact: jest.fn(),
    getContact: jest.fn().mockResolvedValue(null),
    syncContact: jest.fn(),
  };
  const paymentAdapter = { processPayment: jest.fn(), refundPayment: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new IntegrationsService(mlsAdapter as any, crmAdapter as any, paymentAdapter as any);
  });

  it('searchMlsListings returns empty array when no listings found', async () => {
    const result = await service.searchMlsListings({ location: 'Lagos' });
    expect(mlsAdapter.searchListings).toHaveBeenCalledWith({ location: 'Lagos' });
    expect(result).toEqual([]);
  });

  it('getCrmContact returns null when contact not found', async () => {
    const result = await service.getCrmContact('id-1');
    expect(result).toBeNull();
  });

  // Issue #1682 – Third-party adapter error mapping and timeout coverage

  describe('MLS adapter error propagation', () => {
    it('propagates a network error from searchListings', async () => {
      mlsAdapter.searchListings.mockRejectedValueOnce(new Error('MLS timeout'));
      await expect(service.searchMlsListings({ location: 'Abuja' })).rejects.toThrow('MLS timeout');
    });

    it('propagates an error from getListing', async () => {
      mlsAdapter.getListing.mockRejectedValueOnce(new Error('MLS service unavailable'));
      await expect(service.getMlsListing('mls-999')).rejects.toThrow('MLS service unavailable');
    });

    it('returns a listing when the adapter resolves one', async () => {
      const listing = {
        mlsId: 'mls-1',
        address: '1 Lagos Rd',
        price: 500000,
        bedrooms: 3,
        bathrooms: 2,
        sqft: 1200,
        status: 'ACTIVE',
      };
      mlsAdapter.getListing.mockResolvedValueOnce(listing);
      const result = await service.getMlsListing('mls-1');
      expect(result).toEqual(listing);
    });

    it('passes all query parameters to the MLS adapter unchanged', async () => {
      mlsAdapter.searchListings.mockResolvedValueOnce([]);
      await service.searchMlsListings({ location: 'Ikeja', minPrice: 100000, maxPrice: 500000 });
      expect(mlsAdapter.searchListings).toHaveBeenCalledWith({
        location: 'Ikeja',
        minPrice: 100000,
        maxPrice: 500000,
      });
    });
  });

  describe('Payment adapter error propagation', () => {
    it('propagates a timeout error from processPayment', async () => {
      paymentAdapter.processPayment.mockRejectedValueOnce(new Error('Payment gateway timeout'));
      await expect(service.processPayment(5000, 'NGN', 'tok_123')).rejects.toThrow(
        'Payment gateway timeout',
      );
    });

    it('propagates a declined error from processPayment', async () => {
      paymentAdapter.processPayment.mockRejectedValueOnce(new Error('Card declined'));
      await expect(service.processPayment(1000, 'USD', 'tok_bad')).rejects.toThrow('Card declined');
    });

    it('returns a PaymentResult on successful processPayment', async () => {
      const result = {
        transactionId: 'txn-1',
        status: 'success' as const,
        amount: 1000,
        currency: 'USD',
      };
      paymentAdapter.processPayment.mockResolvedValueOnce(result);
      const response = await service.processPayment(1000, 'USD', 'tok_ok');
      expect(response).toEqual(result);
    });

    it('propagates a refund error from refundPayment', async () => {
      paymentAdapter.refundPayment.mockRejectedValueOnce(new Error('Refund not eligible'));
      await expect(service.refundPayment('txn-99')).rejects.toThrow('Refund not eligible');
    });

    it('returns a PaymentResult on successful refund', async () => {
      const result = {
        transactionId: 'txn-1',
        status: 'success' as const,
        amount: 1000,
        currency: 'USD',
      };
      paymentAdapter.refundPayment.mockResolvedValueOnce(result);
      const response = await service.refundPayment('txn-1');
      expect(response).toEqual(result);
    });
  });

  describe('CRM adapter error propagation', () => {
    it('propagates a timeout error from createContact', async () => {
      crmAdapter.createContact.mockRejectedValueOnce(new Error('CRM request timed out'));
      await expect(
        service.createCrmContact({ name: 'Jane', email: 'jane@test.com', type: 'lead' }),
      ).rejects.toThrow('CRM request timed out');
    });

    it('returns a CrmContact on successful createContact', async () => {
      const contact = { id: 'crm-1', name: 'Jane', email: 'jane@test.com', type: 'lead' as const };
      crmAdapter.createContact.mockResolvedValueOnce(contact);
      const result = await service.createCrmContact({
        name: 'Jane',
        email: 'jane@test.com',
        type: 'lead',
      });
      expect(result).toEqual(contact);
    });

    it('propagates an error from syncContact', async () => {
      crmAdapter.syncContact.mockRejectedValueOnce(new Error('CRM sync failed'));
      await expect(service.syncCrmContact('user-1', { email: 'new@test.com' })).rejects.toThrow(
        'CRM sync failed',
      );
    });

    it('resolves void on successful syncContact', async () => {
      crmAdapter.syncContact.mockResolvedValueOnce(undefined);
      await expect(
        service.syncCrmContact('user-1', { email: 'updated@test.com' }),
      ).resolves.toBeUndefined();
    });

    it('returns null from getContact when the contact does not exist', async () => {
      crmAdapter.getContact.mockResolvedValueOnce(null);
      const result = await service.getCrmContact('no-such-id');
      expect(result).toBeNull();
    });

    it('propagates an error from getContact on adapter failure', async () => {
      crmAdapter.getContact.mockRejectedValueOnce(new Error('CRM unavailable'));
      await expect(service.getCrmContact('id-fail')).rejects.toThrow('CRM unavailable');
    });
  });
});
