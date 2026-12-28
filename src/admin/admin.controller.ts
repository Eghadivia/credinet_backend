import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import { RolesGuard } from 'src/guard/role.guard';
import { Roles } from 'src/guard/roles.decorator';
import { AdminService } from './admin.service';
import { AdminPricingService } from './admin-pricing.service';
import { AdminProfitService } from './admin-profit.service';
import { AdminInvitationService } from './admin-invitation.service';
import {
  MARKUP_ADMIN_ROLES,
  OPERATIONAL_ADMIN_ROLES,
  PROFIT_ADMIN_ROLES,
} from './admin-roles';
import { CreateAdminInvitationDto } from './dto/create-admin-invitation.dto';
import { AcceptAdminInvitationDto } from './dto/accept-admin-invitation.dto';
import { UpdateUserStatusDto } from './dto/update-user-status.dto';
import {
  ServiceType,
  UserRole,
  UserStatus,
  TxStatus,
  TicketStatus,
} from '@prisma/client';
import type { Response } from 'express';
import { CreateStaffDto } from './dto/create-staff.dto';
import { UpdateStaffRoleDto } from './dto/update-staff-role.dto';
import { UpdateTicketStatusDto } from './dto/update-ticket-status.dto';
import { UpdateServiceConfigDto } from './dto/update-service-config.dto';
import { UpdateTransactionStatusDto } from './dto/update-transaction-status.dto';
import { CreateSupportTicketDto } from './dto/create-support-ticket.dto';
import { UpdatePricingMarkupDto } from './dto/update-pricing-markup.dto';
import { ProviderSettingsService } from 'src/integrations/provider-settings.service';
import { lagosDateParts } from 'src/time/lagos-time';
import { UpdateProviderSettingsDto } from './dto/update-provider-settings.dto';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

