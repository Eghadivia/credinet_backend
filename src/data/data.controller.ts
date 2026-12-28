import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { DataService } from './data.service';
import { CreateDataDto } from './dto/create-data.dto';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

@ApiTags('Data')
@Controller('data')
export class DataController {
  constructor(private service: DataService) {}

  @Get('types')
  @ApiOperation({ summary: 'Get data types for a network provider' })
  @ApiQuery({ name: 'provider', required: true, example: 'mtn' })
  getDataTypes(@Query('provider') provider: string) {
    return this.service.getDataTypes(provider);
  }

  @Get('plans')
  @ApiOperation({
    summary: 'Get data plans for a provider and optional service type',
  })
  @ApiQuery({ name: 'provider', required: true, example: 'mtn' })
  @ApiQuery({ name: 'serviceId', required: false, example: '246' })
  getPlans(
    @Query('provider') provider: string,
    @Query('serviceId') serviceId?: string,
  ) {
    return this.service.getPlans(provider, serviceId);
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Initiate data bundle purchase' })
  @ApiBody({ type: CreateDataDto })
  create(@Body() dto: CreateDataDto, @Req() req: any) {
    return this.service.create(dto, req.user.id);
  }
}
