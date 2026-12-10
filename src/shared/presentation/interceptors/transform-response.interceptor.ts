import { CallHandler, ExecutionContext, Injectable, NestInterceptor, StreamableFile } from '@nestjs/common';
import { Observable, map } from 'rxjs';

export interface ApiEnvelope<T> {
  data: T;
  timestamp: string;
}

/** Envelope padronizado { data, timestamp }. Ficheiros (StreamableFile) passam sem envelope. */
@Injectable()
export class TransformResponseInterceptor<T> implements NestInterceptor<T, ApiEnvelope<T> | T> {
  intercept(_context: ExecutionContext, next: CallHandler<T>): Observable<ApiEnvelope<T> | T> {
    return next.handle().pipe(
      map((data) => (data instanceof StreamableFile ? data : { data, timestamp: new Date().toISOString() })),
    );
  }
}
