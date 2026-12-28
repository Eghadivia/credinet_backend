import { Controller, Post, Body, Req, UseGuards } from '@nestjs/common';
import { AirtimeService } from './airtime.service';
import { CreateAirtimeDto } from './dto/create-airtime.dto';
import { CreateBulkAirtimeDto } from './dto/create-bulk-airtime.dto';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

@ApiTags('Airtime')
@Controller('airtime')
export class AirtimeController {
  constructor(private service: AirtimeService) {}

  @UseGuards(JwtAuthGuard)
  @Post()
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Initiate airtime purchase' })
  @ApiBody({ type: CreateAirtimeDto })
  create(@Body() dto: CreateAirtimeDto, @Req() req: any) {
    return this.service.create(dto, req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Post('bulk')
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({
    summary:
      'Initiate bulk airtime purchase (same network & amount, up to 50 phones)',
  })
  @ApiBody({ type: CreateBulkAirtimeDto })
  createBulk(@Body() dto: CreateBulkAirtimeDto, @Req() req: any) {
    return this.service.createBulk(dto, req.user.id);
  }
}
