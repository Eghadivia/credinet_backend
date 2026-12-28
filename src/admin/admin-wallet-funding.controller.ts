import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import { RolesGuard } from 'src/guard/role.guard';
import { Roles } from 'src/guard/roles.decorator';
import { WalletService } from 'src/wallet/wallet.service';
import { OPERATIONAL_ADMIN_ROLES } from './admin-roles';
import { ReverseFundingDto } from './dto/reverse-funding.dto';

type AuthedRequest = { user: { id: string; email: string } };

/** Wallet funding audit: history, quarantine, ownership and reversals. */
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiTags('Admin wallet funding')
@ApiBearerAuth('JWT-auth')
@ApiCookieAuth('accessToken')
export class AdminWalletFundingController {
  constructor(private readonly wallet: WalletService) {}

  @Get('wallet/funding-environment')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({
    summary: 'Payment environment and merchant check (no secrets)',
  })
  async fundingEnvironment() {
    const s = await this.wallet.fundingState();
    return {
      environment: s.environment,
      enabled: s.enabled,
      reconcileEnabled: s.reconcileEnabled,
      webhookAutoRegister: s.webhookAutoRegister,
      merchantEmail: s.merchant?.email ?? null,
      merchantBusinessName: s.merchant?.businessName ?? null,
      keyFingerprint: s.keyFingerprint,
      refPrefix: s.refPrefix,
      problems: s.problems,
    };
  }

  @Get('wallet/funding-events')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({
    summary:
      'Permanent funding event log (credited, quarantined, foreign, reversed)',
  })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'userId', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  listFundingEvents(
    @Query('status') status?: string,
    @Query('userId') userId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.wallet.listFundingEvents({
      status,
      userId,
      page: Number(page) || 1,
      limit: Number(limit) || 25,
    });
  }

  @Get('users/:id/wallet-ledger')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({
    summary: 'Full wallet history for one user, including reversals',
  })
  userWalletLedger(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.wallet.getLedger(
      id,
      Number(page) || 1,
      Number(limit) || 20,
      'admin',
    );
  }

  @Get('users/:id/wallet-funding')
  @Roles(...OPERATIONAL_ADMIN_ROLES)
  @ApiOperation({
    summary: 'Funding link, held deposits and funding state for one user',
  })
  userWalletFunding(@Param('id') id: string) {
    return this.wallet.getWalletFundingStatus(id);
  }

  @Post('wallet/funding-events/:id/release')
  @Roles('SUPER_ADMIN')
  @ApiOperation({
    summary: 'Credit one quarantined deposit after manual review',
  })
  release(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.wallet.releaseQuarantinedFunding(id, req.user.id);
  }

  @Post('wallets/:walletId/verify-funding-ownership')
  @Roles('SUPER_ADMIN')
  @ApiOperation({
    summary:
      'Confirm this environment alone owns the wallet VTUGate customer (future deposits only)',
  })
  verifyOwnership(
    @Req() req: AuthedRequest,
    @Param('walletId') walletId: string,
  ) {
    return this.wallet.verifyWalletFundingOwnership(walletId, req.user.id);
  }

  @Post('wallet/funding-reversals')
  @Roles('SUPER_ADMIN')
  @ApiOperation({
    summary: 'Reverse one incorrect funding credit (auditable, once only)',
  })
  reverse(@Req() req: AuthedRequest, @Body() dto: ReverseFundingDto) {
    return this.wallet.reverseFunding({
      providerRef: dto.providerRef,
      reason: dto.reason,
      adminId: req.user.id,
      expectedWalletId: dto.expectedWalletId,
    });
  }
}
