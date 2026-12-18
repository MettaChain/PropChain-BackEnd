import { ExceptionFilter, Catch, ArgumentsHost, BadRequestException, Logger } from '@nestjs/common';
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

export interface StandardizedValidationError {
  field: string;
  message: string;
  code: string;
  constraints?: Record<string, string>;
}

type BadRequestResponseObject = {
  message?: unknown;
  code?: ErrorCode;
  details?: unknown;
  errors?: unknown;
};

/**
 * Catches `BadRequestException` (HTTP 400) errors and transforms them into the
 * canonical error envelope (`ErrorResponse`).
 */
@Catch(BadRequestException)
export class ValidationExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ValidationExceptionFilter.name);

  constructor(private readonly i18n: I18nService) {}

  catch(exception: BadRequestException, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<FilterRequest>();

    const status = exception.getStatus();
    const exceptionResponse = exception.getResponse();
    const language = resolveRequestLanguage(this.i18n, request);
    const traceId = extractTraceId(request);
    const path = resolveRequestPath(request);

    let details: unknown;
    let message: string;
    let code: ErrorCode;

    if (this.isValidationErrorResponse(exceptionResponse)) {
      const rawErrors = exceptionResponse.message;
      details = this.standardize(rawErrors, language);
      message = this.i18n.tFor('common.validation_failed', language);
      code = 'VALIDATION_ERROR';
    } else if (typeof exceptionResponse === 'string') {
      message = translateLabelIfKey(this.i18n, exceptionResponse, language);
      code = statusCodeToErrorCode(status);
    } else {
      const obj = (exceptionResponse ?? {}) as BadRequestResponseObject;
      const fallback = this.i18n.tFor(`http.${status}`, language);
      const rawMessage = obj.message ?? fallback;
      message = translateLabelIfKey(this.i18n, String(rawMessage), language);
      details = obj.details ?? obj.errors;
      code = typeof obj.code === 'string' ? obj.code : statusCodeToErrorCode(status);
    }

    const envelope = buildErrorResponse({
      statusCode: status,
      code,
      message,
      details,
      traceId,
      path,
      language,
      legacy: {
        // Legacy alias kept for existing consumers; `errors` mirrors `details`.
        errors: details,
        stack: devOnlyStack(exception),
      },
    });

    this.logger.error(`Validation Exception: ${status} - ${message} - ${path}`);

    response.status(status).json(envelope);
  }

  private standardize(
    rawMessages: string[],
    language: SupportedLanguage,
  ): StandardizedValidationError[] {
    return rawMessages.map((raw) => {
      const parsed = this.parseValidationMessage(String(raw));
      return {
        field: parsed.field,
        message: translateLabelIfKey(this.i18n, parsed.message, language),
        code: parsed.code,
        constraints: parsed.constraints,
      };
    });
  }

  private parseValidationMessage(raw: string): {
    field: string;
    code: string;
    message: string;
    constraints?: Record<string, string>;
  } {
    const parts = raw.split(' ');
    const field = parts[0] || 'unknown';
    const code = this.inferCode(raw);

    return {
      field,
      code,
      message: raw,
      constraints: { [code.toLowerCase()]: raw },
    };
  }

  private inferCode(message: string): string {
    const lower = message.toLowerCase();
    if (lower.includes('must be a valid email') || lower.includes('must be an email'))
      return 'IS_EMAIL';
    if (lower.includes('must be longer') || lower.includes('must be at least')) return 'MIN_LENGTH';
    if (lower.includes('must be shorter') || lower.includes('must be at most')) return 'MAX_LENGTH';
    if (lower.includes('should not be empty') || lower.includes('must not be empty'))
      return 'IS_NOT_EMPTY';
    if (lower.includes('must be a string')) return 'IS_STRING';
    if (lower.includes('must be a number')) return 'IS_NUMBER';
    if (lower.includes('must be a boolean')) return 'IS_BOOLEAN';
    if (lower.includes('must be an array')) return 'IS_ARRAY';
    if (lower.includes('must be an object')) return 'IS_OBJECT';
    if (lower.includes('must be a date')) return 'IS_DATE';
    if (lower.includes('must be a valid uuid')) return 'IS_UUID';
    if (lower.includes('must be a valid url')) return 'IS_URL';
    if (lower.includes('must match')) return 'MATCHES';
    if (lower.includes('must be one of')) return 'IS_IN';
    if (lower.includes('must be a valid enum')) return 'IS_ENUM';
    if (lower.includes('must be a positive')) return 'IS_POSITIVE';
    if (lower.includes('must be a negative')) return 'IS_NEGATIVE';
    if (lower.includes('must be an integer')) return 'IS_INT';
    if (lower.includes('must be less than') || lower.includes('must be smaller')) return 'MAX';
    if (lower.includes('must be greater than') || lower.includes('must be larger')) return 'MIN';
    if (lower.includes('must not contain')) return 'NOT_CONTAINS';
    if (lower.includes('must contain')) return 'CONTAINS';
    if (lower.includes('must be defined')) return 'IS_DEFINED';
    if (lower.includes('should not exist') || lower.includes('must not exist')) return 'NOT_EXISTS';
    if (lower.includes('must be a valid phone')) return 'IS_PHONE_NUMBER';
    if (lower.includes('must be a valid postal')) return 'IS_POSTAL_CODE';
    if (lower.includes('must be a valid credit card')) return 'IS_CREDIT_CARD';
    if (lower.includes('must be a valid hex color')) return 'IS_HEX_COLOR';
    if (lower.includes('must be a valid ip')) return 'IS_IP';
    if (lower.includes('must be a valid json')) return 'IS_JSON';
    if (lower.includes('must be a valid jwt')) return 'IS_JWT';
    if (lower.includes('must be a valid locale')) return 'IS_LOCALE';
    if (lower.includes('must be lowercase')) return 'IS_LOWERCASE';
    if (lower.includes('must be uppercase')) return 'IS_UPPERCASE';
    if (lower.includes('must be a valid mime type')) return 'IS_MIME_TYPE';
    if (lower.includes('must be alphanumeric')) return 'IS_ALPHANUMERIC';
    if (lower.includes('must be alpha')) return 'IS_ALPHA';
    if (lower.includes('must be a valid base64')) return 'IS_BASE64';

    return 'VALIDATION_ERROR';
  }

  private isValidationErrorResponse(
    exceptionResponse: string | object,
  ): exceptionResponse is { message: string[] } {
    return (
      typeof exceptionResponse === 'object' &&
      exceptionResponse !== null &&
      'message' in exceptionResponse &&
      Array.isArray((exceptionResponse as { message: unknown }).message)
    );
  }
}
