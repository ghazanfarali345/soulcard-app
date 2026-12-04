import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { UsersService } from '../../users/users.service';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { AdminManagerGuard } from '../../auth/guards/admin-manager.guard';
import { SuperAdminGuard } from '../../auth/guards/super-admin.guard';
import { CreateSubAdminDto } from '../dto/create-sub-admin.dto';
import { UpdateAdminStatusDto } from '../dto/update-admin-status.dto';

@ApiTags('Admin - Admins')
@ApiBearerAuth('access-token')
@Controller('admin/admins')
export class AdminsController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @UseGuards(JwtGuard, AdminManagerGuard)
  @ApiOperation({ summary: 'List admin accounts (super admin / admin)' })
  @ApiResponse({ status: 200, description: 'List of admin accounts' })
  async list() {
    const admins = await this.usersService.findAllAdmins();
    return { success: true, data: admins };
  }

  @Post()
  @UseGuards(JwtGuard, AdminManagerGuard)
  @ApiOperation({ summary: 'Create a new sub admin with full portal access' })
  @ApiBody({ type: CreateSubAdminDto })
  @ApiResponse({ status: 201, description: 'Sub admin created' })
  async create(@Body() body: CreateSubAdminDto) {
    const admin = await this.usersService.createSubAdmin(body);
    return { success: true, data: admin, message: 'Sub admin created' };
  }

  @Patch(':id/status')
  @UseGuards(JwtGuard, SuperAdminGuard)
  @ApiOperation({ summary: 'Activate or deactivate a sub admin (super admin)' })
  @ApiBody({ type: UpdateAdminStatusDto })
  @ApiResponse({ status: 200, description: 'Admin status updated' })
  async updateStatus(
    @Param('id') id: string,
    @Body() body: UpdateAdminStatusDto,
  ) {
    const admin = await this.usersService.updateAdminStatus(id, body.status);
    return {
      success: true,
      data: admin,
      message:
        body.status === 'active'
          ? 'Sub admin activated'
          : 'Sub admin deactivated',
    };
  }
}
