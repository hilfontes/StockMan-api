import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { AuthContext } from '@/shared/domain/auth-context';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthContext }>();
    const start = Date.now();
    const label = () => `${req.method} ${req.originalUrl} ${Date.now() - start}ms user=${req.user?.userId ?? 'anonymous'}`;
    return next.handle().pipe(
      tap({
        next: () => this.logger.log(label()),
        error: (err: unknown) => this.logger.warn(`${label()} ERROR ${err instanceof Error ? err.message : String(err)}`),
      }),
    );
  }
}
