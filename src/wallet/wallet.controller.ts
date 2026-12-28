import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import { WalletKycDto } from './dto/wallet-kyc.dto';
import { SimulateFundingDto } from './dto/simulate-funding.dto';
import { WalletService } from './wallet.service';

@ApiTags('Wallet')
@Controller('wallet')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
@ApiCookieAuth('accessToken')
export class WalletController {
  constructor(private wallet: WalletService) {}

  @Get()
  @ApiOperation({ summary: 'Get wallet balance and virtual accounts' })
  getWallet(@Req() req: any) {
    return this.wallet.getWallet(req.user.id);
  }

  @Get('balance')
  @ApiOperation({
    summary:
      'Wallet balance only (cheap, for polling; no payment provider call)',
  })
  getBalance(@Req() req: any) {
    return this.wallet.getBalance(req.user.id);
  }

  @Post('funding/check')
  @ApiOperation({
    summary:
      "Check VTUGate for this user's new deposits now, then return the balance",
  })
  checkFunding(@Req() req: any) {
    return this.wallet.checkFundingNow(req.user.id);
  }

  @Get('ledger')
  @ApiOperation({ summary: 'Wallet credit/debit history' })
  getLedger(
    @Req() req: any,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.wallet.getLedger(
      req.user.id,
      Number(page) || 1,
      Number(limit) || 10,
    );
  }

  @Get('history')
  @ApiOperation({ summary: 'Paginated wallet history (10 per page)' })
  getHistory(
    @Req() req: any,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.wallet.getLedger(
      req.user.id,
      Number(page) || 1,
      Number(limit) || 10,
    );
  }

  @Post('kyc')
  @ApiOperation({
    summary:
      'Submit BVN and issue funding virtual accounts (current channel: VTUGate)',
  })
  completeKyc(@Req() req: any, @Body() dto: WalletKycDto) {
    return this.wallet.completeKyc(req.user.id, dto);
  }

  @Post('simulate-funding')
  @ApiOperation({
    summary:
      'Local/staging only: credit the logged-in wallet. Disabled in production.',
  })
  simulateFunding(@Req() req: any, @Body() dto: SimulateFundingDto) {
    return this.wallet.simulateFunding(req.user.id, dto.amount);
  }
}
