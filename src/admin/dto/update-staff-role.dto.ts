import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class UpdateStaffRoleDto {
  @ApiProperty({
    enum: ['ADMIN', 'CREDINET_ADMIN', 'EXEC_ADMIN', 'SUPER_ADMIN'],
    example: 'CREDINET_ADMIN',
  })
  @IsIn(['ADMIN', 'CREDINET_ADMIN', 'EXEC_ADMIN', 'SUPER_ADMIN'])
  role!: 'ADMIN' | 'CREDINET_ADMIN' | 'EXEC_ADMIN' | 'SUPER_ADMIN';
}
