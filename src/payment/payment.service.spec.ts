import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { CreatePaymentDto } from './dto/payment.dto';

describe('PaymentService', () => {
  let service: PaymentService;

  beforeEach(() => {
    service = new PaymentService();
  });

  it('creates a completed payment and makes it retrievable', () => {
    const payment = service.create({
      amount: 100,
      currency: 'USD',
      reference: 'ref-1',
    });

    expect(payment.id).toBeDefined();
    expect(payment.amount).toBe(100);
    expect(payment.status).toBe('completed');
    expect(service.findOne(payment.id)).toEqual(payment);
  });

  it('rejects a non-positive amount', () => {
    expect(() => service.create({ amount: 0, currency: 'USD', reference: 'ref-2' })).toThrow(
      BadRequestException,
    );
  });

  it('rejects a duplicate reference', () => {
    service.create({ amount: 50, currency: 'USD', reference: 'dup' });
    expect(() => service.create({ amount: 75, currency: 'USD', reference: 'dup' })).toThrow(
      BadRequestException,
    );
  });

  it('throws NotFound for an unknown id', () => {
    expect(() => service.findOne('missing')).toThrow(NotFoundException);
  });

  describe('input sanitization', () => {
    it('trims and normalizes the reference', () => {
      const payment = service.create({
        amount: 10,
        currency: 'USD',
        reference: '  invoice-1  ',
      });

      expect(payment.reference).toBe('invoice-1');
    });

    it('strips HTML tags and control characters from the reference', () => {
      const payment = service.create({
        amount: 10,
        currency: 'USD',
        reference: '<script>alert(1)</script>inv\u0000oice',
      });

      expect(payment.reference).toBe('alert(1)invoice');
    });

    it('collapses whitespace so a padded reference cannot bypass the duplicate check', () => {
      service.create({ amount: 10, currency: 'USD', reference: 'ref-dup' });

      expect(() =>
        service.create({
          amount: 20,
          currency: 'USD',
          reference: '  ref-dup  ',
        }),
      ).toThrow(BadRequestException);
    });

    it('rejects a reference that sanitizes down to nothing', () => {
      expect(() => service.create({ amount: 10, currency: 'USD', reference: '   ' })).toThrow(
        BadRequestException,
      );
    });

    it('trims the currency code', () => {
      const payment = service.create({
        amount: 10,
        currency: '  USD  ',
        reference: 'ref-currency',
      });

      expect(payment.currency).toBe('USD');
    });

    it('removes control characters and normalizes identifiers with NFKC', () => {
      const payment = service.create({
        amount: 10,
        currency: 'U\u0000SD\u3000',
        reference: ' ＲＥＦ－１ ',
      });

      expect(payment.currency).toBe('USD');
      expect(payment.reference).toBe('REF-1');
    });

    it('rejects a reference that contains only markup', () => {
      expect(() => service.create({ amount: 10, currency: 'USD', reference: '<b></b>' })).toThrow(
        BadRequestException,
      );
    });
  });

  describe('validation guards for direct callers', () => {
    it('rejects an entirely missing dto', () => {
      expect(() => service.create(undefined as unknown as CreatePaymentDto)).toThrow(
        new BadRequestException('amount is required'),
      );
    });

    it('rejects a null amount', () => {
      expect(() =>
        service.create({
          amount: null as unknown as number,
          currency: 'USD',
          reference: 'ref-null-amount',
        }),
      ).toThrow('amount is required');
    });

    it('rejects a negative amount with the same guard as zero', () => {
      expect(() =>
        service.create({ amount: -1, currency: 'USD', reference: 'ref-negative' }),
      ).toThrow(new BadRequestException('amount must be greater than zero'));
    });

    it('rejects a missing reference after sanitization', () => {
      expect(() => service.create({ amount: 10, currency: 'USD' } as CreatePaymentDto)).toThrow(
        new BadRequestException('reference is required'),
      );
    });
  });

  describe('payment intent lifecycle and idempotent handling', () => {
    it('creates a completed intent with a persisted timestamp and stable fields', () => {
      const payment = service.create({ amount: 2500, currency: 'NGN', reference: 'invoice-42' });

      expect(payment).toEqual(
        expect.objectContaining({
          amount: 2500,
          currency: 'NGN',
          reference: 'invoice-42',
          status: 'completed',
        }),
      );
      expect(Number.isNaN(Date.parse(payment.createdAt))).toBe(false);
      expect(payment.id).toMatch(/^[0-9a-f-]{36}$/i);
    });

    it('issues a distinct id for each successful intent', () => {
      const first = service.create({ amount: 10, currency: 'USD', reference: 'intent-1' });
      const second = service.create({ amount: 20, currency: 'EUR', reference: 'intent-2' });

      expect(first.id).not.toBe(second.id);
    });

    it('treats a repeated reference as an idempotent replay and stores no second payment', () => {
      const original = service.create({ amount: 100, currency: 'USD', reference: '  replay-me  ' });
      const before = service.findAll().length;

      expect(() =>
        service.create({ amount: 100, currency: 'USD', reference: 'replay-me' }),
      ).toThrow('payment with reference "replay-me" already exists');
      expect(service.findAll()).toHaveLength(before);
      expect(service.findOne(original.id)).toEqual(original);
    });

    it('reports all created payments via findAll and starts empty', () => {
      expect(service.findAll()).toEqual([]);

      const first = service.create({ amount: 10, currency: 'GBP', reference: 'list-1' });
      const second = service.create({ amount: 20, currency: 'GBP', reference: 'list-2' });

      expect(service.findAll()).toEqual([first, second]);
    });

    it('throws NotFound with a useful message for an unknown payment id', () => {
      expect(() => service.findOne('does-not-exist')).toThrow(
        new NotFoundException('payment does-not-exist not found'),
      );
    });
  });
});
