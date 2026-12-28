import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString } from 'class-validator';

export class LoginDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'Email or phone number',
  })
  @IsString()
  emailOrPhone!: string;

  @ApiProperty({ example: 'StrongPass1!' })
  @IsString()
  password!: string;

  @ApiProperty({
    type: 'boolean',
    required: false,
    example: true,
    default: true,
    description:
      'Remember me preference. Defaults to true when omitted; send false to persist false.',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    if (value === true || value === 'true' || value === 1 || value === '1') {
      return true;
    }
    if (value === false || value === 'false' || value === 0 || value === '0') {
      return false;
    }
    return value;
  })
  @IsBoolean()
  rememberMe?: boolean;
}
