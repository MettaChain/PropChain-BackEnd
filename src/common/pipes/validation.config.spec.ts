import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsOptional, IsString, ValidateNested } from 'class-validator';
import {
  createStrictValidationPipe,
  flattenValidationErrors,
  STRICT_VALIDATION_PIPE_OPTIONS,
} from './validation.config';

class NestedItemDto {
  @IsString()
  label!: string;
}

class ParentRequestDto {
  @IsString()
  name!: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => NestedItemDto)
  nested?: NestedItemDto;
}

describe('Strict ValidationPipe configuration (#1718)', () => {
  it('enforces strict whitelist, unknown-field rejection, and error redaction defaults', () => {
    expect(STRICT_VALIDATION_PIPE_OPTIONS.whitelist).toBe(true);
    expect(STRICT_VALIDATION_PIPE_OPTIONS.forbidNonWhitelisted).toBe(true);
    expect(STRICT_VALIDATION_PIPE_OPTIONS.forbidUnknownValues).toBe(true);
    expect(STRICT_VALIDATION_PIPE_OPTIONS.transform).toBe(true);
    expect(STRICT_VALIDATION_PIPE_OPTIONS.validationError).toEqual({
      target: false,
      value: false,
    });
  });

  it('accepts valid payloads and transforms them to DTO instances', async () => {
    const pipe = createStrictValidationPipe();
    const result = (await pipe.transform(
      { name: 'PropChain', nested: { label: 'verified' } },
      { type: 'body', metatype: ParentRequestDto },
    )) as ParentRequestDto;

    expect(result).toBeInstanceOf(ParentRequestDto);
    expect(result.name).toBe('PropChain');
    expect(result.nested).toBeInstanceOf(NestedItemDto);
    expect(result.nested?.label).toBe('verified');
  });

  it('rejects unknown top-level fields', async () => {
    const pipe = createStrictValidationPipe();

    await expect(
      pipe.transform(
        { name: 'PropChain', unexpectedField: 'injected' },
        { type: 'body', metatype: ParentRequestDto },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects unknown nested fields and surfaces nested errors via flattenValidationErrors', async () => {
    const pipe = createStrictValidationPipe({
      exceptionFactory: (errors) => new BadRequestException(flattenValidationErrors(errors)),
    });

    try {
      await pipe.transform(
        { name: 'PropChain', nested: { label: 'ok', extraNested: 'bad' } },
        { type: 'body', metatype: ParentRequestDto },
      );
      fail('Expected BadRequestException for unknown nested field');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      const response = (error as BadRequestException).getResponse() as { message: string[] };
      expect(response.message).toEqual(
        expect.arrayContaining([expect.stringContaining('nested.property extraNested')]),
      );
    }
  });
});
