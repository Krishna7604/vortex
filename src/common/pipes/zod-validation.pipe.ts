import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

// Validates + transforms a request body/param with a zod schema.
// Usage: @Body(new ZodValidationPipe(schema)) body: z.output<typeof schema>
@Injectable()
export class ZodValidationPipe<T extends ZodType> implements PipeTransform<unknown, unknown> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): unknown {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      message: result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`),
    });
  }
}
