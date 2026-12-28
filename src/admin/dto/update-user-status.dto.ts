import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class UpdateUserStatusDto {
  @ApiProperty({
    enum: ['ACTIVE', 'SUSPENDED', 'RESTRICTED'],
    example: 'ACTIVE',
  })
  @IsIn(['ACTIVE', 'SUSPENDED', 'RESTRICTED'])
  status!: 'ACTIVE' | 'SUSPENDED' | 'RESTRICTED';
}
