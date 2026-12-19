import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { PrismaService } from '../database/prisma.service';
import { getCurrentRequestId } from '../common/request-id.middleware';

function resolveRequestId(request: Record<string, unknown>): string {
  const headers = (request.headers ?? {}) as Record<string, unknown>;
  const header = headers['x-request-id'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  if (Array.isArray(header) && typeof header[0] === 'string' && header[0].trim()) {
    return header[0].trim();
  }
  const contextual = getCurrentRequestId();
  if (contextual) return contextual;
  return typeof request.id === 'string' && request.id ? request.id : 'unknown';
}

@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest();
    const user = request.authUser;
    const ip =
      request.headers['x-forwarded-for']?.split(',')[0].trim() ||
      request.ip ||
      request.socket?.remoteAddress ||
      'unknown';
    const method = request.method;
    const path = request.route?.path || request.url;
    const requestId = resolveRequestId(request);
    const params = (request.params ?? {}) as Record<string, unknown>;
    const targetId = typeof params.id === 'string' && params.id ? params.id : undefined;
    const target = request.originalUrl || request.url || path;

    return next.handle().pipe(
      tap(() => {
        if (!user?.sub) return;
        this.prisma.activityLog
          .create({
            data: {
              userId: user.sub,
              action: `ADMIN_${method}_${path.replace(/\//g, '_').toUpperCase()}`,
              entityType: 'ADMIN',
              entityId: targetId,
              description: `Admin action: ${method} ${path}`,
              ipAddress: ip,
              userAgent: request.headers['user-agent'],
              metadata: {
                method,
                path,
                target,
                requestId,
                ...(targetId ? { targetId } : {}),
              },
            },
          })
          .catch(() => {
            // Non-blocking: audit log failure should not affect the response
          });
      }),
    );
  }
}
