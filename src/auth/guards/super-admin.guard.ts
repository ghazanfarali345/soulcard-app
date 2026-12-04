import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { UsersService } from '../../users/users.service';

@Injectable()
export class SuperAdminGuard implements CanActivate {
  constructor(private readonly usersService: UsersService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user || !user.userId) {
      throw new ForbiddenException('Super admin access required');
    }

    const dbUser = await this.usersService.findById(user.userId);

    if (!dbUser || !dbUser.isAdmin || dbUser.isActive === false) {
      throw new ForbiddenException('Super admin access required');
    }

    const role = this.usersService.getEffectiveAdminRole(dbUser);

    if (role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Super admin access required');
    }

    request.adminUser = dbUser;

    return true;
  }
}
