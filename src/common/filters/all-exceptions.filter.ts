import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { I18nService, SupportedLanguage } from '../../i18n/i18n.service';
import {
  buildErrorResponse,
  ErrorCode,
  extractTraceId,
  statusCodeToErrorCode,
} from '../contracts/error-response';
import {
  devOnlyStack,
  FilterRequest,
  resolveRequestLanguage,
  resolveRequestPath,
  translateLabelIfKey,
} from './filter-utils';

interface PreFormattedErrorShape {
  statusCode?: unknown;
  code?: unknown;
  message?: unknown;
  details?: unknown;
  errors?: unknown;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(private readonly i18n: I18nService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<FilterRequest>();

    const language = resolveRequestLanguage(this.i18n, request);
    const path = resolveRequestPath(request);
    const traceId = extractTraceId(request);

    if (exception instanceof HttpException) {
      this.handleHttpException(exception, response, { language, path, traceId });
      return;
    }

    if (this.isPreFormattedError(exception)) {
      this.handlePreFormattedError(exception, response, { language, path, traceId });
      return;
    }

    const fallback = this.i18n.tFor('common.unexpected_error', language);
    const internalFallback = this.i18n.tFor('common.internal_server_error', language);
    const rawMessage =
      exception instanceof Error ? exception.message || fallback : internalFallback;

    // Redact raw internal error messages in production to prevent leaking SQL/system internals.
    const safeMessage = process.env.NODE_ENV === 'production' ? internalFallback : rawMessage;

    this.logger.error(
      `Uncaught Exception: ${rawMessage} - ${path}`,
      exception instanceof Error ? exception.stack : 'No stack trace available',
    );

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json(
      buildErrorResponse({
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        message: safeMessage,
        traceId,
        path,
        language,
        legacy: {
          stack: devOnlyStack(exception),
        },
      }),
    );
  }

  private handleHttpException(
    exception: HttpException,
    response: Response,
    meta: { language: SupportedLanguage; path: string; traceId: string | null },
  ): void {
    const status = exception.getStatus();
    const exceptionResponse = exception.getResponse();
    const fallback = this.i18n.tFor(`http.${status}`, meta.language);

    let message: string;
    let details: unknown;
    let code: ErrorCode | undefined;

    if (typeof exceptionResponse === 'string') {
      message = translateLabelIfKey(this.i18n, exceptionResponse, meta.language);
    } else {
      const obj = (exceptionResponse ?? {}) as Record<string, unknown>;
      const rawMessage = obj.message ?? fallback;
      details = obj.details ?? obj.errors;
      code = typeof obj.code === 'string' ? (obj.code as ErrorCode) : undefined;
      message = Array.isArray(rawMessage)
        ? rawMessage
            .map((entry) => translateLabelIfKey(this.i18n, String(entry), meta.language))
            .join('; ')
        : translateLabelIfKey(this.i18n, String(rawMessage), meta.language);
    }

    this.logger.error(
      `Uncaught Exception: ${message} - ${meta.path}`,
      exception.stack ?? 'No stack trace available',
    );

    response.status(status).json(
      buildErrorResponse({
        statusCode: status,
        code,
        message,
        details,
        traceId: meta.traceId,
        path: meta.path,
        language: meta.language,
        legacy: {
          errors: details,
          stack: devOnlyStack(exception),
        },
      }),
    );
  }

  private handlePreFormattedError(
    exception: PreFormattedErrorShape & { statusCode: number },
    response: Response,
    meta: { language: SupportedLanguage; path: string; traceId: string | null },
  ): void {
    const status = exception.statusCode;
    const fallback = this.i18n.tFor(`http.${status}`, meta.language);
    const rawMessage = exception.message ?? fallback;
    const message = Array.isArray(rawMessage)
      ? rawMessage
          .map((entry) => translateLabelIfKey(this.i18n, String(entry), meta.language))
          .join('; ')
      : translateLabelIfKey(this.i18n, String(rawMessage), meta.language);
    const details = exception.details ?? exception.errors;
    const code =
      typeof exception.code === 'string'
        ? (exception.code as ErrorCode)
        : statusCodeToErrorCode(status);

    this.logger.error(`Uncaught Exception: ${message} - ${meta.path}`, 'Pre-formatted error');

    response.status(status).json(
      buildErrorResponse({
        statusCode: status,
        code,
        message,
        details,
        traceId: meta.traceId,
        path: meta.path,
        language: meta.language,
        legacy: {
          errors: details,
        },
      }),
    );
  }

  private isPreFormattedError(
    value: unknown,
  ): value is PreFormattedErrorShape & { statusCode: number } {
    return (
      typeof value === 'object' &&
      value !== null &&
      !(value instanceof Error) &&
      typeof (value as PreFormattedErrorShape).statusCode === 'number'
    );
  }
}
