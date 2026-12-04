import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';

/** Every error response has this shape. `error` is a stable machine-readable code. */
export interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

// Throw `new XxxException({ code: 'INPUT_MISSING', message: '...' })` to set
// the code; otherwise it's derived from the HTTP status (404 → NOT_FOUND).
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      const obj = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {};
      const body: ErrorBody = {
        statusCode: status,
        error: typeof obj.code === 'string' ? obj.code : (HttpStatus[status] ?? 'ERROR'),
        message:
          typeof payload === 'string'
            ? payload
            : typeof obj.message === 'string' || Array.isArray(obj.message)
              ? (obj.message as string | string[])
              : exception.message,
      };
      res.status(status).json(body);
      return;
    }

    // Unexpected: log the real error, return nothing internal to the caller.
    this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
    const body: ErrorBody = {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: 'INTERNAL_SERVER_ERROR',
      message: 'Internal server error',
    };
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json(body);
  }
}
