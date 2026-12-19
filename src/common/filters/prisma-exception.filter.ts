import { ExceptionFilter, Catch, ArgumentsHost, HttpStatus, Logger } from '@nestjs/common';
import { Response } from 'express';
import { Prisma } from '@prisma/client';
import { I18nService, SupportedLanguage } from '../../i18n/i18n.service';
import { buildErrorResponse, extractTraceId } from '../contracts/error-response';
import { getCurrentRequestId } from '../request-id.middleware';
import {
  devOnlyStack,
  FilterRequest,
  resolveRequestLanguage,
  resolveRequestPath,
} from './filter-utils';

type LocalisedLabel = { status: HttpStatus; message: string; errors?: Record<string, string> };

@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PrismaExceptionFilter.name);

  constructor(private readonly i18n: I18nService) {}

  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<FilterRequest>();

    const language = resolveRequestLanguage(this.i18n, request);
    const local = this.localise(exception, language);
    const status = local?.status ?? HttpStatus.INTERNAL_SERVER_ERROR;
    const path = resolveRequestPath(request);
    const requestId = extractTraceId(request) ?? getCurrentRequestId() ?? 'unknown';

    // Log only safe metadata. The raw exception message, meta payload and stack
    // can contain query values or user data, so they are never logged here.
    const metadata = {
      requestId,
      prismaCode: exception.code,
      status,
      path,
      ...(this.safeTarget(exception) ? { target: this.safeTarget(exception) } : {}),
      ...(this.safeModel(exception) ? { model: this.safeModel(exception) } : {}),
    };

    if (!local) {
      this.logger.error(`Unhandled Prisma error: ${JSON.stringify(metadata)}`);
    } else {
      this.logger.error(`Prisma Exception: ${JSON.stringify(metadata)}`);
    }

    response.status(status).json(
      buildErrorResponse({
        statusCode: status,
        message: local?.message ?? this.i18n.tFor('common.internal_server_error', language),
        details: local?.errors,
        traceId: extractTraceId(request),
        path,
        language,
        legacy: {
          // Legacy aliases kept for existing consumers.
          errors: local?.errors,
          prismaCode: process.env.NODE_ENV === 'development' ? exception.code : undefined,
          stack: devOnlyStack(exception),
        },
      }),
    );
  }

  /** Returns a sanitized representation of the Prisma error target, if any. */
  private safeTarget(exception: Prisma.PrismaClientKnownRequestError): string | undefined {
    const meta = exception.meta as Record<string, unknown> | undefined;
    const raw = meta?.target;
    const value = Array.isArray(raw) ? raw.join(',') : typeof raw === 'string' ? raw : '';
    const cleaned = String(value)
      .replace(/[^A-Za-z0-9_.,]/g, '')
      .slice(0, 200);
    return cleaned || undefined;
  }

  /** Returns the Prisma model name when it is a plain identifier. */
  private safeModel(exception: Prisma.PrismaClientKnownRequestError): string | undefined {
    const meta = exception.meta as Record<string, unknown> | undefined;
    const raw = meta?.modelName;
    if (typeof raw !== 'string') return undefined;
    return /^[A-Za-z0-9_]{1,100}$/.test(raw) ? raw : undefined;
  }

  private localise(
    exception: Prisma.PrismaClientKnownRequestError,
    language: SupportedLanguage,
  ): LocalisedLabel | null {
    switch (exception.code) {
      case 'P2002': {
        const target = (exception.meta?.target as string[] | undefined)?.join(', ') || 'field';
        return {
          status: HttpStatus.CONFLICT,
          message: this.i18n.tFor('prisma.P2002', language, { field: target }),
          errors: { [target]: this.i18n.tFor('users.email_taken', language) },
        };
      }
      case 'P2025':
        return {
          status: HttpStatus.NOT_FOUND,
          message: this.i18n.tFor('prisma.P2025', language),
        };
      case 'P2003':
        return {
          status: HttpStatus.BAD_REQUEST,
          message: this.i18n.tFor('prisma.P2003', language),
        };
      case 'P2014':
        return {
          status: HttpStatus.BAD_REQUEST,
          message: this.i18n.tFor('prisma.P2014', language),
        };
      case 'P2000':
        return {
          status: HttpStatus.BAD_REQUEST,
          message: this.i18n.tFor('prisma.P2000', language),
        };
      case 'P2011':
        return {
          status: HttpStatus.BAD_REQUEST,
          message: this.i18n.tFor('prisma.P2011', language),
        };
      default:
        return null;
    }
  }
}
