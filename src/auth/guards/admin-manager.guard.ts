import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { UsersService } from '../../users/users.service';

/**
 * Allows SUPER_ADMIN and ADMIN accounts to manage sub admins.
 * SUB_ADMIN accounts have full access to the portal but cannot
 * list or create other admins.
 */
@Injectable()
export class AdminManagerGuard implements CanActivate {
  constructor(private readonly usersService: UsersService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user || !user.userId) {
      throw new ForbiddenException('Admin management access required');
    }

    const dbUser = await this.usersService.findById(user.userId);

    if (!dbUser || !dbUser.isAdmin || dbUser.isActive === false) {
      throw new ForbiddenException('Admin management access required');
    }

    const role = this.usersService.getEffectiveAdminRole(dbUser);

    if (role !== 'SUPER_ADMIN' && role !== 'ADMIN') {
      throw new ForbiddenException('Admin management access required');
    }

    request.adminUser = dbUser;

    return true;
  }
}
