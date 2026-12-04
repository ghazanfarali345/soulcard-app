import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

export class UpdateAdminStatusDto {
  @ApiProperty({ description: 'Admin status to set', example: 'inactive' })
  @IsIn(['active', 'inactive'])
  status: 'active' | 'inactive';
}
