import { ExceptionFilter, Catch, ArgumentsHost, HttpException, Logger } from '@nestjs/common';
import { Response } from 'express';
import { I18nService, SupportedLanguage } from '../../i18n/i18n.service';
import { buildErrorResponse, ErrorCode, extractTraceId } from '../contracts/error-response';
import {
  devOnlyStack,
  FilterRequest,
  resolveRequestLanguage,
  resolveRequestPath,
  translateLabelIfKey,
} from './filter-utils';

type ExceptionResponseObject = {
  message?: unknown;
  error?: string;
  code?: ErrorCode;
  details?: unknown;
  errors?: Record<string, unknown> | unknown[];
};

@Catch(HttpException)
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  constructor(private readonly i18n: I18nService) {}

  catch(exception: HttpException, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<FilterRequest>();

    const status = exception.getStatus();
    const exceptionResponse = exception.getResponse();
    const path = resolveRequestPath(request);

    const language = resolveRequestLanguage(this.i18n, request);
    const fallbackMessage = this.i18n.tFor(`http.${status}`, language);
    const { message, details, code } = this.extract(exceptionResponse, fallbackMessage, language);

    this.logger.error(
      `HTTP Exception: ${status} - ${message} - ${path} - Stack: ${exception.stack}`,
    );

    response.status(status).json(
      buildErrorResponse({
        statusCode: status,
        code,
        message,
        details,
        traceId: extractTraceId(request),
        path,
        language,
        legacy: {
          // Legacy alias kept for existing consumers.
          errors: details,
          stack: devOnlyStack(exception),
        },
      }),
    );
  }

  private extract(
    exceptionResponse: string | ExceptionResponseObject,
    fallback: string,
    language: SupportedLanguage,
  ): { message: string; details: unknown; code?: ErrorCode } {
    if (typeof exceptionResponse === 'string') {
      return {
        message: translateLabelIfKey(this.i18n, exceptionResponse, language),
        details: undefined,
      };
    }

    const rawMessage = exceptionResponse.message ?? fallback;
    const details = exceptionResponse.details ?? exceptionResponse.errors;
    const code = typeof exceptionResponse.code === 'string' ? exceptionResponse.code : undefined;

    let translated: string;
    if (Array.isArray(rawMessage)) {
      translated = rawMessage
        .map((entry) => translateLabelIfKey(this.i18n, String(entry), language))
        .join('; ');
    } else {
      translated = translateLabelIfKey(this.i18n, String(rawMessage), language);
    }

    return { message: translated, details, code };
  }
}
