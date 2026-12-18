import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ActivityLogService } from './activity-log.service';
import { GetActivityLogsDto } from './dto/activity-log.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthUserPayload } from '../auth/types/auth-user.type';
import { UserRole } from '../types/prisma.types';

@UseGuards(JwtAuthGuard)
@Controller('users/activity-logs')
export class ActivityLogController {
  constructor(private readonly activityLogService: ActivityLogService) {}

  @Get()
  getActivityLogs(@CurrentUser() user: AuthUserPayload, @Query() filters: GetActivityLogsDto) {
    return this.activityLogService.findByUserId(user.sub, filters);
  }
}

// Admin controller for viewing all activity logs
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/activity-logs')
export class AdminActivityLogController {
  constructor(private readonly activityLogService: ActivityLogService) {}

  @Get()
  getAllActivityLogs(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('userId') userId?: string,
    @Query('action') action?: string,
    @Query('entityType') entityType?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.activityLogService.findAllForAdmin(
      page ? parseInt(page) : 1,
      limit ? parseInt(limit) : 20,
      { userId, action, entityType, startDate, endDate },
    );
  }
}
