import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { CreatePaymentDto } from './dto/payment.dto';
import { sanitizeIdentifier, sanitizeText } from './sanitize.util';

export interface Payment {
  id: string;
  amount: number;
  currency: string;
  reference: string;
  status: 'pending' | 'completed';
  createdAt: string;
}

/**
 * Minimal in-memory Payment API. The focus here is clear, explicit error
 * handling: callers get a 400 for bad input and a 404 for a missing payment
 * rather than an opaque 500.
 */
@Injectable()
interface IdempotencyRecord {
  fingerprint: string;
  paymentId: string;
}

export class PaymentService {
  private readonly payments = new Map<string, Payment>();
  private readonly idempotencyKeys = new Map<string, IdempotencyRecord>();

  create(dto: CreatePaymentDto, idempotencyKey?: string): Payment {
    // Defensive guards so the service is safe to call directly (e.g. from
    // another module or a unit test) and not only behind the ValidationPipe.
    if (!dto || dto.amount === undefined || dto.amount === null) {
      throw new BadRequestException('amount is required');
    }
    if (dto.amount <= 0) {
      throw new BadRequestException('amount must be greater than zero');
    }

    // Sanitize free-text/identifier input here as well, so a direct caller that
    // bypasses the DTO transforms cannot persist padded or tag-wrapped values.
    const currency = sanitizeIdentifier(dto.currency) as string;
    const reference = sanitizeText(dto.reference) as string;

    if (!reference) {
      throw new BadRequestException('reference is required');
    }

    // Retries from payment webhooks/callbacks may resend the same request.
    // A repeated Idempotency-Key returns the original payment instead of
    // creating a second one, while a different payload with the same key is
    // rejected so a key cannot be silently reused for another charge.
    const key = idempotencyKey?.trim();
    const fingerprint = `${dto.amount}|${currency}|${reference}`;
    if (key) {
      const existing = this.idempotencyKeys.get(key);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new BadRequestException(
            `Idempotency key "${key}" was already used with different payment details`,
          );
        }
        return this.findOne(existing.paymentId);
      }
    }

    const duplicate = [...this.payments.values()].find(
      (payment) => payment.reference === reference,
    );
    if (duplicate) {
      throw new BadRequestException(`payment with reference "${reference}" already exists`);
    }

    const payment: Payment = {
      id: randomUUID(),
      amount: dto.amount,
      currency,
      reference,
      status: 'completed',
      createdAt: new Date().toISOString(),
    };
    this.payments.set(payment.id, payment);
    if (key) {
      this.idempotencyKeys.set(key, { fingerprint, paymentId: payment.id });
    }
    return payment;
  }

  findOne(id: string): Payment {
    const payment = this.payments.get(id);
    if (!payment) {
      throw new NotFoundException(`payment ${id} not found`);
    }
    return payment;
  }

  findAll(): Payment[] {
    return [...this.payments.values()];
  }
}
