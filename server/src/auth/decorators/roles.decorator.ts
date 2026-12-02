import { SetMetadata } from '@nestjs/common';
import { GlobalRole } from '../../database/entities';

export const ROLES_KEY = 'roles';
export const Roles = (...roles: (GlobalRole | string)[]) => SetMetadata(ROLES_KEY, roles);