type AuthedRequest = {
  user: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    role: UserRole;
  };
};

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiTags('Admin')
@ApiBearerAuth('JWT-auth')
@ApiCookieAuth('accessToken')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly pricing: AdminPricingService,
    private readonly profit: AdminProfitService,
    private readonly providerSettings: ProviderSettingsService,
    private readonly invitations: AdminInvitationService,
  ) {}

  @Get('me')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Get admin profile' })
  getMe(@Req() req: AuthedRequest) {
    return this.admin.getAdminProfile(req.user);
  }

  @Get('dashboard')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Get admin dashboard stats' })
  getDashboard(@Req() req: AuthedRequest) {
    return this.admin.getDashboard(req.user.role);
  }

  @Get('search')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Global admin search' })
  @ApiQuery({ name: 'q', required: true, example: 'john' })
  globalSearch(@Req() req: AuthedRequest, @Query('q') q: string) {
    return this.admin.globalSearch(q, req.user.role);
  }

  @Get('notifications')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'List admin notifications' })
  getNotifications() {
    return this.admin.getNotifications();
  }

  @Get('analytics/weekly-activity')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({
    summary: 'Daily activity for the current Africa/Lagos week',
  })
  @ApiQuery({
    name: 'date',
    required: false,
    example: '2026-10-13',
    description:
      'Any calendar date in the week to load (YYYY-MM-DD, Africa/Lagos). Defaults to today.',
  })
  getWeeklyActivity(@Query('date') date?: string) {
    return this.admin.getWeeklyActivity(date);
  }

  @Get('analytics/monthly-revenue')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Monthly revenue analytics' })
  @ApiQuery({ name: 'year', required: false, example: 2026 })
  getMonthlyRevenue(@Query('year') year?: string) {
    return this.admin.getMonthlyRevenueAnalytics(
      this.resolveAnalyticsYear(year),
    );
  }

  @Get('analytics/transaction-volume')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Monthly transaction volume analytics' })
  @ApiQuery({ name: 'year', required: false, example: 2026 })
  getMonthlyVolume(@Query('year') year?: string) {
    return this.admin.getMonthlyTransactionVolume(
      this.resolveAnalyticsYear(year),
    );
  }

  private resolveAnalyticsYear(year?: string): number {
    const parsed = Number(year);
    if (Number.isInteger(parsed) && parsed >= 2000 && parsed <= 2100) {
      return parsed;
    }
    return lagosDateParts(new Date()).year;
  }

  @Get('profit/summary')
  @Roles(...PROFIT_ADMIN_ROLES)
  @ApiOperation({ summary: 'Realized markup profit summary' })
  getProfitSummary() {
    return this.profit.getSummary();
  }

  @Get('profit/history')
  @Roles(...PROFIT_ADMIN_ROLES)
  @ApiOperation({ summary: 'Realized profit transactions' })
  getProfitHistory(
    @Query('period') period?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('serviceType') serviceType?: string,
    @Query('provider') provider?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.profit.getHistory({
      period,
      from,
      to,
      serviceType,
      provider,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('profit/range')
  @Roles(...PROFIT_ADMIN_ROLES)
  @ApiOperation({ summary: 'Realized profit for a date range' })
  getProfitRange(
    @Query('period') period?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('serviceType') serviceType?: string,
    @Query('provider') provider?: string,
  ) {
    return this.profit.getRange({ period, from, to, serviceType, provider });
  }

  @Get('profit/grouped')
  @Roles(...PROFIT_ADMIN_ROLES)
  @ApiOperation({ summary: 'Realized profit grouped by day, month, or year' })
  @ApiQuery({
    name: 'groupBy',
    required: false,
    enum: ['day', 'month', 'year'],
  })
  getProfitGrouped(
    @Query('groupBy') groupBy?: string,
    @Query('period') period?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('serviceType') serviceType?: string,
    @Query('provider') provider?: string,
  ) {
    return this.profit.getGrouped({
      groupBy,
      period,
      from,
      to,
      serviceType,
      provider,
    });
  }

  @Get('profit/by-service')
  @Roles(...PROFIT_ADMIN_ROLES)
  @ApiOperation({ summary: 'Realized profit grouped by service' })
  getProfitByService(
    @Query('period') period?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('serviceType') serviceType?: string,
    @Query('provider') provider?: string,
  ) {
    return this.profit.getByService({
      period,
      from,
      to,
      serviceType,
      provider,
    });
  }

  @Get('profit/providers')
  @Roles(...PROFIT_ADMIN_ROLES)
  @ApiOperation({ summary: 'Providers that have realized profit transactions' })
  getProfitProviders(@Query('serviceType') serviceType?: string) {
    return this.profit.listProviders(serviceType);
  }

  @Get('transactions/export')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Export transactions as CSV' })
  @ApiQuery({ name: 'status', required: false, enum: TxStatus })
  @ApiQuery({ name: 'type', required: false, enum: ServiceType })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'from', required: false, example: '2026-01-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-12-31' })
  async exportTransactions(
    @Res() res: Response,
    @Query('status') status?: TxStatus,
    @Query('type') type?: ServiceType,
    @Query('search') search?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    await this.admin.exportTransactionsCsv(res, {
      status,
      type,
      search,
      from,
      to,
    });
  }

  @Get('transactions')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'List transactions' })
  @ApiQuery({ name: 'status', required: false, enum: TxStatus })
  @ApiQuery({ name: 'type', required: false, enum: ServiceType })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'page', required: false, example: '1' })
  @ApiQuery({ name: 'limit', required: false, example: '20' })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  listTransactions(
    @Query('status') status?: TxStatus,
    @Query('type') type?: ServiceType,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.admin.listTransactions({
      status,
      type,
      search,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      from,
      to,
    });
  }

  @Get('transactions/:id')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Get transaction by ID' })
  @ApiParam({ name: 'id' })
  getTransaction(@Param('id') id: string) {
    return this.admin.getTransactionById(id);
  }

  @Patch('transactions/:id/status')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Update transaction status' })
  @ApiParam({ name: 'id' })
  @ApiBody({ type: UpdateTransactionStatusDto })
  patchTransactionStatus(
    @Param('id') id: string,
    @Body() dto: UpdateTransactionStatusDto,
  ) {
    return this.admin.updateTransactionStatus(id, dto.status);
  }

  @Get('refunds')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'List refund queue' })
  @ApiQuery({ name: 'status', required: false, enum: TxStatus })
  @ApiQuery({ name: 'page', required: false, example: '1' })
  @ApiQuery({ name: 'limit', required: false, example: '20' })
  listRefunds(
    @Query('status') status?: TxStatus,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.admin.listRefundQueue({
      status,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('support/tickets')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'List support tickets' })
  @ApiQuery({ name: 'status', required: false, enum: TicketStatus })
  @ApiQuery({ name: 'page', required: false, example: '1' })
  @ApiQuery({ name: 'limit', required: false, example: '20' })
  listTickets(
    @Req() req: AuthedRequest,
    @Query('status') status?: TicketStatus,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.admin.listSupportTickets({
      actorRole: req.user.role,
      status,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('support/tickets')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Create support ticket' })
  @ApiBody({ type: CreateSupportTicketDto })
  createTicket(@Req() req: AuthedRequest, @Body() dto: CreateSupportTicketDto) {
    return this.admin.createSupportTicket(req.user.role, dto);
  }

  @Patch('support/tickets/:id')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Update support ticket status' })
  @ApiParam({ name: 'id' })
  @ApiBody({ type: UpdateTicketStatusDto })
  patchTicket(@Param('id') id: string, @Body() dto: UpdateTicketStatusDto) {
    return this.admin.updateTicketStatus(id, dto.status);
  }

  @Get('services')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'List service configs' })
  listServices() {
    return this.admin.listServiceConfigs();
  }

  @Patch('services/:serviceType')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Update service config' })
  @ApiParam({ name: 'serviceType', enum: ServiceType })
  @ApiBody({ type: UpdateServiceConfigDto })
  patchService(
    @Param('serviceType', new ParseEnumPipe(ServiceType))
    serviceType: ServiceType,
    @Body() dto: UpdateServiceConfigDto,
  ) {
    return this.admin.updateServiceConfig(serviceType, dto);
  }

  @Get('pricing')
  @Roles(...MARKUP_ADMIN_ROLES)
  @ApiOperation({ summary: 'List pricing markups' })
  @ApiQuery({ name: 'serviceType', required: false, enum: ServiceType })
  @ApiQuery({ name: 'provider', required: false, example: 'mtn' })
  listPricing(
    @Query('serviceType', new ParseEnumPipe(ServiceType, { optional: true }))
    serviceType?: ServiceType,
    @Query('provider') provider?: string,
  ) {
    return this.pricing.listPricing({ serviceType, provider });
  }

  @Patch('pricing/markup')
  @Roles(...MARKUP_ADMIN_ROLES)
  @ApiOperation({ summary: 'Update pricing markup percent' })
  @ApiBody({ type: UpdatePricingMarkupDto })
  updatePricingMarkup(@Body() dto: UpdatePricingMarkupDto) {
    return this.pricing.updateMarkup(dto);
  }

  @Get('provider-settings')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({
    summary: 'Get active utility provider (TopupBox or VTUGate)',
  })
  async getProviderSettings() {
    const provider = await this.providerSettings.getActiveProvider();
    return { provider };
  }

  @Patch('provider-settings')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Switch active utility provider' })
  @ApiBody({ type: UpdateProviderSettingsDto })
  async updateProviderSettings(@Body() dto: UpdateProviderSettingsDto) {
    const result = await this.providerSettings.setActiveProvider(dto.provider);
    return { provider: result.provider };
  }

  @Get('staff')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'List admin users' })
  listStaff() {
    return this.admin.listStaff();
  }

  @Post('staff')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Create staff user' })
  @ApiBody({ type: CreateStaffDto })
  createStaff(@Body() dto: CreateStaffDto) {
    return this.admin.createStaff(dto);
  }

  @Patch('staff/:id/role')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Update staff role' })
  @ApiParam({ name: 'id' })
  @ApiBody({ type: UpdateStaffRoleDto })
  updateStaffRole(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() dto: UpdateStaffRoleDto,
  ) {
    return this.admin.updateStaffRole(req.user.id, id, dto.role as UserRole);
  }

  @Get('users/stats')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Get user stats' })
  getUserStats() {
    return this.admin.getUserStats();
  }

  @Get('users')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'List users' })
  @ApiQuery({ name: 'status', required: false, enum: UserStatus })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'page', required: false, example: '1' })
  @ApiQuery({ name: 'limit', required: false, example: '20' })
  @ApiQuery({ name: 'sort', required: false, enum: ['createdAt', 'updatedAt'] })
  @ApiQuery({ name: 'order', required: false, enum: ['asc', 'desc'] })
  @ApiQuery({ name: 'role', required: false })
  listUsers(
    @Req() req: AuthedRequest,
    @Query('status') status?: UserStatus,
    @Query('search') search?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('sort') sort?: 'createdAt' | 'updatedAt',
    @Query('order') order?: 'asc' | 'desc',
    @Query('role') role?: string,
  ) {
    return this.admin.listUsers({
      actorRole: req.user.role,
      status,
      search,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
      sort,
      order,
      role,
    });
  }

  @Patch('users/:id/status')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Update user status' })
  @ApiParam({ name: 'id' })
  @ApiBody({ type: UpdateUserStatusDto })
  updateUserStatus(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() dto: UpdateUserStatusDto,
  ) {
    return this.admin.updateUserStatus(req.user.role, id, dto.status);
  }

  @Delete('users/:id')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({ summary: 'Delete user' })
  @ApiParam({ name: 'id' })
  deleteUser(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.admin.deleteUser(req.user.role, id);
  }

  @Get('wallet/total-balance')
  @Roles('SUPER_ADMIN')
  @ApiOperation({
    summary: 'Total spendable wallet balance across all user wallets',
  })
  getTotalWalletBalance() {
    return this.admin.getTotalWalletBalance();
  }

  @Post('invitations')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Invite a CrediNet Admin or Executive Admin' })
  @ApiBody({ type: CreateAdminInvitationDto })
  createInvitation(
    @Req() req: AuthedRequest,
    @Body() dto: CreateAdminInvitationDto,
  ) {
    return this.invitations.create(req.user.id, dto);
  }

  @Get('invitations')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'List admin invitations' })
  listInvitations(@Req() req: AuthedRequest) {
    return this.invitations.list(req.user.id);
  }

  @Post('invitations/:id/resend')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Resend an admin invitation' })
  @ApiParam({ name: 'id' })
  resendInvitation(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.invitations.resend(req.user.id, id);
  }

  @Post('invitations/:id/revoke')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Revoke an admin invitation' })
  @ApiParam({ name: 'id' })
  revokeInvitation(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.invitations.revoke(req.user.id, id);
  }

  @Delete('invitations/:id')
  @Roles('SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete an admin invitation record' })
  @ApiParam({ name: 'id' })
  deleteInvitation(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.invitations.remove(req.user.id, id);
  }
}

@Controller('admin/invitations')
@ApiTags('Admin')
export class AdminInvitationAcceptController {
  constructor(private readonly invitations: AdminInvitationService) {}

  @Get('token/:token')
  @ApiOperation({ summary: 'Preview an admin invitation before acceptance' })
  @ApiParam({ name: 'token' })
  previewInvitation(@Param('token') token: string) {
    return this.invitations.preview(token);
  }

  @Post(':token/accept')
  @ApiOperation({
    summary: 'Accept an admin invitation and activate that role',
  })
  @ApiParam({ name: 'token' })
  @ApiBody({ type: AcceptAdminInvitationDto })
  acceptInvitation(
    @Param('token') token: string,
    @Body() dto: AcceptAdminInvitationDto,
  ) {
    return this.invitations.accept(token, dto);
  }
}
