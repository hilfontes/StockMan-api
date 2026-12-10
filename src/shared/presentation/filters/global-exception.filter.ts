import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { DomainError } from '@/shared/domain/errors/domain.error';

interface ProblemDetail {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  code?: string;
  errors?: Record<string, string[]>;
  details?: unknown;
}

const STATUS_SLUGS: Record<number, string> = {
  400: 'bad-request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not-found',
  409: 'conflict',
  413: 'payload-too-large',
  422: 'unprocessable-entity',
  429: 'too-many-requests',
  500: 'internal-server-error',
};

/** Respostas de erro no formato RFC 7807 (spec-backend-nest/references/error-handling.md). */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);
  private readonly baseUrl = process.env.API_DOCS_URL ?? 'https://stockman.local/errors';

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const problem = this.build(exception, request.url);

    if (problem.status >= 500) {
      this.logger.error(
        `${request.method} ${request.url}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }
    response.status(problem.status).type('application/problem+json').json(problem);
  }

  private build(exception: unknown, instance: string): ProblemDetail {
    if (exception instanceof DomainError) {
      return {
        type: `${this.baseUrl}/${exception.code.toLowerCase().replace(/_/g, '-')}`,
        title: exception.code.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()),
        status: exception.statusHint,
        detail: exception.message,
        code: exception.code,
        instance,
        ...(exception.details !== undefined ? { details: exception.details } : {}),
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const messages = typeof body === 'object' && body !== null && 'message' in body
        ? (body as { message: unknown }).message
        : exception.message;
      const isValidation = Array.isArray(messages);
      return {
        type: `${this.baseUrl}/${STATUS_SLUGS[status] ?? 'error'}`,
        title: isValidation ? 'Validation Failed' : exception.name.replace(/Exception$/, ''),
        status: isValidation ? HttpStatus.UNPROCESSABLE_ENTITY : status,
        detail: isValidation ? 'Os dados enviados não são válidos' : String(messages),
        instance,
        ...(isValidation ? { errors: groupValidationMessages(messages as string[]) } : {}),
      };
    }

    // Rede de segurança — os repositórios devem traduzir estes erros na origem.
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        return { type: `${this.baseUrl}/conflict`, title: 'Conflict', status: 409, detail: 'Já existe um registo com estes dados', instance };
      }
      if (exception.code === 'P2025') {
        return { type: `${this.baseUrl}/not-found`, title: 'Not Found', status: 404, detail: 'Registo não encontrado', instance };
      }
    }

    return {
      type: `${this.baseUrl}/internal-server-error`,
      title: 'Internal Server Error',
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      detail: 'Ocorreu um erro inesperado. Tente novamente ou contacte o suporte.',
      instance,
    };
  }
}

function groupValidationMessages(messages: string[]): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const msg of messages) {
    const field = msg.split(' ')[0] ?? 'general';
    errors[field] = [...(errors[field] ?? []), msg];
  }
  return errors;
}
